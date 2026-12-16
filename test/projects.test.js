const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-project-'));
Object.assign(process.env, {
  ALETHEIA_TEST_MEMORY: '1',
  ALETHEIA_HOME: home,
  TEAM_SETTINGS_JSON: path.join(home, 'settings.json'),
});
delete process.env.ALETHEIA_LEGACY_TEAM;
fs.writeFileSync(process.env.TEAM_SETTINGS_JSON, '{}');
const db = require('../src/db');
const model = require('../src/projects/model'),
  net = require('../src/projects/transport');
after(() => {
  db.close();
  fs.rmSync(home, { force: true, recursive: true });
});
const remote = {
  source: net.hex(16),
  alias: '설계',
  rows: [
    {
      id: 1,
      title: '외부 설계',
      status: 'in_progress',
      planned_start: '2026-12-01',
      planned_end: '2026-12-04',
      actual_start: '2026-12-01',
      actual_end: '2026-12-04',
    },
  ],
};
function create(title) {
  return model.save({ title, alias: '검증', ids: [1] }).id;
}
db.exec(`INSERT INTO categories(name) VALUES('local');
 INSERT INTO schedules(category_id,title,description,planned_start,planned_end,actual_start,actual_end)
 VALUES(1,'공개 검증','private body','2026-12-02','2026-12-03','2026-12-02','2026-12-03'),
 (1,'비공개','private body','2026-12-10','2026-12-10','2026-12-10','2026-12-10');
 UPDATE schedule_tracking SET performed_start='2026-12-02' WHERE schedule_id=1;`);
const local = () => db.prepare('SELECT planned_start FROM schedules WHERE id=1').get().planned_start;

test('one-use device invitation, approval, private projection and independent revocation', async (t) => {
  const devices = require('../src/projects/devices');
  t.mock.method(net, 'addresses', () => ['127.0.0.1']);
  const a = devices.keys(),
    b = net.identity(path.join(home, 'b.pem')),
    c = net.identity(path.join(home, 'c.pem'));
  assert.equal(net.identity(path.join(home, 'b.pem')).pub, b.pub);
  const id = create('기구');
  const uid = model.project(id).uid;
  const invite = () => devices.issue({ name: 'a', ip: '127.0.0.1' }).code;
  const old = net.parse(invite());
  const code = invite(),
    d = net.parse(code);
  assert.throws(() => net.parse('AL1:127.0.0.1:' + d.id + ':' + d.token));
  assert.throws(() => net.parse(code.replace('127.0.0.1', 'example.com')));
  assert.throws(() => a.derive(d.id, a.pub));
  const feed = net.serve(a, devices.allowed, devices.handle);
  feed.listen(0, '127.0.0.1');
  await once(feed, 'listening');
  t.after(() => {
    feed.closeAllConnections();
    feed.close();
  });
  const port = feed.address().port;
  const send = (key, op, device = d) => net.request(key, device, op, port);
  const join = { op: 'join', token: d.token, name: 'b' };
  const read = { op: 'read', uid };
  await assert.rejects(send(b, { ...join, token: old.token }, old));
  await assert.rejects(send(c, { ...join, token: net.hex(32) }));
  assert.deepEqual(await send(b, join), { name: 'a' });
  await assert.rejects(send(c, join));
  await assert.rejects(send(b, join));
  assert.deepEqual(await send(b, { op: 'approved' }), { pending: true });
  assert.deepEqual(await send(b, read), { pending: true });
  const share = () => model.share({ id, device: d.id, rev: model.project(id).rev });
  assert.throws(share);
  devices.approve(d.id);
  assert.deepEqual(await send(b, read), { project: null });
  share();
  const original = net.request;
  t.mock.method(net, 'request', async (_keys, device, body) => {
    assert.equal(body.op, 'probe');
    return { confirmed: device.ip === '192.168.0.10' };
  });
  devices.handle(d.id, b.pub, '192.168.0.11', { op: 'approved' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(devices.rows()[0].ip, '127.0.0.1');
  devices.handle(d.id, b.pub, '192.168.0.10', { op: 'approved' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(devices.rows()[0].ip, '192.168.0.10');
  net.request.mock.restore();
  assert.equal(net.request, original);
  assert.throws(() => model.save({ id, rev: 0, alias: '나', title: '기구', ids: [] }), /바뀌었습니다/);
  const other = net.parse(invite());
  await send(c, { ...join, token: other.token }, other);
  devices.approve(other.id);
  assert.deepEqual(await send(c, read, other), { project: null });
  await assert.rejects(send(c, read));
  assert.deepEqual((await send(b, { op: 'list' })).offers, [{ source: uid, title: '기구' }]);
  model.connect(id, 'sample', remote);
  const view = (await send(b, read)).project;
  assert.deepEqual(
    view.rows.map((r) => r.title),
    ['공개 검증']
  );
  assert.doesNotMatch(JSON.stringify(view), /private|외부 설계|비공개|baseline|performed_start/);
  assert.throws(() => model.connect(id, d.id, view), /내 프로젝트/);
  const base = 'http://127.0.0.1:' + port;
  assert.equal((await fetch(base + '/api/schedules')).status, 404);
  assert.equal((await fetch(base + '/project/' + d.id + '/' + net.hex(16))).status, 404);
  const update = { id, rev: model.project(id).rev, title: '기구', alias: '본인' };
  assert.throws(() => model.save({ ...update, ids: [], privateIds: [1] }), /새로고침/);
  model.save(update);
  assert.deepEqual((await send(b, read)).project.rows, view.rows);
  await send(b, { op: 'forget' });
  await assert.rejects(send(b, read));
  assert.equal(model.offers(d.id).length, 0);
  await send(c, { op: 'forget' }, other);
  assert.equal(devices.needed(), false);
});
test('unclaimed invitations and pending requests expire', (t) => {
  const devices = require('../src/projects/devices');
  t.mock.method(net, 'addresses', () => ['127.0.0.1']);
  const code = net.parse(devices.issue({ name: 'a', ip: '127.0.0.1' }).code);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 600001);
  assert.equal(devices.needed(), false);
  assert.equal(devices.allowed(code.id, code.public_key), false);
  const second = net.parse(devices.issue({ name: 'a', ip: '127.0.0.1' }).code);
  const b = net.identity(path.join(home, 'b.pem'));
  devices.handle(second.id, b.pub, '127.0.0.1', { op: 'join', name: 'b', token: second.token });
  db.prepare('UPDATE devices SET expires=? WHERE id=?').run(now, second.id);
  assert.throws(() => devices.approve(second.id));
  assert.equal(devices.needed(), false);
});
test('a foreign schedule can only propose changes; keep, preview, offline and stale decisions cannot move local work', () => {
  db.exec('DELETE FROM projects');
  const id = create('제어'),
    peer = model.connect(id, 'second', remote);
  const p = model.source(peer);
  model.link({ peer, remote: 1, local: 1, relation: 'FS', lag: 1 });
  const get = () => model.list().find((r) => r.id === id).members[0].links[0];
  const original = get();
  assert.equal(original.move.planned_start, '2026-12-06');
  assert.equal(original.move.planned_end, '2026-12-07');
  assert.equal(local(), '2026-12-02');
  model.decide({ ...original, action: 'keep' });
  assert.equal(get().state, 'kept');
  assert.throws(() => model.decide({ ...original, action: 'apply' }));
  model.decide({ ...original, action: 'reopen' });
  const preview = model.decide({ ...original, action: 'preview' });
  assert.equal(local(), '2026-12-02');
  assert.equal(preview.changes.length, 1);
  model.update(p, null, 'offline');
  assert.equal(get().state, 'unavailable');
  assert.throws(() => model.decide({ ...original, action: 'apply', version: preview.version }));
  const later = structuredClone(remote);
  later.rows[0].actual_end = '2026-12-08';
  model.update(p, later);
  assert.throws(() => model.decide({ ...original, action: 'apply', version: preview.version }));
  const current = get();
  assert.equal(current.state, 'review');
  assert.equal(local(), '2026-12-02');
  const next = model.decide({ ...current, action: 'preview' });
  model.decide({ ...current, action: 'apply', version: next.version });
  assert.equal(local(), '2026-12-10');
  assert.equal(get().state, 'clear');
  model.update(p, null, 'withdrawn');
  assert.deepEqual(JSON.parse(model.source(peer).cache), []);
  assert.equal(get().state, 'unavailable');
  db.prepare('DELETE FROM projects WHERE id=?').run(id);
  assert.ok(!model.edge(current.id));
  assert.equal(local(), '2026-12-10');
});
test('remote web accounts cannot edit local schedules or see private project settings', async (t) => {
  const app = require('../src/server');
  t.mock.method(require('../src/team/peerWatcher'), 'getLocalIPs', () => new Set());
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
    delete process.env.ALETHEIA_LEGACY_TEAM;
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await fetch(base + '/api/schedules')).status, 403);
  process.env.ALETHEIA_LEGACY_TEAM = '1';
  const access = require('../src/work/access');
  const account = { name: 'reader', password: net.hex(16) };
  await access.upsert(account.name, account.password, 'comment');
  db.prepare("UPDATE work_users SET role='edit' WHERE name=?").run('reader');
  const login = await fetch(base + '/session/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(account),
  });
  const headers = {
    Cookie: login.headers.get('set-cookie').split(';')[0],
    'Content-Type': 'application/json',
  };
  assert.equal((await fetch(base + '/api/schedules', { headers })).status, 200);
  assert.equal((await (await fetch(base + '/api/auth/me', { headers })).json()).canWrite, false);
  assert.equal((await fetch(base + '/api/work/projects', { headers })).status, 403);
  assert.equal((await fetch(base + '/api/work/projects/1/record/', { headers })).status, 403);
  assert.equal((await fetch(base + '/api/archive/export', { headers })).status, 403);
  for (const url of ['admin/freeze', 'work/projects/check-record', 'work/projects/archive']) {
    assert.equal(
      (await fetch(base + '/api/' + url, { headers, method: 'POST', body: '{"id":1}' })).status,
      403
    );
  }
  assert.equal(
    (await fetch(base + '/api/schedules/1', { headers, method: 'PUT', body: '{"status":"done"}' }))
      .status,
    403
  );
});
