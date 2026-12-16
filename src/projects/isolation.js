'use strict';

// SQLite implements the original global name constraint with an auto-index.
// Rebuild just this table inside upgrade's verified, backup-protected transaction.
function rebuildCategories(db) {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name='categories'").pluck().get();
  const objects = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE tbl_name='categories' AND type IN ('index','trigger') AND sql IS NOT NULL"
    )
    .pluck()
    .all();
  const sequence = db
    .prepare("SELECT seq FROM sqlite_sequence WHERE name='categories'")
    .pluck()
    .get();
  const create = sql.replace(/(name\s+TEXT(?:\s+NOT NULL)?)\s+UNIQUE/i, '$1');
  if (create === sql) throw Error('카테고리 이름 제약 조건을 확인할 수 없습니다.');
  db.pragma('legacy_alter_table=ON');
  db.exec(`ALTER TABLE categories RENAME TO categories_before_split;
    ${create};
    INSERT INTO categories SELECT * FROM categories_before_split;
    DROP TABLE categories_before_split;`);
  db.pragma('legacy_alter_table=OFF');
  if (sequence)
    db.prepare("UPDATE sqlite_sequence SET seq=max(seq,?) WHERE name='categories'").run(sequence);
  for (const statement of objects) db.exec(statement);
}

// Copy stored columns including timestamps and fields from older installations.
// Only the owning primary key is regenerated.
function copy(db, table, row, changes = {}) {
  const { id, ...values } = { ...row, ...changes };
  const keys = Object.keys(values);
  return db
    .prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map((k) => '@' + k)})`)
    .run(values).lastInsertRowid;
}

function copySchedule(db, row, category_id, project) {
  const schedule_id = copy(db, 'schedules', row, { category_id });
  db.prepare('DELETE FROM schedule_tracking WHERE schedule_id=?').run(schedule_id);
  for (const table of ['schedule_tracking', 'schedule_history', 'work_info']) {
    for (const old of db
      .prepare('SELECT * FROM ' + table + ' WHERE schedule_id=? ORDER BY rowid')
      .all(row.id))
      copy(db, table, old, { schedule_id });
  }
  db.prepare('UPDATE project_tasks SET schedule=? WHERE schedule=? AND project=?').run(
    schedule_id,
    row.id,
    project
  );
  db.prepare('UPDATE local_schedules SET item=? WHERE item=? AND project=?').run(
    schedule_id,
    row.id,
    project
  );
  db.prepare(
    'UPDATE project_edges SET local=? WHERE local=? AND peer IN (SELECT id FROM project_sources WHERE project=?)'
  ).run(schedule_id, row.id, project);
  return schedule_id;
}

function copyReport(db, row) {
  const report_id = copy(db, 'reports', row);
  for (const a of db.prepare('SELECT * FROM attachments WHERE report_id=?').all(row.id)) {
    const attachment = copy(db, 'attachments', a, { report_id });
    db.prepare(
      'INSERT INTO project_originals SELECT ?,content FROM project_originals WHERE attachment=?'
    ).run(attachment, a.id);
  }
  for (const c of db.prepare('SELECT * FROM report_comments WHERE report_id=?').all(row.id)) {
    const comment = copy(db, 'report_comments', c, { report_id });
    db.prepare(
      'INSERT INTO project_comment_auth SELECT ?,uid,device FROM project_comment_auth WHERE comment=?'
    ).run(comment, c.id);
  }
  return report_id;
}

// Only duplicate a report where ALL of its original schedules were already
// present. A mixed report must never become public by dropping an outside link.
function remapReports(db, categories, schedules) {
  const tasks = db.prepare('SELECT schedule_id FROM report_schedules WHERE report_id=?').pluck();
  const tags = db.prepare('SELECT category_id FROM report_categories WHERE report_id=?').pluck();
  const owners = db.prepare('SELECT project FROM local_reports WHERE item=?').pluck();
  for (const r of db.prepare('SELECT * FROM reports').all()) {
    const ids = tasks.all(r.id),
      cats = tags.all(r.id),
      explicit = owners.all(r.id);
    if (
      !ids.some((i) => schedules.get(i)?.size > 1) &&
      !cats.some((i) => categories.get(i)?.size > 1)
    )
      continue;
    const common = ids.length
      ? [...schedules.get(ids[0]).keys()].filter((p) => ids.every((i) => schedules.get(i).has(p)))
      : explicit;
    const targets = explicit.length ? common.filter((p) => explicit.includes(p)) : common;
    if (!targets.length) {
      // Preserve ambiguous tags and mixed records locally, including all links.
      db.prepare('UPDATE reports SET exclude_from_team=1 WHERE id=?').run(r.id);
      for (const i of ids)
        for (const s of schedules.get(i).values())
          db.prepare('INSERT OR IGNORE INTO report_schedules VALUES(?,?)').run(r.id, s);
      for (const i of cats)
        for (const c of categories.get(i).values())
          db.prepare('INSERT OR IGNORE INTO report_categories VALUES(?,?)').run(r.id, c);
      continue;
    }
    db.prepare('DELETE FROM report_categories WHERE report_id=?').run(r.id);
    db.prepare('DELETE FROM report_schedules WHERE report_id=?').run(r.id);
    for (const [index, project] of targets.entries()) {
      const report = index ? copyReport(db, r) : r.id;
      if (index && explicit.length)
        db.prepare('UPDATE local_reports SET item=? WHERE item=? AND project=?').run(
          report,
          r.id,
          project
        );
      for (const i of ids)
        db.prepare('INSERT INTO report_schedules VALUES(?,?)').run(
          report,
          schedules.get(i).get(project)
        );
      for (const i of cats) {
        const c = categories.get(i).get(project) ?? (categories.get(i).size === 1 ? i : null);
        if (c) db.prepare('INSERT INTO report_categories VALUES(?,?)').run(report, c);
      }
    }
  }
}

function remapDependencies(db, categories, schedules) {
  const lookup = (type, id) => (type === 'category' ? categories : schedules).get(id);
  for (const edge of db.prepare('SELECT * FROM dependencies').all()) {
    const a = lookup(edge.pred_type, edge.pred_id),
      b = lookup(edge.succ_type, edge.succ_id);
    const common = a && b ? [...a.keys()].filter((p) => b.has(p)) : [];
    if (!common.length) {
      db.exec(
        'CREATE TABLE IF NOT EXISTS archived_project_dependencies AS SELECT * FROM dependencies WHERE 0'
      );
      db.prepare(
        'INSERT INTO archived_project_dependencies SELECT * FROM dependencies WHERE id=?'
      ).run(edge.id);
      db.prepare('DELETE FROM dependencies WHERE id=?').run(edge.id);
    }
    for (const [i, p] of common.entries()) {
      const pred_id = a.get(p),
        succ_id = b.get(p);
      if (i) copy(db, 'dependencies', edge, { pred_id, succ_id });
      else if (pred_id !== edge.pred_id || succ_id !== edge.succ_id)
        db.prepare('UPDATE dependencies SET pred_id=?,succ_id=? WHERE id=?').run(
          pred_id,
          succ_id,
          edge.id
        );
    }
  }
}

// Map each old ID to a distinct ID per project. Zero means local, unassigned.
// Keep original IDs whenever possible, especially for external references.
function separate(db) {
  const categories = new Map(),
    schedules = new Map();
  const owners = db
    .prepare('SELECT project FROM local_categories WHERE item=? ORDER BY project')
    .pluck();
  const members = db
    .prepare(
      'SELECT project FROM project_tasks WHERE schedule=? UNION SELECT project FROM local_schedules WHERE item=? ORDER BY project'
    )
    .pluck();
  const rows = db.prepare('SELECT * FROM schedules WHERE category_id=? ORDER BY id');
  const links = db.prepare('SELECT * FROM collab_membership').all();
  let split = false;
  for (const cat of db.prepare('SELECT * FROM categories ORDER BY id').all()) {
    const original = owners.all(cat.id);
    const projects = new Set(original);
    const tasks = rows.all(cat.id);
    for (const s of tasks) {
      const ids = members.all(s.id, s.id);
      if (!ids.length) ids.push(0);
      schedules.set(s.id, new Map(ids.map((p) => [p, s.id])));
      for (const p of ids) projects.add(p);
    }
    if (!projects.size) projects.add(0);
    const mapped = new Map();
    categories.set(cat.id, mapped);
    if (projects.size === 1 && (original.length || projects.has(0))) {
      mapped.set(original[0] ?? 0, cat.id);
      continue;
    }
    if (projects.size > 1) split = true;
    if (original.length) db.prepare('DELETE FROM local_categories WHERE item=?').run(cat.id);
    for (const p of projects) {
      const id = mapped.size ? copy(db, 'categories', cat) : cat.id;
      mapped.set(p, id);
      if (p) db.prepare('INSERT INTO local_categories(item,project) VALUES(?,?)').run(id, p);
    }
    for (const s of tasks) {
      const targets = schedules.get(s.id);
      for (const [i, p] of [...targets.keys()].entries()) {
        const c = mapped.get(p);
        if (i) targets.set(p, copySchedule(db, s, c, p));
        else if (c !== s.category_id)
          db.prepare('UPDATE schedules SET category_id=? WHERE id=?').run(c, s.id);
      }
    }
  }
  if (split) {
    remapReports(db, categories, schedules);
    for (const link of db
      .prepare('SELECT id,category_id FROM collab_links WHERE category_id IS NOT NULL')
      .all()) {
      const variants = categories.get(link.category_id);
      if (variants?.size > 1) {
        const scope = links.filter((l) => l.item === link.id);
        for (const { item, project } of scope)
          db.prepare('INSERT OR IGNORE INTO local_collab_links VALUES(?,?)').run(item, project);
        const id = scope.length === 1 ? variants.get(scope[0].project) : null;
        db.prepare('UPDATE collab_links SET category_id=? WHERE id=?').run(id ?? null, link.id);
      }
    }
  }
  remapDependencies(db, categories, schedules);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS category_owner ON local_categories(item);
    CREATE UNIQUE INDEX IF NOT EXISTS schedule_owner ON project_tasks(schedule);
    CREATE UNIQUE INDEX IF NOT EXISTS archived_schedule_owner ON local_schedules(item);
    CREATE INDEX IF NOT EXISTS category_names ON categories(name)`);
  if (
    db
      .prepare(
        `SELECT 1 FROM schedules s LEFT JOIN local_categories c ON c.item=s.category_id
    LEFT JOIN (SELECT schedule,project FROM project_tasks UNION SELECT item,project FROM local_schedules) m ON m.schedule=s.id
    WHERE c.project IS NOT m.project`
      )
      .get() ||
    db.pragma('foreign_key_check').length
  )
    throw Error('프로젝트별 분리 검증 실패');
}
module.exports = { rebuildCategories, separate };
