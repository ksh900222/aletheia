'use strict';
process.env.ALETHEIA_TEST_MEMORY='1';
const {test, before, beforeEach, after} = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const db = require('../src/db');
const {computeVersion} = require('../src/team/exporter');
const {bottlenecks,run} = require('../src/engine/impact');
assert.ok(db.memory);
let server, base;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req,res,next) => { req.isOwner = true; next(); });
  app.use('/schedules',require('../src/routes/schedules'));
  app.use('/dependencies',require('../src/routes/dependencies'));
  server = app.listen(0,'127.0.0.1');
  await require('node:events').once(server,'listening');
  base = 'http://127.0.0.1:'+server.address().port;
});
after(()=>{server.close();db.close();});
beforeEach(()=>{
  db.exec(`DELETE FROM dependencies; DELETE FROM schedules; DELETE FROM categories;
    INSERT INTO categories(id,name) VALUES(1,'work')`);
});
const day = n => '2026-05-'+String(n).padStart(2,'0');
const dates = (id,a,b) => ({id,planned_start:day(a),planned_end:day(b)});
function add(id,a,b) {
  db.prepare(`INSERT INTO schedules(id,title,category_id,planned_start,planned_end,actual_start,actual_end)
    VALUES(?,?,1,?,?,?,?)`).run(id,'S'+id,day(a),day(b),day(a),day(b));
}
const row = id => db.prepare('SELECT * FROM schedules WHERE id=?').get(id);
const payload = (a,b,extra={}) => ({pred_type:'schedule',pred_id:a,succ_type:'schedule',
  succ_id:b,link_type:'strong', ...extra});
async function send(path,body,status=200,method='POST') {
  const res = await fetch(base+path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data = await res.json();
  assert.equal(res.status,status,JSON.stringify(data));
  return data;
}
function snapshot() {
  return ['schedules','schedule_history','schedule_tracking','sync_revision','sqlite_sequence']
    .map(t=>db.prepare('SELECT * FROM '+t).all());
}
test('preview never commits history or revisions and matches a grouped apply',async()=>{
  add(1,1,2); add(2,3,4); add(3,5,6); add(4,7,8);
  for (let id=1;id<4;id++) await send('/dependencies',payload(id,id+1,{relation:'FS'}),201);
  const moves = [dates(2,5,6),dates(1,3,4)];
  const before = snapshot();
  const report = await send('/schedules/preview',{moves});
  assert.deepEqual(snapshot(),before);
  assert.equal(report.finish.days,2);
  assert.equal(report.counts.direct,1);
  assert.equal(report.counts.indirect,1);
  assert.deepEqual(report,run({moves:[...moves].reverse()},true,true));
  const result = await send('/schedules/apply',{moves,version:report.version});
  assert.deepEqual(result,report);
  assert.equal(row(4).actual_end,day(10));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM schedule_history').get().n,4);
  await send('/schedules/apply',{moves,version:report.version},409);
});
test('FS crosses leap day; FF respects successor duration and reversed edits',async()=>{
  add(1,1,4); add(2,1,2);
  const fs = await send('/dependencies',payload(1,2,{relation:'FS',lag_days:2}),201);
  assert.equal(row(2).actual_start,day(7));
  await send('/dependencies/'+fs.id,{relation:'FF',lag_days:1},200,'PUT');
  assert.equal(row(2).actual_start,day(4));
  assert.equal(row(2).actual_end,day(5));
  const [m] = [dates(2,2,3)];
  const report = run({moves:[m]},true,true);
  assert.equal(report.counts.upstream,1);
  await send('/schedules/2',{...m,preview_version:report.version},200,'PUT');
  assert.equal(row(1).actual_end,day(2));
  assert.equal(row(2).actual_end,day(3));
  assert.equal(require('../src/engine/scheduler').requiredStart(
    {relation:'FS',lag_days:1},'2024-02-26','2024-02-28','2024-02-28','2024-03-02'),'2024-03-01');
});
test('triple timing applies on both edges and invalid lag is rejected atomically',async()=>{
  for (const id of [1,2,3]) add(id,1,2);
  const side = id=>({type:'schedule',id});
  const body = {pred:side(1),current:side(2),succ:side(3),link_type:'strong',relation:'FS',lag_days:1};
  await send('/dependencies/triple',{...body,lag_days:1.5},400);
  await send('/dependencies',payload(1,2,{relation:'BAD'}),400);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM dependencies').get().n,0);
  const {created} = await send('/dependencies/triple',body,201);
  assert.deepEqual(created.map(e=>e.relation),['FS','FS']);
  assert.equal(row(3).actual_start,day(7));
});
test('bottleneck ranking deduplicates a diamond, separates warnings and ignores weak links',async()=>{
  for (let id=1;id<=6;id++) add(id,1,2);
  for (const [a,b] of [[1,2],[1,3],[2,4],[3,4]]) await send('/dependencies',payload(a,b),201);
  await send('/dependencies',payload(1,5,{relation:'FS',on_delay:'warn_only'}),201);
  await send('/dependencies',payload(1,6,{link_type:'weak'}),201);
  const {ranking,conflicts} = bottlenecks();
  assert.equal(ranking[0].direct,3);
  assert.equal(ranking[0].indirect,1);
  assert.equal(ranking[0].exposed,3);
  assert.equal(conflicts.length,1);
  const report = run({moves:[dates(1,3,4)]},true,true);
  assert.equal(report.counts.direct,2);
  assert.equal(report.counts.indirect,1);
  assert.equal(report.conflicts[0].required_min_start,day(5));
  db.exec("UPDATE schedules SET status='done' WHERE id=4");
  assert.equal(bottlenecks().ranking[0].exposed,2);
});
test('invalid batches and stale editor previews do not change any row',async()=>{
  add(1,1,2); add(2,1,2);
  const version = computeVersion();
  const m = dates(1,2,3);
  for (const moves of [[m,m],[m,dates(2,6,4)],[m,dates(99,1,2)],[]]) {
    await send('/schedules/apply',{version,moves},400);
  }
  assert.equal(version,computeVersion());
  await send('/dependencies',payload(1,2),201);
  await send('/schedules/1',{...m,preview_version:version},409,'PUT');
  assert.equal(row(1).planned_start,day(1));
});
test('group moves keep an explicitly selected predecessor when successor plan predates its forecast',async()=>{
  add(1,1,5); add(2,1,3); add(3,1,3);
  await send('/dependencies',payload(1,2,{relation:'FS',lag_days:1}),201);
  await send('/dependencies',payload(2,3,{relation:'FS'}),201);
  const moves = [dates(1,2,6),dates(2,2,4)];
  const preview = run({moves},true,true);
  assert.equal(preview.finish.days,1);
  assert.deepEqual(preview.changes.map(c=>c.days),[1,1,1]);
  run({moves,version:preview.version},false,true);
  assert.equal(row(1).actual_start,day(2));
  assert.equal(row(2).actual_start,day(8));
  assert.equal(row(3).actual_start,day(11));
});
test('SS lag and reversed insertion order propagate only along strong links',async()=>{
  for (const id of [1,2,3,4]) add(id,1,2);
  await send('/dependencies',payload(3,4,{link_type:'copy'}),201);
  await send('/dependencies',payload(2,3,{lag_days:2}),201);
  await send('/dependencies',payload(1,2,{lag_days:1}),201);
  assert.equal(row(3).actual_start,day(4));
  const preview = run({moves:[dates(1,4,5)]},true,true);
  assert.deepEqual(preview.changes.map(r=>r.id),[1,2,3]);
  assert.deepEqual(preview.changes[2].after,[day(7),day(8)]);
  assert.equal(row(4).actual_start,day(1));
});
test('calendar overflow rolls back apply as well as preview',async()=>{
  add(1,1,2);add(2,3,4);
  await send('/dependencies',payload(1,2,{relation:'FS'}),201);
  const moves = [{id:1,planned_start:'9999-12-30',planned_end:'9999-12-31'}];
  const before = snapshot();
  for (const preview of [true,false]) {
    assert.throws(()=>run({moves,version:computeVersion()},preview,true),/schedule_date_overflow/);
    assert.deepEqual(snapshot(),before);
  }
});
