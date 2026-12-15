'use strict';
process.env.ALETHEIA_TEST_MEMORY = '1';
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const db = require('../src/db');
const scheduler = require('../src/engine/scheduler');
assert.ok(db.memory);
let server, base;
before(async () => {
  const app = express();
  app.use(express.json());
  // Exercise both views without relying on a particular LAN address.
  app.use((req,res,next) => { req.isOwner = req.get('X-Test-View') !== 'remote'; next(); });
  app.use('/schedules',require('../src/routes/schedules'));
  app.use('/tasks',require('../src/routes/tasks'));
  app.use((err,req,res,next) => res.status(500).json({error:err.message}));
  server = app.listen(0,'127.0.0.1');
  await require('node:events').once(server,'listening');
  base = 'http://127.0.0.1:' + server.address().port;
});
beforeEach(() => {
  db.exec(`DELETE FROM task_requests; DELETE FROM dependencies; DELETE FROM schedules;
    DELETE FROM categories; INSERT INTO categories(id,name) VALUES(1,'work')`);
});
after(() => { server.close(); db.close(); });

async function request(method, path, body, expected = 200, view = 'local') {
  const res = await fetch(base+path, {method, headers: {
    'Content-Type':'application/json', 'X-Test-View':view
  }, body:JSON.stringify(body)});
  const data = res.status === 204 ? null : await res.json();
  assert.equal(res.status,expected,JSON.stringify(data));
  return data;
}
const plan = {title:'Draft',category_id:1,planned_start:'2026-05-01',planned_end:'2026-05-03'};
const create = async extra => (await request('POST','/schedules',{...plan,...extra},201)).schedule;
const read = id => request('GET','/schedules/'+id);
const history = id => request('GET','/schedules/'+id+'/history');
const edit = async (id,data) => (await request('PUT','/schedules/'+id,data)).schedule;

test('migration captures the available plan once and does not infer performance', () => {
  const Database = require('better-sqlite3');
  const legacy = new Database(':memory:');
  try {
    legacy.exec(`CREATE TABLE schedules(id INTEGER PRIMARY KEY, title, description, status, priority,
      category_id, planned_start, planned_end, actual_start, actual_end);
      INSERT INTO schedules(id,planned_start,planned_end,actual_start,status)
      VALUES(99,'2025-02-01','2025-02-03','2025-02-02','done')`);
    require('../src/scheduleTracking').install(legacy);
    const saved = legacy.prepare('SELECT * FROM schedule_tracking').get();
    assert.equal(saved.baseline_source,'migration');
    assert.equal(saved.baseline_start,'2025-02-01');
    assert.equal(saved.performed_start,null);
    assert.equal(saved.performed_end,null);
    legacy.scheduleTransaction('edit',()=>legacy.exec("UPDATE schedules SET planned_end='2025-02-05'"))();
    assert.deepEqual(legacy.prepare('SELECT * FROM schedule_tracking').get(),saved);
  } finally { legacy.close(); }
});

test('baseline and manual dates survive shifts; intermediate engine states are not logged', async () => {
  const a = await create({});
  const b = await create({performed_start:'2026-05-02',performed_end:'2026-05-04'});
  db.prepare(`INSERT INTO dependencies(pred_type,pred_id,succ_type,succ_id,link_type)
    VALUES('schedule',?,'schedule',?,'strong')`).run(a.id,b.id);
  await edit(a.id,{planned_start:'2026-05-09',planned_end:'2026-05-11'});
  const shifted = await read(b.id);
  assert.equal(shifted.forecast_end,'2026-05-11');
  assert.equal(shifted.actual_end,shifted.forecast_end);
  assert.equal(shifted.baseline_end,'2026-05-03');
  assert.equal(shifted.performed_end,'2026-05-04');
  scheduler.recomputeFromScheduleChange(a.id);
  const {items} = await history(b.id);
  assert.deepEqual(items.map(i=>i.source),['cascade','created']);
  assert.deepEqual(items[0].changes.forecast_end,['2026-05-03','2026-05-11']);
  assert.equal((await read(a.id)).baseline_start,plan.planned_start);
});

test('dates validate independently of status; old clients preserve them and explicit null clears them', async () => {
  const s = await create({status:'done'});
  assert.equal(s.performed_end,null);
  for (const data of [{performed_end:'2026-05-06'}, {performed_start:'2025-02-29'},
    {performed_start:'2026-05-04',performed_end:'2026-05-02'}]) {
    await request('PUT','/schedules/'+s.id,data,400);
  }
  assert.equal((await history(s.id)).items.length,1);
  await edit(s.id,{performed_start:'2026-05-02',description:'notes'});
  assert.equal((await edit(s.id,{status:'in_progress'})).performed_start,'2026-05-02');
  const cleared = await edit(s.id,{performed_start:null,description:null});
  assert.equal(cleared.performed_start,null);
  assert.equal(cleared.description,null);
});

test('remote reads, snapshots and exported archives omit private records', async () => {
  const s = await create({performed_start:'2026-05-02'});
  const url = '/schedules/'+s.id;
  const remote = path => request('GET',path,undefined,200,'remote');
  for (const row of [await remote(url),(await remote('/schedules'))[0],
    require('../src/team/exporter').collectSnapshot().schedules[0],
    require('../src/team/archiveExporter').collectOwnSnapshot().schedules[0]]) {
    assert.ok(row);
    for (const k of ['performed_start','baseline_start','history_version']) assert.ok(!(k in row));
  }
  await request('GET',url+'/history',undefined,404,'remote');
  await request('PUT',url,{performed_start:null},403,'remote');
  assert.equal((await read(s.id)).performed_start,'2026-05-02');
});

test('stale saves conflict and history pagination stays stable across new edits', async () => {
  const s = await create({});
  for (let i=0;i<20;i++) await edit(s.id,{title:'Edit '+i});
  await request('PUT','/schedules/'+s.id,{history_version:s.history_version,title:'Old'},409);
  const page = await history(s.id);
  assert.equal(page.items.length,20);
  assert.deepEqual(page.items[0].changes.title,['Edit 18','Edit 19']);
  await edit(s.id,{title:'New'});
  const rest = await request('GET','/schedules/'+s.id+'/history?before='+page.next);
  assert.deepEqual(rest.items.map(i=>i.id),[s.history_version]);
  assert.equal(rest.next,null);
  await request('DELETE','/schedules/'+s.id,undefined,204);
  for (const table of ['schedule_tracking','schedule_history']) {
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0);
  }
});

test('failed logging rolls back both actual work and schedule updates', async () => {
  const s = await create({});
  db.exec(`CREATE TEMP TRIGGER reject_log BEFORE INSERT ON schedule_history
    BEGIN SELECT RAISE(ABORT,'reject_log'); END`);
  try {
    const e = await request('PUT','/schedules/'+s.id,
      {title:'changed',performed_start:'2026-05-02'},500);
    assert.equal(e.error,'reject_log');
    assert.deepEqual(await read(s.id),s);
  } finally { db.exec('DROP TRIGGER reject_log'); }
});

test('linked task edits retain baseline and participate in schedule history', async () => {
  db.exec("INSERT INTO task_requests(id,direction,sender,recipient) VALUES(1,'inbound','a','b')");
  const path = '/tasks/1/save-schedule';
  const {schedule_id:id} = await request('POST',path,plan);
  await request('POST',path,{...plan,planned_end:'2026-05-08'});
  assert.equal((await read(id)).baseline_end,plan.planned_end);
  assert.deepEqual((await history(id)).items.map(e=>e.source),['task','created']);
});
