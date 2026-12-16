// Local display membership is independent of the publication allowlist.
const db = require('../db');
const tables = ['categories', 'schedules', 'reports', 'collab_links'];
const tasks = `SELECT schedule id FROM project_tasks WHERE project=@project
 UNION SELECT item FROM local_schedules WHERE project=@project`;
const categories = `SELECT category_id id FROM schedules WHERE id IN (${tasks})
 UNION SELECT item FROM local_categories WHERE project=@project`;
// Legacy items without an explicit project follow their schedules first,
// falling back to categories only when there is no schedule association.
const reports = `SELECT r.id FROM reports r WHERE
 EXISTS(SELECT 1 FROM local_reports WHERE item=r.id AND project=@project)
 OR (NOT EXISTS(SELECT 1 FROM local_reports WHERE item=r.id) AND (
 EXISTS(SELECT 1 FROM report_schedules WHERE report_id=r.id AND schedule_id IN (${tasks}))
 OR (NOT EXISTS(SELECT 1 FROM report_schedules WHERE report_id=r.id) AND
 EXISTS(SELECT 1 FROM report_categories WHERE report_id=r.id AND category_id IN (${categories})))))`;
const links = 'SELECT item FROM collab_membership WHERE project=@project';
function scope(project) {
  const cache = new Map();
  function ids(query) {
    if (!cache.has(query)) cache.set(query, new Set(db.prepare(query).pluck().all({ project })));
    return cache.get(query);
  }
  const endpoint = (type, id) => ids(type === 'schedule' ? tasks : categories).has(id);
  return {
    addSchedule(item, privateOnly) {
      if (privateOnly)
        db.prepare('INSERT INTO local_schedules(item,project) VALUES(?,?)').run(item, project);
      else db.prepare('INSERT INTO project_tasks(schedule,project) VALUES(?,?)').run(item, project);
      db.prepare('UPDATE projects SET rev=rev+1 WHERE id=?').run(project);
    },
    attach(table, item) {
      if (!tables.includes(table)) throw Error('unknown table');
      db.prepare(`INSERT INTO local_${table}(item,project) VALUES(?,?)`).run(item, project);
      if (table === 'schedules') db.prepare('UPDATE projects SET rev=rev+1 WHERE id=?').run(project);
    },
    category: (r) => ids(categories).has(r.id),
    schedule: (r) => ids(tasks).has(r.id),
    link: (r) => ids(links).has(r.id),
    report: (r) => ids(reports).has(r.id),
    dependency: (d) => endpoint(d.pred_type, d.pred_id) && endpoint(d.succ_type, d.succ_id),
    groups(rows) {
      return rows
        .filter((g) => g.creator === '')
        .map((g) => {
          const members = g.members.filter((m) => !m.report_owner && ids(reports).has(m.report_id));
          return {
            ...g,
            members,
            partial: members.length !== g.members.length,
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
module.exports = { mount, scope };
