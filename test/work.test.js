process.env.ALETHEIA_TEST_MEMORY = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const { solve } = require('../src/work/calendar');
const task = (id) => ({
  id,
  title: '개발' + id,
  planned_start: '2026-12-18',
  planned_end: '2026-12-18',
  person: '나',
  hours: 8,
});
const edge = (id, relation, lag_days = 0) => ({
  pred_type: 'schedule',
  pred_id: 1,
  succ_type: 'schedule',
  succ_id: id,
  link_type: 'strong',
  on_delay: 'auto_shift',
  relation,
  lag_days,
});
test('business calendar propagation, float, targets and overbooking', () => {
  const r = solve(
    [task(1), { ...task(2), hours: 16, target: '2026-12-23' }, task(3)],
    [edge(2, 'FS')],
    [{ name: '나', capacity: 8, days: [1, 2, 3, 4, 5], leave: ['2026-12-21'] }],
    ['2026-12-22']
  );
  const by = (id) => r.jobs.find((t) => t.id === id);
  assert.equal(by(2).start, '2026-12-23');
  assert.equal(r.finish, '2026-12-24');
  assert.equal(by(2).late, 1);
  assert.equal(by(1).float, 0);
  assert.equal(by(3).float, 6);
  assert.deepEqual(
    r.overloads.map((r) => [r.date, r.hours]),
    [['2026-12-18', 16]]
  );
});
test('SS and FF constraints, milestones and completed work', () => {
  const { jobs } = solve(
    [
      { ...task(1), hours: 16 },
      { ...task(2), milestone: true },
      task(3),
      { ...task(4), status: 'done' },
    ],
    [edge(2, 'SS', 3), edge(3, 'FF', 1)],
    []
  );
  assert.deepEqual(
    jobs.map((t) => [t.hours, t.end]),
    [
      [16, '2026-12-21'],
      [0, '2026-12-21'],
      [8, '2026-12-22'],
    ]
  );
  assert.throws(() => solve([task(1)], [edge(1, 'SS')], []), /순환/);
});
const db = require('../src/db');
const { clone, search } = require('../src/work/knowledge');
const { at } = require('../src/work/journal');
test('time travel survives deletion, template keeps relative dates and internal edges only', () => {
  db.exec(`INSERT INTO categories(name) VALUES('시험');
 INSERT INTO schedules(category_id,title,planned_start,planned_end,status) VALUES
 (1,'문서 검토','2026-01-01','2026-01-01','done'),(1,'배포','2026-01-02','2026-01-03','pending');
 INSERT INTO dependencies(pred_type,pred_id,succ_type,succ_id,link_type,relation) VALUES('schedule',1,'schedule',2,'strong','FS');`);
  db.exec("UPDATE work_journal SET stamp='2026-01-01T00:00:00.000Z'");
  assert.equal(clone({ name: '다음', category_id: 1, start: '2026-03-01' }).count, 2);
  assert.equal(db.prepare('SELECT status FROM schedules WHERE id=3').get().status, 'pending');
  assert.equal(
    db.prepare('SELECT planned_end FROM schedules WHERE id=4').get().planned_end,
    '2026-03-03'
  );
  assert.equal(db.prepare('SELECT succ_id FROM dependencies WHERE pred_id=3').get().succ_id, 4);
  assert.equal(search('문서', 3).length, 1);
  db.exec('DELETE FROM schedules WHERE id=1');
  assert.equal(at(db, '2026-01-02').schedules.length, 2);
  assert.equal(at(db, '9999').schedules.length, 3);
});
const { extract, generate, validate } = require('../src/work/assistant');
test('meeting tasks use explicit dates, Korean weekdays and inclusive duration', () => {
  const now = '2026-12-15';
  const tasks = extract(
    '회의 진행\nTODO: 다음 주 월요일부터 3일간 설계 검토\n- [ ] 내일 발표',
    true,
    now
  );
  assert.deepEqual(
    tasks.map((t) => [t.title, t.start, t.end]),
    [
      ['설계 검토', '2026-12-21', '2026-12-23'],
      ['발표', '2026-12-16', '2026-12-16'],
    ]
  );
  assert.throws(() => extract('2027-02-29 시험', false, now));
  assert.throws(() => validate([{ title: 'x', start: '2026-12-15', end: '2026-12-01' }]));
});
test('Ollama requests stay on loopback and only use model output as text', async (t) => {
  const prev = process.env.ALETHEIA_OLLAMA_MODEL;
  t.after(() => {
    if (prev === undefined) delete process.env.ALETHEIA_OLLAMA_MODEL;
    else process.env.ALETHEIA_OLLAMA_MODEL = prev;
  });
  process.env.ALETHEIA_OLLAMA_MODEL = 'demo';
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat');
    assert.equal(JSON.parse(options.body).stream, false);
    return Response.json({ message: { content: '요약' } });
  });
  assert.equal(await generate('질문', '자료'), '요약');
});
test('journal publishes a single final state for a cascade and none on rollback', () => {
  const before = db.prepare('SELECT max(seq) AS seq FROM work_journal').get().seq;
  const cat = db.prepare("INSERT INTO categories(name) VALUES('journal-test')").run().lastInsertRowid;
  const id = db.scheduleTransaction('edit', () => {
    const key = db
      .prepare(
        "INSERT INTO schedules(category_id,title,planned_start,planned_end) VALUES(?,'before','2026-01-31','2026-01-31')"
      )
      .run(cat).lastInsertRowid;
    db.prepare("UPDATE schedules SET title='after' WHERE id=?").run(key);
    return key;
  })();
  const read = db.prepare("SELECT data FROM work_journal WHERE kind='schedules' AND seq>? AND entity=?");
  assert.equal(read.all(before, String(id)).length, 1);
  assert.equal(JSON.parse(read.get(before, String(id)).data).title, 'after');
  assert.throws(
    db.scheduleTransaction('edit', () => {
      db.prepare("UPDATE schedules SET title='rolled back' WHERE id=?").run(id);
      throw Error('cancel');
    })
  );
  assert.equal(read.all(before, String(id)).length, 1);
});
