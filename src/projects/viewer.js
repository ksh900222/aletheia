// Authenticated LAN browser. No access to planner APIs or raw uploads.
const router = require('express').Router();
const path = require('node:path');
const db = require('../db');
const collaboration = require('./collaboration');
const { readFile } = require('./capture');
const root = path.resolve(__dirname, '../../public');
const available =
  db.prepare(`SELECT p.id,p.name,p.uid FROM viewer_projects v JOIN projects p ON v.project=p.id
  WHERE v.account=? AND NOT EXISTS(SELECT 1 FROM project_freezes WHERE project=p.id) ORDER BY p.name`);
router.use((req, res, next) => {
  res.set({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  next();
});
for (const file of ['login.html', 'styles.css', 'work/style.css'])
  router.get('/' + file, (req, res) => res.sendFile(file, { root }));
router.use((req, res, next) => {
  if (!req.account) {
    if (req.method === 'GET' && ['/', '/index.html'].includes(req.path))
      return res.redirect('/login.html');
    return res.sendStatus(req.path.startsWith('/view') ? 401 : 403);
  }
  res.set(
    'Content-Security-Policy',
    "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'"
  );
  req.allowed = available.all(req.account.name);
  next();
});
router.get(['/', '/index.html'], (req, res) => res.sendFile('viewer.html', { root }));
for (const file of ['viewer.js', 'ep.html', 'ep.js', 'ep.css', 'theme.js', 'favicon.jpeg'])
  router.get('/' + file, (req, res) => res.sendFile(file, { root }));
router.get('/view', (req, res) =>
  res.json({
    name: req.account.name,
    comment: req.canComment,
    projects: req.allowed.map(({ id, name }) => ({ id, name })),
  })
);
router.param('project', (req, res, next, id) => {
  req.project = req.allowed.find((p) => String(p.id) === id);
  if (!req.project) return res.sendStatus(403);
  next();
});
router.get('/view/:project/ep/:month', (req, res) => {
  const result = require('../ep/source').sharedMonth(req.params.month, req.project.uid);
  if (result.error) return res.status(404).json({ error: '공개된 EP 근무표가 없습니다.' });
  res.json(result);
});
router.get('/view/:project', (req, res) => {
  const { id, uid } = req.project;
  res.json(collaboration.projectView(id, uid, 'web/' + req.account.name));
});
router.param('report', (req, res, next, id) => {
  const report = Number(id);
  if (!Number.isSafeInteger(report) || !collaboration.visibleReport(req.project.id, report))
    return res.sendStatus(404);
  req.report = report;
  next();
});
router.get('/view/:project/:report/files/:attachment', (req, res) => {
  try {
    const { source, name } = collaboration.attachmentFile(req.report, Number(req.params.attachment));
    res
      .attachment(name.replace(/[\\/:\x00-\x1f]/g, '_').slice(0, 200) || 'attachment')
      .type('application/octet-stream')
      .send(readFile(source));
  } catch {
    res.sendStatus(404);
  }
});
router.post('/view/:project/:report/comments', (req, res) => {
  if (!req.canComment || require('../team/settings').isFrozen()) return res.sendStatus(403);
  const text = req.body?.text;
  if (typeof text !== 'string' || !text.trim() || text.length > 4000) return res.sendStatus(400);
  db.transaction(() => {
    const id = db
      .prepare('INSERT INTO report_comments(report_id,author,body) VALUES(?,?,?)')
      .run(req.report, req.account.name, text.trim()).lastInsertRowid;
    db.prepare('INSERT INTO project_comment_auth VALUES(?,?,?)').run(
      id,
      req.project.uid,
      'web/' + req.account.name
    );
  })();
  res.sendStatus(201);
});
module.exports = router;
