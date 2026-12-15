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

test('read-only LAN projection excludes personal content, other sources and withdrawn rows', async (t) => {
  const id = create('기구'),
    key = model.grant(id, 'partner');
  const secret = model.publish(key).secret;
  const code = 'AL1:127.0.0.1:' + key + ':' + secret;
  const feed = net.serve(model.publish);
  feed.listen(0, '127.0.0.1');
  await once(feed, 'listening');
  const port = feed.address().port;
  t.after(() => {
    feed.closeAllConnections();
    feed.close();
  });
  model.connect(id, 'sample', remote);
  const view = await net.read(code, port);
  assert.deepEqual(
    view.rows.map((r) => r.title),
    ['공개 검증']
  );
  assert.equal(view.rows[0].description, undefined);
  assert.equal(view.rows[0].performed_start, undefined);
  assert.doesNotMatch(JSON.stringify(view), /private|외부 설계|비공개|baseline/);
  const url = 'http://127.0.0.1:' + port + '/project/' + key + '/' + net.hex(16);
  assert.equal((await fetch(url, { method: 'POST' })).status, 404);
  assert.equal((await fetch('http://127.0.0.1:' + port + '/api/schedules')).status, 404);
  assert.doesNotMatch(await (await fetch(url)).text(), /공개 검증/);
  await assert.rejects(net.read(code.replace(secret, net.hex(32)), port));
  assert.throws(() => net.parse(code.replace('127.0.0.1', 'example.com')));
  assert.throws(() => model.connect(id, code, view), /내 프로젝트/);
  assert.throws(
    () => model.save({ id, rev: -1, alias: '본인', title: '기구', ids: [] }),
    /바뀌었습니다/
  );
  model.save({ id, rev: model.project(id).rev, alias: '본인', title: '기구', ids: [] });
  assert.deepEqual((await net.read(code, port)).rows, []);
  db.prepare('DELETE FROM project_grants WHERE id=?').run(key);
  await assert.rejects(net.read(code, port), /withdrawn/);
});

test('a foreign schedule can only propose changes; keep, preview, offline and stale decisions cannot move local work', () => {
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
  assert.equal(
    (await fetch(base + '/api/schedules/1', { headers, method: 'PUT', body: '{"status":"done"}' }))
      .status,
    403
  );
});
