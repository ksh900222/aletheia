const db = require('../db');
const scheduler = require('../engine/scheduler');
const tables = [
  'categories',
  'schedules',
  'schedule_tracking',
  'schedule_history',
  'work_info',
  'work_links',
  'reports',
  'attachments',
  'report_comments',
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
    for (const t of ['attachments', 'report_comments', 'report_categories', 'report_schedules'])
      collect(t, 'report_id=?', id);
    collect('sprint_group_members', "group_creator='' AND report_owner='' AND report_id=?", id);
  } else {
    const cat = type === 'categories' ? id : -1;
    if (cat !== -1) {
      collect('schedules', 'category_id=?', id);
      collect('report_categories', 'category_id=?', id);
    }
    const ids = data.schedules.map((r) => r.id);
    const slots = ids.map(() => '?').join(',') || 'NULL';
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
  db.prepare('INSERT INTO work_trash(kind,label,payload) VALUES(?,?,?)').run(
    type,
    row.title || row.name || row.report_date,
    JSON.stringify(data)
  );
}
function restore(id) {
  return db.scheduleTransaction('restore', () => {
    const item = db.prepare('SELECT * FROM work_trash WHERE id=?').get(id);
    if (!item) throw Error('복원할 항목이 없습니다.');
    const data = JSON.parse(item.payload);
    for (const t of tables)
      for (const row of data[t] || []) {
        if (
          t === 'schedules' &&
          row.priority &&
          db.prepare('SELECT 1 FROM schedules WHERE priority=?').get(row.priority)
        )
          row.priority = null;
        if (t === 'dependencies') {
          for (const side of ['pred', 'succ'])
            if (!scheduler.entityExists(row[side + '_type'], row[side + '_id']))
              throw Error('연결된 일정을 먼저 복원해주세요.');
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
    if (ids.length) scheduler.recomputeFromScheduleChanges(ids, { forwardOnly: true });
    db.prepare('DELETE FROM work_trash WHERE id=?').run(id);
  })();
}
module.exports = { capture, restore };
