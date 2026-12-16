'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Database = require('better-sqlite3');
const { destination, migrate, install } = require('../tools/migrate/move.cjs');
const { version } = require('../package.json');

function setup(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '이전 폴더 '));
  const root = path.join(base, 'source');
  const target = path.join(base, 'desktop');
  const src = (...parts) => path.join(root, ...parts);
  const dst = (...parts) => path.join(target, ...parts);
  fs.mkdirSync(src('data', 'credentials'), { recursive: true });
  fs.writeFileSync(src('package.json'), JSON.stringify({ name: 'project-planner' }));
  fs.writeFileSync(src('data', 'credentials', 'device.pem'), 'test-key');
  fs.mkdirSync(src('uploads'));
  fs.writeFileSync(src('uploads', '원본.txt'), 'abc');
  const db = new Database(src('data', 'planner.db'));
  t.after(() => {
    if (db.open) db.close();
    fs.rmSync(base, { force: true, recursive: true, maxRetries: 3 });
  });
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE app_release(singleton INTEGER,version TEXT);
    INSERT INTO app_release VALUES(1,'0.2.9');
    CREATE TABLE schedules(title TEXT);
    INSERT INTO schedules VALUES('점검');
    CREATE TABLE reports(body TEXT);
    INSERT INTO reports VALUES('일일 보고');
    CREATE TABLE attachments(kind TEXT,path TEXT);
    INSERT INTO attachments VALUES('upload','원본.txt'),('local_path','/external/file');
    CREATE TABLE task_requests(id INTEGER,direction TEXT);
    INSERT INTO task_requests VALUES(1,'inbound');
    CREATE TABLE task_request_attachments(task_request_id INTEGER, kind TEXT,path TEXT);
    INSERT INTO task_request_attachments VALUES(1,'upload','remote.txt');
  `);
  const run = (hook = () => {}) => migrate(root, target, version, hook);
  return { base, db, src, dst, run };
}
test('migration uses the same user data directories as the desktop launcher', () => {
  assert.equal(destination('win32', { LOCALAPPDATA: 'local' }, 'home'), path.join('local', 'Aletheia'));
  assert.equal(
    destination('linux', { XDG_DATA_HOME: 'relative' }, 'home'),
    path.join('home', '.local/share/aletheia')
  );
  assert.equal(
    destination('linux', { XDG_DATA_HOME: os.tmpdir() }, 'home'),
    path.join(os.tmpdir(), 'aletheia')
  );
});
test('migration copies committed WAL rows, settings, device identity and attachments, and refuses a rerun', async (t) => {
  const { src, dst, run, db } = setup(t);
  const peers = new Database(src('data', 'team_peers.db'));
  peers.exec("CREATE TABLE peers(name TEXT);INSERT INTO peers VALUES('test')");
  peers.close();
  fs.writeFileSync(src('data', 'team_settings.json'), '{}');
  fs.writeFileSync(src('.desktop-port'), '3000');
  const files = [
    'data/planner.db',
    'data/planner.db-wal',
    'data/credentials/device.pem',
    'data/team_settings.json',
    'uploads/원본.txt',
  ];
  const before = files.map((f) => fs.readFileSync(src(f)));
  await run();
  for (const [i, file] of files.entries()) {
    assert.deepEqual(fs.readFileSync(src(file)), before[i]);
    if (i >= 2) assert.deepEqual(fs.readFileSync(dst(file)), before[i]);
  }
  assert.ok(!fs.existsSync(dst('.desktop-port')));
  const newDb = new Database(dst('data', 'planner.db'), { readonly: true });
  assert.equal(newDb.prepare('select body from reports').get().body, '일일 보고');
  newDb.close();
  assert.ok(fs.existsSync(dst('data', 'team_peers.db')));
  assert.ok(db.open);
  await assert.rejects(run(), /이미 있습니다/);
});
test('rejects a pending restore, missing upload, corrupt peer DB or newer DB without publishing partial data', async (t) => {
  const { src, dst, run, db } = setup(t);
  fs.mkdirSync(src('data', 'vault'));
  const pending = src('data', 'vault', 'pending');
  fs.writeFileSync(pending, 'restore');
  await assert.rejects(run(), /복원/);
  fs.unlinkSync(pending);
  fs.unlinkSync(src('uploads', '원본.txt'));
  await assert.rejects(run(), /첨부파일/);
  fs.writeFileSync(src('uploads', '원본.txt'), 'abc');
  fs.writeFileSync(src('data', 'team_peers.db'), 'invalid sqlite');
  await assert.rejects(run(), /database/);
  fs.unlinkSync(src('data', 'team_peers.db'));
  db.exec("UPDATE app_release SET version='99.9.9'");
  await assert.rejects(run(), /최신/);
  assert.ok(!fs.existsSync(dst()));
});
test('migration cleans staging after failed installation or source changes, and preserves a concurrent launch', async (t) => {
  const { base, src, dst, run } = setup(t);
  await assert.rejects(
    run(() => {
      throw Error('cancelled');
    }),
    /cancelled/
  );
  await assert.rejects(
    run(() => fs.writeFileSync(src('data', 'new'), 'later')),
    /변경/
  );
  assert.deepEqual(fs.readdirSync(base), ['source']);
  await assert.rejects(
    run(() => {
      fs.mkdirSync(dst());
      fs.writeFileSync(dst('important'), 'keep');
    }),
    /이미/
  );
  assert.equal(fs.readFileSync(dst('important'), 'utf8'), 'keep');
});
test('rejects a different offline installer before running it', async (t) => {
  const { src, dst, run } = setup(t);
  await assert.rejects(
    run((stage, temp) =>
      install({ name: src('package.json'), platform: 'win32', sha256: 'bad' }, stage, temp)
    ),
    /검증 실패/
  );
  assert.ok(!fs.existsSync(dst()));
});
test(
  'refuses linked data outside the source folder',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { src, dst, run } = setup(t);
    fs.symlinkSync(src('package.json'), src('uploads', 'link'));
    await assert.rejects(run(), /링크/);
    assert.ok(!fs.existsSync(dst()));
  }
);

test('blocks migration while either a loopback or LAN server is running', async () => {
  const { reserve } = require('../tools/migrate/move.cjs');
  for (const address of ['127.0.0.1', '0.0.0.0']) {
    const server = require('node:net').createServer();
    await new Promise((resolve) => server.listen(0, address, resolve));
    try {
      await assert.rejects(reserve(server.address().port), /Ctrl\+C/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
});
