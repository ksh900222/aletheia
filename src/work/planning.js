const db = require('../db');
const date = require('../isoDate');
const { solve } = require('./calendar');
const { getMerged } = require('../holidays');
const router = require('express').Router();
const save = db.prepare('INSERT INTO work_docs(kind,title,data) VALUES(?,?,?)');
const profiles = () =>
  db
    .prepare("SELECT data FROM work_docs WHERE kind='profile'")
    .all()
    .map((r) => JSON.parse(r.data));
const tasks = () =>
  db
    .prepare(
      `SELECT s.*,COALESCE(w.person,'나') AS person,w.hours,w.target,w.milestone,
 t.performed_end,COALESCE((SELECT MAX(id) FROM schedule_history WHERE schedule_id=s.id),0) AS history_version
 FROM schedules s JOIN schedule_tracking t ON t.schedule_id=s.id LEFT JOIN work_info w ON w.schedule_id=s.id`
    )
    .all();
const rules = () => db.prepare('SELECT * FROM dependencies').all();
function title(v) {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= 200;
}
router.get('/', (req, res) =>
  res.json({
    profiles: profiles(),
    scenarios: db
      .prepare("SELECT id,title,created,data FROM work_docs WHERE kind='scenario' ORDER BY id DESC")
      .all()
      .map((r) => ({ ...r, data: JSON.parse(r.data) })),
  })
);
router.post('/profile', (req, res) => {
  const { name, days, capacity, leave } = req.body;
  if (
    !title(name) ||
    !Array.isArray(days) ||
    !days.length ||
    !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) ||
    !Number.isFinite(capacity) ||
    capacity < 0.5 ||
    capacity > 24 ||
    !Array.isArray(leave) ||
    !leave.every(date)
  )
    return res.status(400).json({ error: '휴가 날짜, 근무 요일, 근무 시간을 확인하세요.' });
  db.transaction(() => {
    db.prepare("DELETE FROM work_docs WHERE kind='profile' AND title=?").run(name);
    save.run('profile', name, JSON.stringify({ name, days, capacity, leave }));
  })();
  res.json({ ok: true });
});
router.post('/info', (req, res) => {
  const { id, person, hours, target, milestone } = req.body;
  if (
    !title(person) ||
    !Number.isFinite(hours) ||
    hours < 0 ||
    hours > 8760 ||
    (target && !date(target)) ||
    !Number.isInteger(id) ||
    !db.prepare('SELECT 1 FROM schedules WHERE id=?').get(id)
  )
    return res.status(400).json({ error: '일정과 시간, 목표일을 확인하세요.' });
  db.prepare('INSERT OR REPLACE INTO work_info VALUES(?,?,?,?,?)').run(
    id,
    person,
    hours,
    target || null,
    milestone ? 1 : 0
  );
  res.json({ ok: true });
});
router.post('/solve', (req, res) => {
  try {
    const { name, offset } = req.body;
    const result = solve(tasks(), rules(), profiles(), getMerged().dates, offset);
    if (name) {
      if (!title(name)) throw Error('시나리오 이름을 확인하세요.');
      save.run('scenario', name, JSON.stringify(result));
    }
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
module.exports = router;
