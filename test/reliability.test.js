'use strict';
process.env.ALETHEIA_TEST_MEMORY = '1';
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aletheia-test-'));
process.env.ALETHEIA_TEST_UPLOADS = temp;
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const db = require('../src/db');
assert.ok(db.memory, 'tests require a disposable in-memory database');
const engine = require('../src/engine/scheduler');
const exporter = require('../src/team/exporter');
const sync = require('../src/team/sync');
const cache = require('../src/team/cache');

beforeEach(() => {
  cache.setMode('OFF');
  db.exec(`DELETE FROM sprint_groups; DELETE FROM reports; DELETE FROM dependencies;
    DELETE FROM schedules; DELETE FROM categories;
    INSERT INTO categories(id,name) VALUES (1,'A'),(2,'B'),(3,'C'),(4,'D');`);
});
after(() => db.close());

function schedule(id, day, cat = id) {
  const date = '2026-05-' + String(day).padStart(2, '0');
  db.prepare(`INSERT INTO schedules(id,category_id,title,planned_start,planned_end,actual_start,actual_end)
    VALUES(?,?,'task',?,?,?,?)`).run(id, cat, date, date, date, date);
}
function edge(a,b,policy='auto_shift',to='schedule',from='schedule') {
  db.prepare(`INSERT INTO dependencies(pred_type,pred_id,succ_type,succ_id,link_type,on_delay)
    VALUES(?,?,?,?,'strong',?)`).run(from,a,to,b,policy);
}
function dates() {
  return db.prepare('SELECT actual_start FROM schedules ORDER BY id').all()
    .map(r => Number(r.actual_start.slice(-2)));
}

test('editing C cannot silently invalidate A → B', () => {
  schedule(1,10); schedule(2,5); schedule(3,12);
  edge(1,2); edge(2,3);
  engine.recomputeFromScheduleChange(1);
  assert.deepEqual(dates(),[10,10,12]);
  assert.deepEqual(engine.recomputeFromScheduleChange(3).conflicts,[]);
  assert.deepEqual(dates(),[10,10,12]);
  assert.ok(engine.wouldCreateCycle('schedule',3,'schedule',1));
});

test('backward shift preserves edited date and leaves unrelated tasks unchanged', () => {
  schedule(1,10); schedule(2,5); schedule(3,4);
  edge(1,2);
  db.exec("UPDATE schedules SET actual_start='2026-05-08' WHERE id=3");
  engine.recomputeFromScheduleChange(2);
  assert.deepEqual(dates(),[5,5,8]);
});

test('warning predecessor does not silently increase automatic delay', () => {
  schedule(1,10); schedule(2,5); schedule(3,12);
  edge(1,2); edge(3,2,'warn_only');
  const result = engine.recomputeFromScheduleChange(1);
  assert.deepEqual(dates(),[10,10,12]);
  assert.equal(result.conflicts.length,1);
  assert.equal(result.conflicts[0].required_min_start,'2026-05-12');
});

test('category shift rechecks outgoing member constraints in reverse edge order', () => {
  schedule(1,10); schedule(2,5); schedule(3,7,2); schedule(4,8);
  edge(3,4); edge(1,2,'auto_shift','category');
  engine.recomputeFromScheduleChange(1);
  assert.deepEqual(dates(),[10,10,12,12]);
  assert.deepEqual(engine.recomputeAll().conflicts,[]);
});

test('backward pass can resolve a member constraint before shifting its category', () => {
  schedule(1,5); schedule(2,7,1);
  edge(2,1,'auto_shift','category');
  engine.recomputeFromScheduleChange(2);
  assert.deepEqual(dates(),[5,5]);
});

test('non-convergent category shifts roll back the entire calculation', () => {
  schedule(3,9); edge(2,3);
  schedule(1,5); schedule(2,7,1);
  edge(2,1,'auto_shift','category');
  const version = exporter.computeVersion();
  assert.throws(() => engine.recomputeFromScheduleChange(3), /unstable/);
  assert.deepEqual(dates(),[5,7,9]);
  assert.equal(exporter.computeVersion(),version);
});

function reports() {
  db.exec(`INSERT INTO reports(id,report_date,body,exclude_from_team) VALUES
    (1,'2026-05-01','shared',0),(2,'2026-05-01','personal',1);`);
}
test('revision tracks child inserts and rapid updates but ignores replica writes', () => {
  reports();
  const versions = [exporter.computeVersion()];
  for (const sql of [
    "INSERT INTO attachments(report_id,kind,path,display_name) VALUES(2,'upload','x','x')",
    "UPDATE attachments SET display_name='y'",
    "UPDATE reports SET body='two' WHERE id=1",
    "UPDATE reports SET body='three' WHERE id=1",
  ]) {
    db.exec(sql);
    versions.push(exporter.computeVersion());
  }
  assert.equal(new Set(versions).size,versions.length);
  db.exec("INSERT INTO sprint_groups(creator,id,name) VALUES('peer',1,'demo')");
  assert.equal(exporter.computeVersion(),versions.at(-1));
  const data = exporter.collectSnapshot();
  assert.deepEqual(data.attachments,[]);
  assert.deepEqual(data.reports.map(r=>r.id),[1]);
});

async function serve(t, owner) {
  const app = express();
  app.use(express.json());
  app.use((req,res,next) => { req.isOwner = owner; next(); });
  const attachments = require('../src/routes/attachments');
  app.use('/uploads', attachments.serveUploads);
  app.use('/reports',require('../src/routes/reports'));
  app.use(attachments);
  app.use('/schedules',require('../src/routes/schedules'));
  app.use((err,req,res,next) => res.status(500).json({ error: err.message }));
  const server = app.listen(0,'127.0.0.1');
  await require('node:events').once(server,'listening');
  t.after(() => server.close());
  return 'http://127.0.0.1:' + server.address().port;
}
test('remote list, detail and write responses respect hidden reports', async t => {
  reports();
  const url = await serve(t,false);
  const rows = await (await fetch(url+'/reports?date=2026-05-01')).json();
  assert.deepEqual(rows.map(r=>r.id),[1]);
  for (const method of ['GET','PUT','DELETE']) {
    assert.equal((await fetch(url+'/reports/2',{method})).status,404);
  }
  const local = await serve(t,true);
  assert.equal((await (await fetch(local+'/reports/2')).json()).body,'personal');
});

test('schedule write and cascade roll back together on database failure', async t => {
  schedule(1,10); schedule(2,10); edge(1,2);
  db.exec(`CREATE TEMP TRIGGER fail_shift BEFORE UPDATE ON schedules WHEN NEW.id=2
    BEGIN SELECT RAISE(ABORT,'test_shift'); END`);
  t.after(() => db.exec('DROP TRIGGER fail_shift'));
  const url = await serve(t,true);
  const res = await fetch(url+'/schedules/1',{method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({planned_start:'2026-05-12',planned_end:'2026-05-12'})});
  assert.equal((await res.json()).error,'test_shift');
  assert.deepEqual(dates(),[10,10]);
  assert.equal(db.prepare('SELECT planned_start FROM schedules WHERE id=1').get().planned_start,'2026-05-10');
});

test('replication retries a failed transaction and removes withdrawn snapshots only on success',async t => {
  t.mock.method(require('../src/team/settings'),'get',()=>({sharedToken:'test'}));
  db.exec(`INSERT INTO sprint_groups(creator,id,name) VALUES('',1,'own');
    INSERT INTO sprint_group_members(group_creator,group_id,report_owner,report_id)
    VALUES('',1,'peer',42)`);
  const peer = {name:'peer',host:'example.invalid',port:3000};
  const data = {reports:[],sprint_groups:[],sprint_group_members:[
    {group_id:99,report_owner:'',report_id:42,snapshot_updated_at:'now'}]};
  t.mock.method(global,'fetch',async () => Response.json({owner:'peer',version:'v1',data}));
  const count = () => db.prepare('SELECT count(*) n FROM sprint_group_members').get().n;
  await sync.syncPeer(peer);
  assert.equal(cache.getPeerState('peer').status,'fail');
  assert.equal(cache.getPeerState('peer').version,undefined);
  assert.equal(count(),1);
  data.sprint_group_members=[];
  await sync.syncPeer(peer);
  assert.equal(cache.getPeerState('peer').version,'v1');
  assert.equal(count(),0);
});


test('calendar checks reject impossible dates and accept leap years', () => {
  const valid = require('../src/isoDate');
  assert.ok(valid('2024-02-29'));
  for (const d of ['2025-02-29','2026-04-31','2026-13-01',null,['2026-04-01']]) {
    assert.equal(valid(d), false);
  }
});

test('browser formatting helpers preserve date and escaping behavior', () => {
  const ctx = {};
  require('node:vm').runInNewContext(require('node:fs').readFileSync(
    require.resolve('../public/format.js'),'utf8'),ctx);
  assert.equal(ctx.daysBetweenInclusive('2024-02-28','2024-03-01'),3);
  assert.equal(ctx.addDaysIso('2024-02-28',1),'2024-02-29');
  assert.equal(ctx.escapeHtml('<tag>'),'&lt;tag&gt;');
  assert.match(ctx.linkifyHtml('https://example.org.'), /<\/a>\.$/);
});

test('file downloads follow report visibility and orphan files stay local', async t => {
  reports();
  fs.writeFileSync(path.join(temp,'file.txt'),'test');
  const remote = await serve(t,false);
  const local = await serve(t,true);
  const route = '/uploads/file.txt';
  assert.equal((await fetch(remote+route)).status,404);
  db.exec("INSERT INTO attachments(report_id,kind,path,display_name) VALUES(2,'upload','file.txt','file.txt')");
  assert.equal((await fetch(remote+route)).status,404);
  assert.equal(await (await fetch(local+route)).text(),'test');
  db.exec('UPDATE reports SET exclude_from_team=0 WHERE id=2');
  assert.equal(await (await fetch(remote+route)).text(),'test');
});

test('legacy migration stops on backup failure and preserves WAL records in verified backup', () => {
  const migrate = require('../src/migrateReports');
  const Database = require('better-sqlite3');
  const file = path.join(temp,'legacy.db');
  const legacy = new Database(file);
  try {
    legacy.pragma('journal_mode=WAL');
    legacy.exec("CREATE TABLE schema_migrations(name TEXT PRIMARY KEY); CREATE TABLE reports(body TEXT); INSERT INTO reports VALUES('legacy')");
    assert.throws(() => migrate(legacy,path.join(temp,'missing','legacy.db')));
    assert.equal(legacy.prepare('SELECT body FROM reports').get().body,'legacy');
    migrate(legacy,file);
    assert.equal(legacy.prepare('SELECT COUNT(*) n FROM reports').get().n,0);
    const backup = fs.readdirSync(temp).find(n => n.startsWith('legacy.db.backup-'));
    const copy = new Database(path.join(temp,backup),{readonly:true});
    try { assert.equal(copy.prepare('SELECT body FROM reports').get().body,'legacy'); }
    finally { copy.close(); }
    legacy.exec("INSERT INTO reports VALUES('new')");
    migrate(legacy,file);
    assert.equal(legacy.prepare('SELECT body FROM reports').get().body,'new');
  } finally { legacy.close(); }
});
