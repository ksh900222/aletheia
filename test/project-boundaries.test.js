const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { once } = require('node:events');
const home = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'aletheia-scope-'));
Object.assign(process.env, {
  ALETHEIA_HOME: home,
  ALETHEIA_TEST_MEMORY: '1',
  ALETHEIA_TEST_UPLOADS: home,
  TEAM_SETTINGS_JSON: home + '/settings.json',
});
fs.writeFileSync(process.env.TEAM_SETTINGS_JSON, '{}');
const db = require('../src/db');
const model = require('../src/projects/model');
const { visibleReport } = require('../src/projects/collaboration');
const server = require('../src/server').listen(0, '127.0.0.1');
before(async () => {
  if (!server.listening) await once(server, 'listening');
});
after(() => {
  server.closeAllConnections();
  server.close();
  db.close();
  fs.rmSync(home, { recursive: true, force: true });
});
async function call(path, body, project, method = body ? 'POST' : 'GET', expected) {
  const headers = project ? { 'X-Aletheia-Project': String(project) } : {};
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
    method, headers, body,
  });
  const data = res.headers.get('content-type')?.startsWith('application/json')
    ? await res.json() : await res.arrayBuffer();
  assert.ok(expected ? res.status === expected : res.ok,
    method + ' ' + path + ' ' + res.status + ' ' + JSON.stringify(data));
  return data;
}
async function project(title) {
  const { id } = model.save({ title, alias: 'owner' });
  const category = (await call('categories', { name: title }, id)).id;
  return { id, category };
}
async function freeze(id) {
  const preview = await call('work/projects/check-record', { id, mode: 'freeze' });
  assert.ok(preview.ready);
  await call('admin/freeze', preview);
  assert.ok(model.frozen(id));
}
async function schedule(category_id, title, date = '2026-12-01') {
  return (await call('schedules', { title, category_id, planned_start: date, planned_end: date })).schedule.id;
}
const report = (data, project) =>
  call('reports', { body: 'original', report_date: '2026-12-01', ...data }, project);
const remove = async id => call('categories/' + id,
  { token: (await call('categories/' + id + '/impact')).token }, null, 'DELETE', 204);
const edge = (pred_id, succ_id, link_type = 'strong', expected = 201) =>
  call('dependencies', { pred_type: 'schedule', pred_id, succ_type: 'schedule', succ_id,
    relation: 'FS', link_type }, null, 'POST', expected);
const dates = id => db.prepare('SELECT planned_start,actual_start FROM schedules WHERE id=?')
  .raw().get(id);

test('removing a tag never publishes mixed reports, while same-project tags stay shared', async () => {
  const a = await project('VnV'), b = await project('Lab');
  const extra = (await call('categories', { name: 'extra' }, a.id)).id;
  const mixed = await report({ category_ids: [a.category, b.category] });
  const same = await report({ category_ids: [a.category, extra] });
  const file = new FormData();
  file.append('file', new Blob(['attachment']), 'test.txt');
  await call('reports/' + mixed.id + '/attachments/upload', file);
  const visible = r => visibleReport(a.id, r.id, true);
  assert.equal(visible(mixed), false);
  assert.equal(visible(same), true);
  await remove(b.category);
  await remove(extra);
  assert.equal(visible(mixed), false);
  assert.equal(visible(same), true);
  const saved = await call('reports/' + mixed.id);
  assert.equal(saved.attachments.length, 1);
  assert.equal(saved.exclude_from_team, 1);
  await call('reports/' + mixed.id, { exclude_from_team: 0 }, a.id, 'PUT');
  assert.equal(visible(mixed), true);
});

test('partial schedule and category lists cannot detach outside records from a legacy report', async () => {
  const a = await project('one'), b = await project('two');
  const x = await schedule(a.category, 'x'), y = await schedule(b.category, 'y');
  const r = await report({ schedule_ids: [x, y], category_ids: [a.category, b.category] });
  const partial = { schedule_ids: [x], category_ids: [a.category], body: 'edited' };
  await call('reports/' + r.id, partial, a.id, 'PUT');
  const current = await call('reports/' + r.id);
  assert.deepEqual(current.schedules.map(s => s.id), [x, y]);
  assert.deepEqual(current.categories.map(c => c.id), [a.category, b.category]);
  assert.equal(current.body, 'edited');
  await call('reports/' + r.id, partial, null, 'PUT', 409);
  assert.equal(visibleReport(a.id, r.id, true), false);
});

test('All cannot modify frozen reports, their attachments or comments, including legacy records', async () => {
  const p = await project('finished');
  const id = await schedule(p.category, 'task');
  const direct = await report({}, p.id);
  const tag = await report({ category_ids: [p.category] });
  const linked = await report({ schedule_ids: [id] });
  const path = 'reports/' + linked.id;
  const file = new FormData();
  file.append('file', new Blob(['test']), 'file.txt');
  const att = await call(path + '/attachments/upload', file);
  const comment = db.prepare("INSERT INTO report_comments(report_id,author,body) VALUES(?,'A','test')")
    .run(linked.id).lastInsertRowid;
  await freeze(p.id);
  for (const r of [direct, tag, linked]) {
    const url = 'reports/' + r.id;
    assert.equal((await call(url)).frozen, true);
    await call(url, { body: 'changed' }, null, 'PUT', 423);
    await call(url, null, null, 'DELETE', 423);
    assert.equal((await call(url)).body, 'original');
  }
  await call(path + '/comments/' + comment + '/ack', {}, null, 'POST', 423);
  await call(path + '/attachments/upload', file, null, 'POST', 423);
  await call('attachments/' + att.id, null, null, 'DELETE', 423);
  await call('reports', { schedule_ids: [id], report_date: '2026-12-01' }, null, 'POST', 423);
  assert.equal((await call(path)).attachments.length, 1);
  assert.equal((await call(path)).comments[0].acknowledged, 0);
});

test('a teammate cannot target another project through a new or previously stored edge', async () => {
  const p = await project('active'), other = await project('closed');
  const local = await schedule(other.category, 'outside');
  const peer = model.connect(p.id, 'paired', { source: 'a'.repeat(32), alias: 'peer',
    rows: [{ id: 1, title: 'remote', actual_start: '2026-12-18', actual_end: '2026-12-20' }] });
  const link = { peer, remote: 1, local, relation: 'FS', lag: 0 };
  await call('work/projects/link', link, null, 'POST', 400);
  const id = db.prepare("INSERT INTO project_edges(peer,remote,local,relation,lag_days) VALUES(?,1,?,'FS',0)")
    .run(peer, local).lastInsertRowid;
  await freeze(other.id);
  assert.throws(() => model.link(link), /같은 프로젝트/);
  for (const action of ['preview', 'apply'])
    assert.throws(() => model.decide({ id, action }), /다른 프로젝트/);
  const info = model.list().find(item => item.id === p.id).members[0].links[0];
  assert.equal(info.state, 'outside');
  assert.equal(info.move, undefined);
  assert.deepEqual(dates(local), ['2026-12-01', '2026-12-01']);
});

test('removing a successor or its category keeps the remaining FS forecast intact', async () => {
  const p = await project('chain');
  const extra = (await call('categories', { name: 'last' }, p.id)).id;
  const a = await schedule(p.category, 'A', '2026-12-10'), b = await schedule(p.category, 'B');
  await edge(a, b);
  for (const dropCategory of [false, true]) {
    const c = await schedule(extra, 'C');
    await edge(b, c);
    assert.equal(dates(c)[1], '2026-12-12');
    if (dropCategory) await remove(extra);
    else await call('schedules/' + c, null, p.id, 'DELETE', 204);
    assert.deepEqual(dates(a), ['2026-12-10', '2026-12-10']);
    assert.deepEqual(dates(b), ['2026-12-01', '2026-12-11']);
  }
});

test('a rebuild touches only the chosen project and skips frozen rows in All', async () => {
  const p = await project('rebuild'), q = await project('outside');
  const a = await schedule(p.category, 'A'), b = await schedule(q.category, 'B');
  db.prepare("UPDATE schedules SET actual_start='2026-12-03' WHERE id IN (?,?)").run(a, b);
  await call('recompute', {}, p.id);
  assert.equal(dates(a)[1], '2026-12-01');
  assert.equal(dates(b)[1], '2026-12-03');
  await freeze(q.id);
  await call('recompute', {});
  assert.equal(dates(b)[1], '2026-12-03');
});

test('reference links are order-independent and a true strong cycle is rejected', async () => {
  const p = await project('cycles');
  for (const type of ['weak', 'copy']) {
    const a = await schedule(p.category, 'A'), b = await schedule(p.category, 'B');
    const c = await schedule(p.category, 'C');
    await edge(a, b);
    await edge(b, a, type);
    await edge(c, b, type);
    await edge(b, c);
    assert.equal((await edge(c, a, 'strong', 400)).error, 'cycle_detected');
  }
});
