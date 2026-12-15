const router = require('express').Router();
const db = require('../db');
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  if (!req.isOwner) return res.status(403).json({ error: '서버 PC에서만 이용할 수 있습니다.' });
  next();
});
router.get('/data', (req, res) => {
  const info = Object.fromEntries(
    db
      .prepare('SELECT * FROM work_info')
      .all()
      .map((r) => [r.schedule_id, r])
  );
  const last = db
    .prepare('SELECT schedule_id,MAX(recorded_at) AS stamp FROM schedule_history GROUP BY schedule_id')
    .all();
  const reports = db
    .prepare(
      'SELECT schedule_id,MAX(report_date) AS stamp FROM report_schedules JOIN reports ON reports.id=report_id GROUP BY schedule_id'
    )
    .all();
  const activity = {};
  for (const r of [...last, ...reports])
    if (!activity[r.schedule_id] || activity[r.schedule_id] < r.stamp) activity[r.schedule_id] = r.stamp;
  res.json({ info, activity });
});
router.use('/projects',require('../projects/routes').router);
router.get('/excel', require('./excel'));
router.use('/admin', require('./admin'));
router.use('/planning', require('./planning'));
router.use('/knowledge', require('./knowledge').router);
router.use('/assistant', require('./assistant').router);
router.use('/connectors', require('./connectors').router);
module.exports = router;
