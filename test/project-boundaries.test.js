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

test('trash restores report entries, comment ownership, archived bytes and original links together', async () => {
  const p = await project('report recovery');
  const sid = await schedule(p.category, 'linked');
  const r = await report({ schedule_ids: [sid], category_ids: [p.category] }, p.id);
  const notes = require('../src/projects/personalReports');
  const parts = [{ at: 100, slot: 8, text: r.body }];
  notes.store(r.id, r.body, parts);
  const comment = db
    .prepare("INSERT INTO report_comments(report_id,author,body) VALUES(?,'someone','detail')")
    .run(r.id).lastInsertRowid;
  db.prepare("INSERT INTO project_comment_auth VALUES(?,'source','origin')").run(comment);
  const attachment = db
    .prepare(
      "INSERT INTO attachments(report_id,kind,path,display_name) VALUES(?,'local_path','/tmp/example','doc')"
    )
    .run(r.id).lastInsertRowid;
  const bytes = Buffer.from([0, 1, 255]);
  db.prepare('INSERT INTO project_originals VALUES(?,?)').run(attachment, bytes);
  await call('reports/' + r.id, null, p.id, 'DELETE', 204);
  const id = db.prepare('SELECT max(id) FROM work_trash').pluck().get();
  await call('work/admin/recover', { id });
  assert.deepEqual(notes.partsOf(r, 0), parts);
  assert.equal(
    db.prepare('SELECT device FROM project_comment_auth WHERE comment=?').pluck().get(comment),
    'origin'
  );
  assert.deepEqual(
    db.prepare('SELECT content FROM project_originals WHERE attachment=?').pluck().get(attachment),
    bytes
  );
  assert.equal((await call('reports/' + r.id, null, p.id)).schedules[0].id, sid);
});

test('a trashed report cannot re-enter a frozen project even through All', async () => {
  const p = await project('frozen recovery');
  const sid = await schedule(p.category, 'before freeze');
  const r = await report({ schedule_ids: [sid] });
  await call('reports/' + r.id, null, null, 'DELETE', 204);
  const id = db.prepare('SELECT max(id) FROM work_trash').pluck().get();
  await freeze(p.id);
  await call('work/admin/recover', { id }, null, 'POST', 400);
  assert.ok(db.prepare('SELECT 1 FROM work_trash WHERE id=?').get(id));
  await call('reports/' + r.id, null, null, 'GET', 404);
});

test('scoped report responses consistently hide schedules and categories from other projects', async () => {
  const a = await project('scope x'),
    b = await project('scope y');
  const x = await schedule(a.category, 'x'),
    y = await schedule(b.category, 'y');
  const r = await report({ schedule_ids: [x, y], category_ids: [a.category, b.category] });
  for (const row of [
    await call('reports/' + r.id, null, a.id),
    await call('reports/' + r.id, { body: 'edit' }, a.id, 'PUT'),
  ]) {
    assert.deepEqual(
      row.schedules.map((s) => s.id),
      [x]
    );
    assert.deepEqual(
      row.categories.map((c) => c.id),
      [a.category]
    );
  }
  assert.deepEqual(await call('reports?schedule_id=' + y, null, a.id), []);
  assert.deepEqual(await call('reports?category_id=' + b.category, null, a.id), []);
  assert.equal((await call('reports/' + r.id)).schedules.length, 2);
});

test('report moves check the destination dates and stale text cannot erase a newer edit', async () => {
  const p = await project('reschedule');
  const first = await schedule(p.category, 'old');
  const next = await schedule(p.category, 'new', '2026-12-14');
  const r = await report({ schedule_ids: [first] }, p.id);
  const url = 'reports/' + r.id;
  await call(url, { schedule_ids: [next], report_date: '2026-12-14', body: 'latest' }, p.id, 'PUT');
  await call(url, { schedule_ids: [first], report_date: '2026-12-14' }, p.id, 'PUT', 400);
  await call(url, { body: 'older', base_body: 'original' }, p.id, 'PUT', 409);
  const row = await call(url);
  assert.equal(row.body, 'latest');
  assert.equal(row.report_date, '2026-12-14');
  assert.equal(row.schedules[0].id, next);
});

test('a change to a different report field cannot silently restore old dates, tags or project links', async () => {
  const p = await project('protect original'),
    outside = await project('unrelated report');
  const other = await schedule(outside.category, 'foreign');
  const extra = (await call('categories', { name: 'second' }, p.id)).id;
  const r = await report({ category_ids: [p.category] }, p.id);
  const url = 'reports/' + r.id;
  await call(url, { schedule_ids: [other] }, null, 'PUT', 409);
  await call(url, { category_ids: [extra], report_date: '2026-12-03' }, p.id, 'PUT');
  await call(url, { category_ids: [], base_category_ids: [p.category] }, p.id, 'PUT', 409);
  await call(url, { report_date: '2026-12-04', base_report_date: '2026-12-01' }, p.id, 'PUT', 409);
  const row = await call(url, { body: 'body only', base_body: r.body }, p.id, 'PUT');
  assert.equal(row.report_date, '2026-12-03');
  assert.deepEqual(
    row.categories.map((c) => c.id),
    [extra]
  );
  assert.deepEqual(row.schedules, []);
});

test('a stale delete cannot discard new report comments, attachments or outside project links',async()=>{
  const a=await project('delete stale'),b=await project('delete foreign');
  const x=await schedule(a.category,'seen'),y=await schedule(b.category,'other');
  const r=await report({schedule_ids:[x,y]});
  const url='reports/'+r.id;
  const opened=async()=>{
    const row=await call(url,null,a.id);
    assert.match(row.deleteVersion,/^[a-f0-9]{64}$/);
    return {deleteVersion:row.deleteVersion,attachment_ids:row.attachments.map(a=>a.id)};
  };
  const before=await opened();
  db.prepare("INSERT INTO report_comments(report_id,author,body) VALUES(?,'owner','new')").run(r.id);
  await call(url,before,a.id,'DELETE',409);
  const commented=await opened();
  const file=new FormData();
  file.append('file',new Blob(['important']),'saved.txt');
  await call(url+'/attachments/upload',file,a.id);
  await call(url,commented,a.id,'DELETE',409);
  const uploaded=await opened();
  db.prepare('DELETE FROM report_schedules WHERE report_id=? AND schedule_id=?').run(r.id,y);
  await call(url,uploaded,a.id,'DELETE',409);
  assert.equal((await call(url)).attachments.length,1);
  await call(url,await opened(),a.id,'DELETE',204);
});

test('an older dependency editor or undo cannot overwrite a new delay or remove its link', async () => {
  const p = await project('dependency revision');
  const a = await schedule(p.category, 'design'), b = await schedule(p.category, 'build');
  const base = await edge(a, b);
  const path = 'dependencies/' + base.id;
  const changed = await call(path, { lag_days: 4, base }, p.id, 'PUT');
  await call(path, { link_type: 'weak', base }, p.id, 'PUT', 409);
  await call(path, { base }, p.id, 'DELETE', 409);
  assert.deepEqual(await call(path, null, p.id), changed);
  await call(path, { base: changed }, p.id, 'DELETE', 204);
});

test('stale undo cannot revert status or any part of a moved group', async () => {
  const p = await project('group revision');
  const a = await schedule(p.category, 'first'), b = await schedule(p.category, 'second');
  const original = { planned_start: '2026-12-01', planned_end: '2026-12-01' };
  const moves = [a, b].map(id => ({ id, planned_start: '2026-12-03', planned_end: '2026-12-03', base: original }));
  const result = await call('schedules/preview', { moves }, p.id);
  await call('schedules/' + b, { status: 'done', planned_end: '2026-12-02' }, p.id, 'PUT');
  await call('schedules/' + b, { status: 'pending', base: { status: 'blocked' } }, p.id, 'PUT', 409);
  await call('schedules/preview', { moves }, p.id, 'POST', 409);
  await call('schedules/apply', { moves, version: result.version }, p.id, 'POST', 409);
  assert.equal((await call('schedules/' + b, null, p.id)).status, 'done');
  assert.equal(dates(a)[0], '2026-12-01');
});

test('schedule and category confirmation expires on new links even if schedule dates did not change', async () => {
  const p = await project('delete revision');
  const a = await schedule(p.category, 'first'), b = await schedule(p.category, 'second');
  const path = 'schedules/' + a;
  const category = 'categories/' + p.category;
  const before = await call(path + '/impact', null, p.id);
  const initial = await call(category + '/impact', null, p.id);
  await edge(a, b, 'weak');
  await call(path, { token: before.token }, p.id, 'DELETE', 409);
  await call(category, { token: initial.token }, p.id, 'DELETE', 409);
  const withEdge = await call(path + '/impact', null, p.id);
  assert.equal(withEdge.links, 1);
  const r = await report({ schedule_ids: [a], category_ids: [p.category] }, p.id);
  await call(path, { token: withEdge.token }, p.id, 'DELETE', 409);
  const current = await call(path + '/impact', null, p.id);
  assert.equal(current.reports, 1);
  await call(path, { token: current.token }, p.id, 'DELETE', 204);
  assert.equal((await call('reports/' + r.id, null, p.id)).body, 'original');
});

test('undoing completion restores only an unclaimed project priority', async () => {
  const p = await project('priority undo'), other = await project('other priority');
  const a = await schedule(p.category, 'first'), b = await schedule(p.category, 'second');
  const c = await schedule(other.category, 'other');
  const update = (id, data, code = 200) => call('schedules/' + id, data, null, 'PUT', code);
  const before = { status: 'blocked', priority: 1 };
  const after = { status: 'done', priority: null };
  await update(a, before);
  await update(c, before);
  await update(a, { ...after, base: before });
  await update(a, { ...before, base: after });
  assert.equal((await call('schedules/' + a)).priority, 1);
  assert.equal((await call('schedules/' + c)).priority, 1);
  await update(a, { ...after, base: before });
  await update(b, before);
  await update(a, { ...before, base: after }, 409);
  assert.equal((await call('schedules/' + a)).status, 'done');
  assert.equal((await call('schedules/' + b)).priority, 1);
});

test('report uploads verify SHA-256 and deduplicate retries only within one report and filename', async () => {
  const p = await project('attachment retry');
  const create = () => report({ category_ids: [p.category] }, p.id);
  const first = await create(), second = await create();
  const digest = data => require('node:crypto').createHash('sha256').update(data).digest('hex');
  async function send(id, name, data, expected = digest(data)) {
    const form = new FormData();
    form.append('file', new Blob([data]), name);
    const res = await fetch('http://127.0.0.1:' + server.address().port +
      '/api/reports/' + id + '/attachments/upload', {
        method: 'POST', body: form,
        headers: { 'X-Aletheia-Project': String(p.id), 'X-Aletheia-SHA256': expected },
      });
    return { status: res.status, row: await res.json() };
  }
  assert.equal((await send(first.id, '검토.txt', 'abc', digest('xyz'))).status, 422);
  const upload = () => send(first.id, '검토.txt', 'abc');
  const batch = await Promise.all([upload(), upload(), upload()]);
  assert.deepEqual(batch.map(x => x.status).sort(), [200, 200, 201]);
  assert.equal(new Set(batch.map(x => x.row.id)).size, 1);
  const { row } = batch[0];
  assert.equal(row.sha256, digest('abc'));
  assert.equal(db.prepare('SELECT digest FROM personal_file_hashes WHERE name=?').pluck().get(row.path), row.sha256);
  assert.equal((await send(first.id, '검토.txt', 'xyz')).status, 201);
  assert.equal((await send(first.id, '사본.txt', 'abc')).status, 201);
  assert.equal((await send(second.id, '검토.txt', 'abc')).status, 201);
  assert.equal((await call('reports/' + first.id)).attachments.length, 3);
  assert.equal((await call('reports/' + second.id)).attachments.length, 1);
  assert.equal(fs.readFileSync(home + '/' + row.path, 'utf8'), 'abc');
});

test('one schedule with an outside tag never exposes the report or files to either team', async () => {
  const a = await project('tag team A'), b = await project('tag team B');
  const task = await schedule(a.category, 'A only');
  const r = await report({ schedule_ids: [task], category_ids: [a.category, b.category] });
  const file = new FormData();
  file.append('file', new Blob(['A+B']), 'outside.txt');
  await call('reports/' + r.id + '/attachments/upload', file);
  const { projectView } = require('../src/projects/collaboration');
  for (const p of [a,b]) for (const paired of [true,false]) {
    assert.equal(visibleReport(p.id, r.id, paired), false);
    assert.deepEqual(projectView(p.id, model.project(p.id).uid, 'device', paired).reports, []);
  }
  assert.equal((await call('reports/' + r.id, null, a.id)).mixedProjects, true);
  await call('reports/' + r.id, null, a.id, 'DELETE', 409);
  const attachment = (await call('reports/' + r.id, null, a.id)).attachments[0];
  await call('attachments/' + attachment.id, null, a.id, 'DELETE', 409);
  await call('attachments/' + attachment.id, null, b.id, 'DELETE', 404);
  await call('reports/' + r.id, { category_ids: [a.category] }, null, 'PUT', 409);
  assert.throws(() => require('../src/projects/capture').collect(
    { id: a.id, name: 'A', sources: [] }, [], new Map()), /여러 프로젝트/);
  await remove(b.category);
  assert.equal(visibleReport(a.id, r.id, true), false);
  const kept = await call('reports/' + r.id);
  assert.equal(kept.attachments.length, 1);
  assert.equal(kept.exclude_from_team, 1);
  await call('reports/' + r.id, { exclude_from_team: 0 }, a.id, 'PUT');
  assert.equal(visibleReport(a.id, r.id, true), true);
});

test('explicit assignments and project comments stay isolated in detail, acknowledgement and export', async () => {
  const a = await project('comment scope A'), b = await project('comment scope B');
  const r = await report({}, a.id);
  const uid = model.project(b.id).uid;
  const c = db.prepare("INSERT INTO report_comments(report_id,author,body) VALUES(?,'same','B only')")
    .run(r.id).lastInsertRowid;
  db.prepare('INSERT INTO project_comment_auth VALUES(?,?,?)').run(c, uid, 'known');
  const url = 'reports/' + r.id;
  assert.equal((await call(url)).comments.length, 1);
  assert.deepEqual((await call(url, null, a.id)).comments, []);
  await call(url + '/comments/' + c + '/ack', {}, a.id, 'POST', 404);
  const data = require('../src/projects/capture').collect({ id: a.id, name: 'A', sources: [] }, [], new Map());
  assert.deepEqual(data.comments, []);
  db.prepare('INSERT INTO local_reports VALUES(?,?)').run(r.id, b.id);
  assert.equal(visibleReport(a.id, r.id, true), false);
  assert.equal(visibleReport(b.id, r.id, true), false);
});

test('scoped group reads and mutations cannot touch reports outside the project', async () => {
  const a = await project('groups A'), b = await project('groups B');
  const ra = await report({}, a.id), rb = await report({ body: 'outside report' }, b.id);
  const group = (name, ids, scope, code = 201) => call('sprint-groups', {
    name, members: ids.map(report_id => ({ report_id, snapshot_body: 'outside snapshot' })),
  }, scope, 'POST', code);
  const mixed = await group('outside name', [ra.id, rb.id]);
  const other = await group('outside group', [rb.id]);
  const local = await group('local group', [ra.id], a.id);
  for (const url of ['sprint-groups', 'sprint-groups/own']) {
    const result = await call(url, null, a.id);
    assert.doesNotMatch(JSON.stringify(result), /outside/);
    assert.equal(result.find(g => g.id === mixed.id).partial, true);
    assert.equal(result.find(g => g.id === local.id).members[0].snapshot_body, ra.body);
  }
  await group('wrong scope', [rb.id], a.id, 404);
  for (const g of [mixed, other]) {
    await call('sprint-groups/' + g.id + '/remove-members', { members: [{ report_id: rb.id }] }, a.id, 'POST', 404);
    await call('sprint-groups/' + g.id, null, a.id, 'DELETE', 404);
  }
  await call('sprint-groups/' + local.id, null, a.id, 'DELETE', 204);
  assert.equal((await call('sprint-groups/own')).find(g => g.id === mixed.id).members.length, 2);
});

test('collaboration links respect scope on reads, edits, shares and deletion', async () => {
  const a = await project('links A'), b = await project('links B');
  const link = { title: 'A link', url: 'https://example.org/a', category_id: a.category };
  const row = await call('collab-links', link, a.id);
  const path = 'collab-links/' + row.id;
  await call(path, null, b.id, 'GET', 404);
  await call(path, { hidden: true }, b.id, 'PUT', 404);
  await call(path, null, b.id, 'DELETE', 404);
  await call('collab-links', link, b.id, 'POST', 400);
  await call(path, { project_ids: [b.id], shared_project_ids: [b.id] }, a.id, 'PUT', 400);
  await call(path, { project_ids: [a.id, b.id], shared_project_ids: [a.id, b.id] }, null, 'PUT');
  const second = await call(path, null, b.id);
  assert.equal(second.category_name, null);
  assert.deepEqual(second.shared_project_ids, [b.id]);
  await call(path, { title: 'overwritten' }, b.id, 'PUT', 409);
  await call(path, { shared_project_ids: [] }, b.id, 'PUT');
  assert.deepEqual((await call(path)).shared_project_ids, [a.id]);
  await call(path, null, b.id, 'DELETE', 409);
  assert.equal((await call(path, null, a.id)).title, 'A link');
});

test('a confirmed choice in All retains one project, content and files without automatic republication', async () => {
  const a = await project('resolve A'), b = await project('resolve B');
  const x = await schedule(a.category, 'first'), y = await schedule(b.category, 'second');
  const r = await report({ schedule_ids: [x,y], category_ids: [a.category,b.category] });
  const url = 'reports/' + r.id, resolve = url + '/resolve-project';
  const file = new FormData();
  file.append('file', new Blob(['preserve']), 'keep.txt');
  await call(url + '/attachments/upload', file);
  const choice = { project: b.id, version: r.deleteVersion };
  await call(resolve, choice, a.id, 'POST', 403);
  await call(resolve, { ...choice, project: 999999 }, null, 'POST', 409);
  const edited = await call(url, { body: 'retained' }, a.id, 'PUT');
  assert.equal(edited.projectChoices, undefined);
  await call(resolve, choice, null, 'POST', 409);
  const current = await call(url);
  assert.deepEqual(current.projectChoices.map(p => p.id), [a.id,b.id]);
  const result = await call(resolve, { ...choice, version: current.deleteVersion });
  assert.equal(result.mixedProjects, false);
  assert.equal(result.body, 'retained');
  assert.equal(result.attachments[0].display_name, 'keep.txt');
  assert.deepEqual(result.schedules.map(s => s.id), [y]);
  assert.deepEqual(result.categories.map(c => c.id), [b.category]);
  assert.equal(visibleReport(b.id, r.id, true), false);
  await call(url, null, a.id, 'GET', 404);
  assert.ok((await call('schedules', null, a.id)).some(s => s.id === x));
  await call(url, { exclude_from_team: 0 }, b.id, 'PUT');
  assert.equal(visibleReport(b.id, r.id, true), true);
  assert.equal(visibleReport(a.id, r.id, true), false);
});

test('withdrawal immediately clears only the affected source on the same device', async t => {
  const a = await project('withdraw A'), b = await project('withdraw B');
  const data = source => ({ source, alias: 'same', rows: [{ id: 1, title: source }] });
  const x = model.connect(a.id, 'same-device', data('first'));
  const y = model.connect(b.id, 'same-device', data('second'));
  t.mock.method(require('../src/projects/devices'), 'collaboration', async () => { throw Error('withdrawn'); });
  const member = 'work/projects/members/';
  await call(member + b.id + '/' + x, null, null, 'GET', 403);
  assert.deepEqual(JSON.parse(model.source(x).cache), data('first').rows);
  await call(member + a.id + '/' + x, null, null, 'GET', 410);
  assert.equal(model.source(x).cache, '[]');
  assert.deepEqual(JSON.parse(model.source(y).cache), data('second').rows);
});

test('All cannot republish a report under a different team by swapping a tag or schedule', async () => {
  const a = await project('move A'), b = await project('move B');
  const x = await schedule(a.category, 'one'), y = await schedule(b.category, 'two');
  for (const [before, after] of [
    [{ category_ids: [a.category] }, { category_ids: [b.category] }],
    [{ schedule_ids: [x] }, { schedule_ids: [y] }],
  ]) {
    const r = await report(before);
    const path = 'reports/' + r.id;
    await call(path, after, null, 'PUT', 409);
    assert.equal(visibleReport(a.id, r.id, true), true);
    assert.equal(visibleReport(b.id, r.id, true), false);
    const moved = await call(path, { ...after, exclude_from_team: 1 }, null, 'PUT');
    assert.equal(moved.exclude_from_team, 1);
    assert.equal(visibleReport(b.id, r.id, true), false);
  }
});

test('attachment progress stays in its project and unverified files stay out of team downloads', async () => {
  const a = await project('receiving'), b = await project('unrelated');
  const r = await report({ body: 'ready before the file' }, a.id);
  const name = 'incoming.txt';
  const id = db.prepare("INSERT INTO attachments(report_id,kind,path,display_name,size_bytes) VALUES(?,'upload',?,?,4)")
    .run(r.id, name, name).lastInsertRowid;
  db.prepare('INSERT INTO personal_file_hashes VALUES(?,?)').run(name, require('node:crypto').createHash('sha256').update('test').digest('hex'));
  const transfers = require('../src/projects/personalTransfers');
  transfers.enqueue(name, 4);
  const view = () => require('../src/projects/collaboration').projectView(a.id, model.project(a.id).uid, 'peer', true);
  assert.equal(view().reports[0].body, 'ready before the file');
  assert.deepEqual(view().reports[0].attachments, []);
  assert.deepEqual(await call('reports/file-sync', null, b.id), []);
  assert.deepEqual(await call('reports/file-sync', null, a.id), [{ id, waiting: true }]);
  fs.writeFileSync(home + '/' + name, 'test');
  transfers.clear(name);
  assert.deepEqual(await call('reports/file-sync', null, a.id), []);
  assert.deepEqual(view().reports[0].attachments, [{ id, display_name: name }]);
});
