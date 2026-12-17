'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aletheia-ops-'));
process.env.ALETHEIA_TEST_MEMORY = '1';
process.env.ALETHEIA_TEST_UPLOADS = root;
process.env.TEAM_SETTINGS_JSON = path.join(root, 'team_settings.json');
fs.writeFileSync(process.env.TEAM_SETTINGS_JSON, '{}');
const db = require('../src/db');
assert.ok(db.memory);
after(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});
test('full backup verified, staged, restored and corrupt copy refused', () => {
  const Database = require('better-sqlite3');
  const file = path.join(root, 'data', 'planner.db');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const d = new Database(file);
  d.pragma('journal_mode=WAL');
  d.exec(
    "CREATE TABLE sync_revision(epoch TEXT); INSERT INTO sync_revision VALUES('old');CREATE TABLE notes(t TEXT);INSERT INTO notes VALUES('a')"
  );
  const v = require('../src/work/vault')(root);
  fs.mkdirSync(path.join(root, 'uploads'));
  fs.writeFileSync(path.join(root, 'uploads', 'note'), 'saved');
  const { id } = v.create(d);
  d.exec("INSERT INTO notes VALUES('b')");
  d.close();
  v.stage(id);
  const old = v.apply();
  assert.ok(fs.existsSync(path.join(old, 'data', 'planner.db')));
  const result = new Database(file);
  assert.equal(result.prepare('SELECT count(*) n FROM notes').get().n, 1);
  result.close();
  fs.writeFileSync(path.join(root, 'data', 'vault', id, 'uploads', 'note'), 'edited');
  assert.throws(() => v.stage(id));
});
test('category restoration preserves original baseline and links', () => {
  const trash = require('../src/work/trash');
  db.exec(`INSERT INTO categories(id,name) VALUES(1,'sample');INSERT INTO schedules(id,title,category_id,planned_start,planned_end)
 VALUES(1,'test',1,'2026-01-01','2026-01-02');
 INSERT INTO work_links VALUES('server','key',1); INSERT INTO reports(id,report_date) VALUES(1,'2026-01-01');INSERT INTO report_schedules VALUES(1,1)`);
  trash.capture('categories', 1);
  db.exec('DELETE FROM categories');
  trash.restore(1);
  assert.equal(
    db.prepare('SELECT external FROM work_links WHERE schedule_id=1').get().external,
    'key'
  );
  assert.equal(
    db.prepare('SELECT baseline_end FROM schedule_tracking').get().baseline_end,
    '2026-01-02'
  );
  assert.equal(db.prepare('SELECT count(*) n FROM report_schedules').get().n, 1);
});
test('remote authentication, login revocation and permission checks', async (t) => {
  const access = require('../src/work/access');
  await access.upsert('member', 'a-test-password', 'read');
  const express = require('express'),
    app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.clientIp = 'remote';
    next();
  });
  access.mount(app);
  app.get('/api/info', (req, res) => res.json({ write: req.canWrite }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await require('events').once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await fetch(base + '/api/info')).status, 401);
  const login = await fetch(base + '/session/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'member', password: 'a-test-password' }),
  });
  const headers = { Cookie: login.headers.get('set-cookie').split(';')[0] };
  assert.equal((await (await fetch(base + '/api/info', { headers })).json()).write, false);
  access.invalidate('member');
  assert.equal((await fetch(base + '/api/info', { headers })).status, 401);
});
test('offline cache survives restart and detects revision rollback', async (t) => {
  const sync = require('../src/team/sync'),
    cache = require('../src/team/cache');
  const peer = { host: 'example.invalid', port: 3000, name: 'sample' };
  let version = 'epoch:3';
  t.mock.method(global, 'fetch', async () =>
    Response.json({
      owner: peer.name,
      version,
      data: { reports: [], sprint_groups: [], sprint_group_members: [] },
    })
  );
  await sync.syncPeer(peer);
  cache.removePeer(peer.name);
  version = 'epoch:1';
  await sync.syncPeer(peer);
  assert.equal(cache.getPeerState(peer.name).status, 'conflict');
  assert.equal(cache.getPeerState(peer.name).version, 'epoch:3');
  await sync.syncPeer(peer, true);
  assert.equal(cache.getPeerState(peer.name).version, 'epoch:1');
});

test('restoring a snapshot clears active personal connections but keeps author history and unrelated peer data', (t) => {
  const Database = require('better-sqlite3');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aletheia-restore-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'data'));
  const file = (name) => path.join(dir, 'data', name);
  const planner = new Database(file('planner.db'));
  planner.exec(`CREATE TABLE personal_devices(id TEXT PRIMARY KEY);
  CREATE TABLE personal_pairings(device TEXT REFERENCES personal_devices(id) ON DELETE CASCADE);
  CREATE TABLE personal_machines(device TEXT REFERENCES personal_devices(id) ON DELETE CASCADE);
  CREATE TABLE personal_versions(entity TEXT);
  INSERT INTO personal_devices VALUES('revoked');
  INSERT INTO personal_pairings VALUES('revoked');
  INSERT INTO personal_machines VALUES('revoked');
  INSERT INTO personal_versions VALUES('history');`);
  const v = require('../src/work/vault')(dir);
  const old = v.create(planner);
  const peers = new Database(file('team_peers.db'));
  peers.exec("CREATE TABLE peers(name TEXT);INSERT INTO peers VALUES('team')");
  peers.close();
  const linked = v.create(planner, undefined, { purpose: 'conflict' });
  planner.close();
  v.stage(old.id);
  v.apply();
  const restored = new Database(file('planner.db'), { readonly: true });
  try {
    for (const table of ['personal_devices', 'personal_pairings', 'personal_machines'])
      assert.equal(
        restored
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get(),
        0
      );
    assert.equal(restored.prepare('SELECT entity FROM personal_versions').pluck().get(), 'history');
  } finally {
    restored.close();
  }
  assert.ok(fs.existsSync(file('team_peers.db')));
  assert.equal(v.list().items.find((b) => b.id === linked.id).purpose, 'conflict');
  assert.ok(fs.existsSync(path.join(file('vault'), linked.id, 'data', 'team_peers.db')));
  v.stage(linked.id);
  v.apply();
  const copy = new Database(file('team_peers.db'), { readonly: true });
  try {
    assert.equal(copy.prepare('SELECT name FROM peers').pluck().get(), 'team');
  } finally {
    copy.close();
  }
});
