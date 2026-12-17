// Run separately from the fast suite. Uses temporary uploads and a private in-memory DB.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');
const limit = 100 * 1024 * 1024;
async function digest(stream) {
  const hash = crypto.createHash('sha256');
  for await (const bytes of stream) hash.update(bytes);
  return hash.digest('hex');
}

test('100 MiB report upload, member download, approved handoff and original replacement', async t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aletheia-large-'));
  Object.assign(process.env, {
    ALETHEIA_TEST_MEMORY: '1', ALETHEIA_TEST_UPLOADS: root, ALETHEIA_HOME: root,
    TEAM_SETTINGS_JSON: path.join(root, 'settings.json'),
  });
  fs.writeFileSync(process.env.TEAM_SETTINGS_JSON, '{}');
  const db = require('../../src/db');
  const model = require('../../src/projects/model');
  const devices = require('../../src/projects/devices');
  const handoff = require('../../src/projects/handoff');
  const collaboration = require('../../src/projects/collaboration');
  const server = require('../../src/server').listen(0, '127.0.0.1');
  t.after(() => {
    server.closeAllConnections();
    server.close();
    db.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const id = model.save({ title: 'Big', alias: 'Owner' }).id;
  const uid = model.project(id).uid;
  db.exec(`INSERT INTO reports(report_date,body) VALUES('2026-12-18','report');
    INSERT INTO local_reports VALUES(1,${id})`);
  const input = path.join(root, 'input.bin');
  const fd = fs.openSync(input, 'wx');
  fs.writeSync(fd, Buffer.from('first'));
  fs.writeSync(fd, Buffer.from('last'), 0, 4, limit - 4);
  fs.closeSync(fd);
  const expected = await digest(fs.createReadStream(input));
  const file = await fs.openAsBlob(input);
  async function upload(url, bytes, status, field = 'file') {
    const form = new FormData();
    form.append(field, bytes, 'large.bin');
    const res = await fetch(base + url, { method: 'POST', body: form });
    const result = await res.json();
    assert.equal(res.status, status, url + ' ' + JSON.stringify(result));
    return result;
  }
  const reports = 'reports/1/attachments/upload';
  const original = 'work/projects/' + id + '/originals/1';
  const tooLarge = new Blob([file, 'x']);
  for (const [url, field] of [[reports], ['tasks/request', 'files'], [original]]) {
    assert.match((await upload(url, tooLarge, 413, field)).error, /100MB/);
  }
  assert.equal(db.prepare('SELECT count(*) FROM attachments').pluck().get(), 0);
  const a = await upload(reports, file, 201);
  assert.equal(a.size_bytes, limit);
  assert.equal(a.sha256, expected);
  const device = crypto.randomBytes(16).toString('hex');
  db.prepare("INSERT INTO devices VALUES(?,?,?,?,'approved',0)")
    .run(device, crypto.randomBytes(32).toString('hex'), '127.0.0.1', 'PC');
  model.share({ id, device, rev: model.project(id).rev, collaboration: true });
  const grant = db.prepare('SELECT id FROM device_shares').pluck().get();
  const other = model.save({ title: 'Receiver', alias: 'Receiver' }).id;
  const source = model.connect(other, device, { source: 'remote', alias: 'Owner', rows: [] });
  t.mock.method(devices, 'collaboration', async (code, remote, options) => {
    assert.equal(remote, 'remote');
    return collaboration.handle({ id: code }, { uid, ...options });
  });
  const res = await fetch(base + 'work/projects/members/' + other + '/' + source + '/1/files/' + a.id);
  assert.equal(res.status, 200);
  assert.equal(await digest(res.body), expected);
  const { proof } = handoff.approve({ id: grant, action: 'review' });
  handoff.approve({ id: grant, action: 'approve', proof });
  t.mock.method(devices, 'company', async (code, uid, options) => handoff.handle(code, { uid, ...options }));
  const files = new Map();
  const info = handoff.handle(device, { uid, part: 'info' });
  await handoff.receive({ id: source, code: device, uid }, info, root, files);
  handoff.revoke(grant);
  assert.equal(files.size, 1);
  assert.equal(await digest(fs.createReadStream([...files.values()][0].file)), expected);
  fs.unlinkSync(path.join(root, a.path));
  await upload(original, file, 200);
  assert.equal(db.prepare('SELECT length(content) FROM project_originals WHERE attachment=1').pluck().get(), limit);
});
