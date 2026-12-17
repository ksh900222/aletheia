// Live projects use project_tasks. Retain old local membership for archived records.
const db = require('../db');
const tables = ['categories', 'reports', 'collab_links'];
// A report follows its explicit assignment first, then schedules, then tags.
// Use the same membership rules for a single project and all frozen projects.
function membershipQueries(projects) {
  const tasks = `SELECT schedule id FROM project_tasks WHERE project IN (${projects})
    UNION SELECT item FROM local_schedules WHERE project IN (${projects})`;
  const categories = `SELECT category_id id FROM schedules WHERE id IN (${tasks})
    UNION SELECT item FROM local_categories WHERE project IN (${projects})`;
  const reports = `SELECT r.id FROM reports r WHERE
    EXISTS(SELECT 1 FROM local_reports WHERE item=r.id AND project IN (${projects}))
    OR (NOT EXISTS(SELECT 1 FROM local_reports WHERE item=r.id) AND (
      EXISTS(SELECT 1 FROM report_schedules WHERE report_id=r.id AND schedule_id IN (${tasks}))
      OR (NOT EXISTS(SELECT 1 FROM report_schedules WHERE report_id=r.id) AND
        EXISTS(SELECT 1 FROM report_categories WHERE report_id=r.id AND category_id IN (${categories})))))`;
  return { tasks, categories, reports };
}
const { tasks, categories, reports } = membershipQueries('@project');
const frozenReports = membershipQueries('SELECT project FROM project_freezes').reports;
const hasFreeze = db.prepare('SELECT 1 FROM project_freezes LIMIT 1');
const allFrozenReports = db.prepare(frozenReports).pluck();
const frozenReport = db.prepare(`SELECT 1 FROM (${frozenReports}) WHERE id=?`);
const links = 'SELECT item FROM collab_membership WHERE project=@project';
const foreignComments = 'SELECT comment FROM project_comment_auth WHERE uid<>(SELECT uid FROM projects WHERE id=@project)';
const mixedChoices = db.prepare(`SELECT r.report_id, p.id, p.name FROM report_project_refs r
  JOIN mixed_project_reports m ON m.report_id=r.report_id
  JOIN projects p ON p.id=r.project ORDER BY r.report_id, p.id`);
function mixedReports() {
  const choices = new Map();
  for (const { report_id, id, name } of mixedChoices.iterate()) {
    if (!choices.has(report_id)) choices.set(report_id, []);
    choices.get(report_id).push({ id, name });
  }
  return choices;
}
function checkReportScope(project) {
  const mixed = db.prepare(`SELECT report_id FROM mixed_project_reports
    WHERE report_id IN (${reports}) ORDER BY report_id`).pluck().all({ project });
  if (mixed.length) throw Error('여러 프로젝트에 걸친 리포트가 있습니다. 전체에서 연결을 정리하세요. ' +
    mixed.map(id => '#' + id).join(', '));
}
const currentReport = db.prepare('SELECT report_date snapshot_date, body snapshot_body, updated_at snapshot_updated_at FROM reports WHERE id=?');
function scope(project) {
  const cache = new Map();
  function ids(query) {
    if (!cache.has(query)) cache.set(query, new Set(db.prepare(query).pluck().all({ project })));
    return cache.get(query);
  }
  const endpoint = (type, id) => ids(type === 'schedule' ? tasks : categories).has(id);
  return {
    project,
    addSchedule(item) {
      db.prepare('INSERT INTO project_tasks(schedule,project) VALUES(?,?)').run(item, project);
      db.prepare('UPDATE projects SET rev=rev+1 WHERE id=?').run(project);
    },
    attach(table, item) {
      if (!tables.includes(table)) throw Error('unknown table');
      db.prepare(`INSERT INTO local_${table}(item,project) VALUES(?,?)`).run(item, project);
    },
    category: (r) => ids(categories).has(r.id),
    schedule: (r) => ids(tasks).has(r.id),
    link: (r) => ids(links).has(r.id),
    comment: (r) => !ids(foreignComments).has(r.id),
    report: (r) => ids(reports).has(r.id),
    dependency: (d) => endpoint(d.pred_type, d.pred_id) && endpoint(d.succ_type, d.succ_id),
    groups(rows) {
      return rows
        .filter((g) => g.creator === '')
        .map((g) => {
          const members = g.members.filter((m) => !m.report_owner && ids(reports).has(m.report_id));
          const partial = members.length !== g.members.length;
          return {
            ...g,
            name: partial ? '프로젝트 내 리포트 #' + g.id : g.name,
            members: members.map(m => ({ ...m, ...currentReport.get(m.report_id) })),
            partial,
            member_count: members.length,
          };
        })
        .filter((g) => g.member_count);
    },
  };
}
function mount(req, res, next) {
  const header = req.get('X-Aletheia-Project');
  if (!header) return next();
  if (!req.isOwner) return res.sendStatus(403);
  const id = Number(header);
  if (!Number.isSafeInteger(id) || !db.prepare('SELECT 1 FROM projects WHERE id=?').get(id))
    return res.status(409).json({ error: '프로젝트가 변경되었습니다. 새로고침하세요.' });
  const model = require('./model');
  if (model.frozen(id)) {
    if (req.method === 'GET') {
      const names = new Map([
        ['/categories', 'categories'],
        ['/schedules', 'schedules'],
        ['/dependencies', 'dependencies'],
        ['/reports', 'reports'],
        ['/collab-links', 'links'],
        ['/sprint-groups', 'groups'],
      ]);
      const field = names.get(req.path.replace(/\/$/, ''));
      if (field) return res.json(model.snapshot(id)[field]);
    }
    return res.status(423).json({ error: '동결한 프로젝트는 읽기 전용입니다.' });
  }
  req.home = scope(id);
  next();
}
// The All view has no header. Resolve writes through the category owner.
const owner = db.prepare('SELECT project FROM local_categories WHERE item=?').pluck();
const parent = db.prepare('SELECT category_id FROM schedules WHERE id=?').pluck();
function projectOf(type, id) {
  return owner.get(type === 'schedule' ? (parent.get(id) ?? -1) : id) ?? null;
}
function categoryScope(category) {
  const id = projectOf('category', category);
  return id && scope(id);
}
function writable(req, type, id) {
  const project = projectOf(type, id);
  return (
    (!req.home || project === req.home.project) && (!project || !require('./model').frozen(project))
  );
}
function frozenReportIds() {
  return new Set(hasFreeze.get() ? allFrozenReports.all() : []);
}
function reportFrozen(id) {
  return !!(hasFreeze.get() && frozenReport.get(id));
}
function allowReportWrite(req, res, id) {
  if (req.home && !req.home.report({ id })) {
    res.sendStatus(404);
    return false;
  }
  if (reportFrozen(id)) {
    res.status(423).json({ error: '동결한 프로젝트는 읽기 전용입니다.' });
    return false;
  }
  return true;
}
function nameTaken(name, project, except = 0) {
  return !!db
    .prepare(
      `SELECT 1 FROM categories c LEFT JOIN local_categories l ON l.item=c.id
    WHERE c.name=? AND l.project IS ? AND c.id<>?`
    )
    .get(name, project ?? null, except);
}
module.exports = { mixedReports, checkReportScope, mount, scope, categoryScope, projectOf, writable, nameTaken, frozenReportIds, reportFrozen, allowReportWrite };
