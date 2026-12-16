// Resolve only the owner's unassigned data and unconnected default inboxes.
// The caller supplies a destination and a preview token, never arbitrary item IDs.
const { createHash } = require('node:crypto');
const db = require('../db');
const model = require('./model');

function plan(id) {
  const target = model.editable(id);
  const inboxes = db
    .prepare(
      `SELECT id,name,rev FROM projects p
    WHERE id<>? AND NOT EXISTS(SELECT 1 FROM project_freezes WHERE project=p.id)
    AND NOT EXISTS(SELECT 1 FROM project_roster WHERE project=p.id)
    AND NOT EXISTS(SELECT 1 FROM viewer_projects WHERE project=p.id)
    AND NOT EXISTS(SELECT 1 FROM device_shares WHERE project=p.id)
    AND NOT EXISTS(SELECT 1 FROM project_sources WHERE project=p.id)
    ORDER BY id`
    )
    .all(id)
    .filter((p) => /^기본 개인 프로젝트(?: \(\d+\))?$/.test(p.name));
  const source = new Set(inboxes.map((p) => p.id));
  const foreign = new Set();
  const inboxCategories = new Set();
  const own = new Set();
  const categories = new Map(db.prepare('SELECT id,name FROM categories ORDER BY id').raw().all());
  const blocked = new Set();
  const inside = new Set();
  function classify(category, project) {
    if (project === id) inside.add(category);
    else if (!source.has(project)) blocked.add(category);
  }
  for (const c of db.prepare('SELECT item,project FROM local_categories').iterate()) {
    classify(c.item, c.project);
    if (source.has(c.project)) inboxCategories.add(c.item);
  }
  for (const row of db
    .prepare(
      `SELECT s.category_id,t.* FROM schedules s JOIN (
      SELECT project,schedule FROM project_tasks UNION SELECT project,item FROM local_schedules
    ) t ON s.id=t.schedule`
    )
    .iterate()) {
    classify(row.category_id, row.project);
    if (row.project === id) own.add(row.schedule);
    else if (!source.has(row.project)) foreign.add(row.schedule);
  }
  const tasks = db
    .prepare('SELECT id,category_id,title FROM schedules ORDER BY id')
    .all()
    .filter((s) => !own.has(s.id) && !foreign.has(s.id) && !blocked.has(s.category_id));
  const moving = new Set(tasks.map((s) => s.id));
  for (const s of tasks) inboxCategories.add(s.category_id);
  const cats = [...categories].filter(
    ([c]) => !blocked.has(c) && (!inside.has(c) || inboxCategories.has(c))
  );
  const claimed = new Set(cats.map((c) => c[0]));
  const reports = new Set();
  const excluded = new Set();
  for (const { item, project } of db.prepare('SELECT * FROM local_reports').iterate()) {
    if (source.has(project)) reports.add(item);
    else excluded.add(item);
  }
  const linked = new Set();
  for (const { report_id: r, schedule_id: s } of db
    .prepare('SELECT * FROM report_schedules')
    .iterate()) {
    linked.add(r);
    if (moving.has(s)) reports.add(r);
    else if (!own.has(s)) excluded.add(r);
  }
  const tagged = new Set();
  for (const { report_id: r, category_id: c } of db
    .prepare('SELECT * FROM report_categories')
    .iterate()) {
    tagged.add(r);
    if (linked.has(r)) continue;
    if (blocked.has(c)) excluded.add(r);
    else if (claimed.has(c)) reports.add(r);
  }
  // Unlinked reports with no project, category or schedule also belong to the inbox.
  const records = db.prepare('SELECT id,exclude_from_team FROM reports ORDER BY id').all();
  const selected = records.filter(
    (r) => !excluded.has(r.id) && (reports.has(r.id) || (!linked.has(r.id) && !tagged.has(r.id)))
  );
  const data = { target, inboxes, tasks, cats, selected };
  const token = createHash('sha256').update(JSON.stringify(data)).digest('hex');
  return { ...data, token };
}

function preview({ id }) {
  const { target, inboxes, tasks, cats, selected, token } = plan(id);
  return {
    token,
    name: target.name,
    sources: inboxes.map((p) => p.name),
    tasks: tasks.length,
    categories: cats.map((c) => c[1]),
    reports: selected.length,
    excluded: selected.filter((r) => r.exclude_from_team).length,
  };
}

function assign({ id, token }) {
  return db
    .transaction(() => {
      const p = plan(id);
      model.check(token === p.token, '연결할 자료가 변경됐습니다. 다시 확인하세요.');
      model.check(
        p.tasks.length + p.cats.length + p.selected.length,
        '연결할 기존 자료가 없습니다.'
      );
      const changed = new Set([id]);
      function move(table, key, items) {
        const insert = db.prepare(`INSERT OR IGNORE INTO ${table}(${key},project) VALUES(?,?)`);
        const remove = db.prepare(`DELETE FROM ${table} WHERE ${key}=? AND project=?`);
        for (const item of items) {
          for (const from of p.inboxes) if (remove.run(item, from.id).changes) changed.add(from.id);
          if (table==='local_categories') {
            const original = p.cats.find(c=>c[0]===item)[1];
            let label=original, n=2;
            while (require('./home').nameTaken(label,id,item)) label=original+' ('+(n++)+')';
            if (label!==original) db.prepare('UPDATE categories SET name=? WHERE id=?').run(label,item);
          }
          insert.run(item, id);
        }
      }
      move(
        'project_tasks',
        'schedule',
        p.tasks.map((t) => t.id)
      );
      move(
        'local_categories',
        'item',
        p.cats.map((c) => c[0])
      );
      move(
        'local_reports',
        'item',
        p.selected.map((r) => r.id)
      );
      const bump = db.prepare('UPDATE projects SET rev=rev+1 WHERE id=?');
      for (const project of changed) bump.run(project);
      return { id };
    })
    .immediate();
}

module.exports = { preview, assign };
