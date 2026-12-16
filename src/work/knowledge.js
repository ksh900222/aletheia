const db = require('../db');
const router = require('express').Router();
const { at } = require('./journal');
const { add } = require('./calendar');
const isDate = require('../isoDate');
const scheduler = require('../engine/scheduler');
const decisions = () =>
  db
    .prepare("SELECT id,title,data,created FROM work_docs WHERE kind='decision' ORDER BY id DESC")
    .all()
    .map((r) => ({ ...JSON.parse(r.data), id: r.id, title: r.title, created: r.created }));
function documents() {
  const list = [];
  for (const prefix of ['', 'imported_']) {
    const same = prefix ? 'AND s.owner=rs.owner AND r.owner=rs.owner' : '';
    for (const row of db
      .prepare(
        `SELECT ${prefix ? 's.owner' : "'내 기록'"} AS owner,s.id,s.title,c.name AS project,
     s.status,s.description,s.planned_end FROM ${prefix}schedules s JOIN ${prefix}categories c
     ON s.category_id=c.id ${prefix ? 'AND c.owner=s.owner' : ''}`
      )
      .iterate()) {
      list.push({ ...row, date: row.planned_end, body: row.description || '', kind: '일정' });
    }
    for (const row of db
      .prepare(
        `SELECT ${prefix ? 'r.owner' : "'내 기록'"} AS owner,s.id,s.title,s.status,c.name AS project,
     r.id AS report_id,r.report_date AS date,r.body FROM ${prefix}reports r
     LEFT JOIN ${prefix}report_schedules rs ON rs.report_id=r.id ${prefix ? 'AND r.owner=rs.owner' : ''}
     LEFT JOIN ${prefix}schedules s ON s.id=rs.schedule_id ${same}
     LEFT JOIN ${prefix}categories c ON s.category_id=c.id ${prefix ? 'AND c.owner=s.owner' : ''}`
      )
      .iterate()) {
      list.push({ ...row, kind: '리포트' });
    }
  }
  for (const r of decisions())
    list.push({
      owner: '내 기록',
      id: r.schedule_id,
      kind: '결정',
      date: r.created.slice(0, 10),
      title: r.title,
      project: r.project,
      body: r.reason,
    });
  return list;
}
function search(q, exclude) {
  const words = [...new Set(q.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])].slice(0, 30);
  if (!words.length) return [];
  const stems = words.map((w) =>
    w.length >= 3 ? w.replace(/(으로|에서|까지|부터|은|는|이|가|을|를|의|에)$/u, '') : w
  );
  return documents()
    .filter((r) => !exclude || !(r.id === exclude && r.owner === '내 기록'))
    .map((r) => {
      const text = [r.owner, r.project, r.title, r.body].join(' ').toLowerCase();
      const score = words.reduce(
        (n, w, i) => n + (text.includes(w) ? 2 : text.includes(stems[i]) ? 1 : 0),
        0
      );
      return { ...r, score };
    })
    .filter((r) => r.score)
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.kind !== '일정') - Number(a.kind !== '일정') ||
        b.date.localeCompare(a.date)
    )
    .slice(0, 60);
}
function clone({ category_id, name, start }) {
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 200 ||
    !isDate(start) ||
    !Number.isInteger(category_id)
  )
    throw Error('카테고리와 시작일을 확인하세요.');
  return db.scheduleTransaction('template', () => {
    const rows = db
      .prepare('SELECT * FROM schedules WHERE category_id=? ORDER BY planned_start,id')
      .all(category_id);
    if (!rows.length) throw Error('원본 일정이 없습니다.');
    const home = require('../projects/home');
    const scope = home.categoryScope(category_id);
    if (!home.writable({},'category',category_id) || home.nameTaken(name.trim(),scope?.project))
      throw Error('프로젝트 또는 카테고리 이름을 확인하세요.');
    const offset = scheduler.diffDays(rows[0].planned_start, start);
    const id = db
      .prepare('INSERT INTO categories(name,color) SELECT ?,color FROM categories WHERE id=?')
      .run(name.trim(), category_id).lastInsertRowid;
    scope?.attach('categories',id);
    const insert =
      db.prepare(`INSERT INTO schedules(category_id,title,description,planned_start,planned_end,actual_start,actual_end)
     VALUES(?,?,?,?,?,?,?)`);
    const map = new Map();
    for (const s of rows) {
      const a = add(s.planned_start, offset),
        b = add(s.planned_end, offset);
      map.set(s.id, insert.run(id, s.title, s.description, a, b, a, b).lastInsertRowid);
      scope?.addSchedule(map.get(s.id));
    }
    const link =
      db.prepare(`INSERT INTO dependencies(pred_type,pred_id,succ_type,succ_id,link_type,on_delay,relation,lag_days)
    VALUES('schedule',?,'schedule',?,?,?,?,?)`);
    for (const e of db
      .prepare("SELECT * FROM dependencies WHERE pred_type='schedule' AND succ_type='schedule'")
      .all()) {
      if (map.has(e.pred_id) && map.has(e.succ_id))
        link.run(
          map.get(e.pred_id),
          map.get(e.succ_id),
          e.link_type,
          e.on_delay,
          e.relation,
          e.lag_days
        );
    }
    scheduler.recomputeFromScheduleChanges([...map.values()], { forwardOnly: true });
    return { id, count: map.size };
  })();
}
router.get('/', (req, res) =>
  res.json({
    decisions: decisions(),
    versions: db
      .prepare(
        'SELECT stamp,count(*) AS edits FROM work_journal GROUP BY stamp ORDER BY stamp DESC LIMIT 300'
      )
      .all(),
  })
);
router.get('/past', (req, res) => {
  const when = Date.parse(req.query.when);
  if (!Number.isFinite(when)) return res.status(400).json({ error: '시점이 올바르지 않습니다.' });
  res.json(at(db, new Date(when).toISOString()));
});
router.get('/search', (req, res) =>
  res.json(search(String(req.query.q || ''), Number(req.query.exclude)))
);
router.post('/decision', (req, res) => {
  const { id, reason, version } = req.body || {};
  const r =
    Number.isInteger(id) &&
    db
      .prepare(
        `SELECT s.title,c.name AS project,
  COALESCE((SELECT MAX(id) FROM schedule_history WHERE schedule_id=s.id),0) AS version
  FROM schedules s JOIN categories c ON c.id=s.category_id WHERE s.id=?`
      )
      .get(id);
  if (!r || typeof reason !== 'string' || !reason.trim() || reason.length > 5000)
    return res.status(400).json({ error: '일정과 결정 내용을 확인하세요.' });
  if (version !== r.version)
    return res.status(409).json({ error: '일정이 변경되었습니다. 새로고침하세요.' });
  db.prepare("INSERT INTO work_docs(kind,title,data) VALUES('decision',?,?)").run(
    r.title,
    JSON.stringify({ schedule_id: id, version, project: r.project, reason: reason.trim() })
  );
  res.json({ ok: true });
});
router.post('/template', (req, res) => {
  try {
    res.json(clone(req.body || {}));
  } catch (e) {
    res
      .status(400)
      .json({ error: e.code === 'SQLITE_CONSTRAINT_UNIQUE' ? '이미 존재하는 이름입니다.' : e.message });
  }
});
module.exports = { router, documents, search, clone };
