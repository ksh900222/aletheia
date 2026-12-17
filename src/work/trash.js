const db = require('../db');
const scheduler = require('../engine/scheduler');
const tables = [
  'categories',
  'local_categories',
  'schedules',
  'project_tasks',
  'local_schedules',
  'project_edges',
  'schedule_tracking',
  'schedule_history',
  'work_info',
  'work_links',
  'reports',
  'local_reports',
  'personal_notes',
  'attachments',
  'report_comments',
  'project_comment_auth',
  'report_categories',
  'report_schedules',
  'dependencies',
  'sprint_group_members',
];
function capture(type, id) {
  const data = {};
  const collect = (t, where, ...args) =>
    (data[t] = db.prepare('SELECT * FROM ' + t + ' WHERE ' + where).all(...args));
  const row = collect(type, 'id=?', id)[0];
  if (!row) return;
  if (type === 'reports') {
    collect('local_reports', 'item=?', id);
    collect('personal_notes', 'report=?', id);
    collect(
      'project_comment_auth',
      'comment IN (SELECT id FROM report_comments WHERE report_id=?)',
      id
    );
    for (const t of ['attachments', 'report_comments', 'report_categories', 'report_schedules'])
      collect(t, 'report_id=?', id);
    collect('sprint_group_members', "group_creator='' AND report_owner='' AND report_id=?", id);
  } else {
    const cat = type === 'categories' ? id : -1;
    if (cat !== -1) {
      collect('local_categories', 'item=?', id);
      collect('schedules', 'category_id=?', id);
      collect('report_categories', 'category_id=?', id);
    }
    const ids = data.schedules.map((r) => r.id);
    const slots = ids.map(() => '?').join(',') || 'NULL';
    collect('local_schedules', 'item IN (' + slots + ')', ...ids);
    collect('project_tasks', 'schedule IN (' + slots + ')', ...ids);
    collect('project_edges', 'local IN (' + slots + ')', ...ids);
    for (const t of [
      'schedule_tracking',
      'schedule_history',
      'work_info',
      'work_links',
      'report_schedules',
    ]) {
      collect(t, 'schedule_id IN (' + slots + ')', ...ids);
    }
    collect(
      'dependencies',
      `(pred_type='schedule' AND pred_id IN (${slots})) OR
      (succ_type='schedule' AND succ_id IN (${slots})) OR
      (pred_type='category' AND pred_id=?) OR (succ_type='category' AND succ_id=?)`,
      ...ids,
      ...ids,
      cat,
      cat
    );
  }
  const entry = db
    .prepare('INSERT INTO work_trash(kind,label,payload) VALUES(?,?,?)')
    .run(type, row.title || row.name || row.report_date, JSON.stringify(data));
  // Keep binary originals out of the JSON payload, including large files
  // supplied separately for project archiving.
  if (type === 'reports')
    db.prepare(
      `INSERT INTO trash_originals
      SELECT ?,attachment,content FROM project_originals
      WHERE attachment IN (SELECT id FROM attachments WHERE report_id=?)`
    ).run(entry.lastInsertRowid, id);
}
function restore(id) {
  return db.scheduleTransaction('restore', () => {
    const item = db.prepare('SELECT * FROM work_trash WHERE id=?').get(id);
    if (!item) throw Error('복원할 항목이 없습니다.');
    const data = JSON.parse(item.payload);
    const home = require('../projects/home');
    const model = require('../projects/model');
    for (const table of ['local_categories', 'project_tasks', 'local_schedules', 'local_reports'])
      for (const link of data[table] || []) model.editable(link.project);
    for (const [table, type] of [
      ['report_schedules', 'schedule'],
      ['report_categories', 'category'],
    ])
      for (const link of data[table] || []) {
        if (home.reportFrozen(link.report_id) || !home.writable({}, type, link[type + '_id']))
          throw Error('동결한 프로젝트에는 리포트 연결을 복원할 수 없습니다.');
      }
    for (const c of data.categories || []) {
      const project = data.local_categories?.find((l) => l.item === c.id)?.project;
      if (home.nameTaken(c.name, project))
        throw Error('해당 프로젝트에 같은 이름의 카테고리가 있습니다.');
    }
    for (const t of tables)
      for (const row of data[t] || []) {
        if (
          t === 'schedules' &&
          row.priority &&
          db
            .prepare(
              `SELECT 1 FROM schedules s LEFT JOIN local_categories c ON c.item=s.category_id
            WHERE s.priority=? AND c.project IS ?`
            )
            .get(row.priority, home.projectOf('category', row.category_id))
        )
          row.priority = null;
        if (t === 'dependencies') {
          for (const side of ['pred', 'succ'])
            if (!scheduler.entityExists(row[side + '_type'], row[side + '_id']))
              throw Error('연결된 일정을 먼저 복원해주세요.');
          if (
            home.projectOf(row.pred_type, row.pred_id) !==
            home.projectOf(row.succ_type, row.succ_id)
          )
            throw Error('서로 다른 프로젝트 사이의 연결은 복원할 수 없습니다.');
          if (
            row.link_type === 'strong' &&
            scheduler.wouldCreateCycle(row.pred_type, row.pred_id, row.succ_type, row.succ_id)
          )
            throw Error('순환 관계를 확인하세요.');
        }
        const columns = db
          .pragma('table_info(' + t + ')')
          .map((c) => c.name)
          .filter((k) => Object.hasOwn(row, k));
        const verb = t === 'schedule_tracking' ? 'INSERT OR REPLACE' : 'INSERT';
        db.prepare(
          verb +
            ' INTO ' +
            t +
            ' (' +
            columns.join(',') +
            ') VALUES (' +
            columns.map(() => '?').join(',') +
            ')'
        ).run(...columns.map((k) => row[k]));
      }
    const ids = (data.schedules || []).map((r) => r.id);
    for (const schedule of data.schedules || []) {
      const owner = home.projectOf('category', schedule.category_id);
      const saved = data.project_tasks?.find((m) => m.schedule === schedule.id)?.project;
      if (data.project_tasks && (saved ?? null) !== owner)
        throw Error('일정과 카테고리의 프로젝트가 다릅니다.');
      if (!data.project_tasks && owner) {
        require('../projects/model').editable(owner);
        home.scope(owner).addSchedule(schedule.id);
      }
    }
    if (ids.length) scheduler.recomputeFromScheduleChanges(ids, { forwardOnly: true });
    db.prepare(
      `INSERT INTO project_originals
      SELECT attachment,content FROM trash_originals WHERE item=?`
    ).run(id);
    db.prepare('DELETE FROM work_trash WHERE id=?').run(id);
  })();
}
module.exports = { capture, restore };
