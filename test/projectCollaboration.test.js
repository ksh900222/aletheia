const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-live-'));
Object.assign(process.env, {
  ALETHEIA_TEST_MEMORY: '1',
  ALETHEIA_HOME: home,
  TEAM_SETTINGS_JSON: path.join(home, 'settings.json'),
});
fs.writeFileSync(process.env.TEAM_SETTINGS_JSON, '{}');
const db = require('../src/db');
const model = require('../src/projects/model');
const { hex } = require('../src/projects/transport');
const { handle } = require('../src/projects/collaboration');
after(() => {
  db.close();
  fs.rmSync(home, { force: true, recursive: true });
});
test('project grants expose only shared records, with comments bound to project and device', () => {
  db.exec(`INSERT INTO categories(name) VALUES('test');
    INSERT INTO schedules(category_id,title,description,planned_start,planned_end)
    VALUES(1,'A','shared detail','2026-01-01','2026-01-02'),(1,'B','private','2026-01-01','2026-01-02');
    INSERT INTO reports(report_date,body,exclude_from_team) VALUES
      ('2026-01-01','shared',0),('2026-01-01','private mixed',0),('2026-01-01','excluded',1),
      ('2026-01-01','other project',0),('2026-01-01','standalone',0),('2026-01-01','unassigned',0),
      ('2026-01-01','private standalone',0);
    INSERT INTO report_schedules VALUES(1,1),(2,1),(2,2),(3,1),(4,1),(7,2);
    INSERT INTO attachments(report_id,kind,path,display_name) VALUES
      (1,'local_path','/private/name','private'),(2,'upload','secret','private'),(3,'upload','secret','private');`);
  const create = (title) => model.save({ title, alias: 'owner', ids: [1], privateIds: [2] }).id;
  const id = create('project'),
    other = create('other');
  db.exec(`INSERT INTO local_reports VALUES(4,${other}),(5,${id}),(7,${id})`);
  const device = () => {
    const d = { id: hex(16), label: 'same name' };
    db.prepare("INSERT INTO devices VALUES(?,?,?,?,'approved',0)").run(
      d.id,
      hex(32),
      '127.0.0.1',
      d.label
    );
    return d;
  };
  const a = device(),
    b = device();
  const share = (d, project, collaboration) =>
    model.share({ id: project, device: d.id, rev: model.project(project).rev, collaboration });
  const call = (d, params = {}, project = id) =>
    handle(d, { uid: model.project(project).uid, part: 'view', offset: 0, ...params });
  const view = (d, project = id) => JSON.parse(Buffer.from(call(d, {}, project).bytes, 'base64'));
  share(a, id);
  assert.equal(call(a).error, 'summary');
  assert.equal(call(b).error, 'withdrawn');
  const grant = db.prepare('SELECT id FROM device_shares').pluck().get();
  model.setCollaboration({ grant, enabled: true, rev: model.project(id).rev });
  assert.deepEqual(
    view(a).reports.map((r) => r.body),
    ['shared', 'standalone']
  );
  assert.doesNotMatch(JSON.stringify(view(a)), /private|excluded|other project|unassigned/);
  for (const report of [2, 3, 4, 6, 7])
    assert.throws(() => call(a, { part: 'comment', report, action: 'challenge' }));
  assert.throws(() => call(a, { part: 'file', report: 1, attachment: 1 }));
  assert.throws(() => call(a, { part: 'file', report: 1, attachment: 2 }));
  share(b, id, true);
  share(a, other, true);
  const comment = { part: 'comment', report: 1 };
  const challenge = (d, project = id) => call(d, { ...comment, action: 'challenge' }, project).nonce;
  const add = { ...comment, action: 'add', author: 'fake', text: 'hello', nonce: challenge(a) };
  assert.ok(call(a, add).ok);
  assert.throws(() => call(a, add));
  const [c] = view(a).reports[0].comments;
  assert.equal(c.author, a.label);
  assert.equal(c.mine, 1);
  assert.equal(view(b).reports[0].comments[0].mine, 0);
  assert.equal(view(a, other).reports[0].comments.length, 0);
  const del = { ...comment, id: c.id, action: 'delete' };
  assert.throws(() => call(b, { ...del, nonce: challenge(b) }));
  assert.throws(() => call(a, { ...del, nonce: challenge(a, other) }, other));
  db.exec('DELETE FROM schedules WHERE id=2');
  assert.deepEqual(
    view(a).reports.map((r) => r.body),
    ['shared', 'standalone']
  );
  const nonce = challenge(a);
  db.exec('UPDATE reports SET exclude_from_team=1 WHERE id=1');
  assert.throws(() => call(a, { ...del, nonce }));
  assert.deepEqual(
    view(a).reports.map((r) => r.body),
    ['standalone']
  );
  db.prepare('DELETE FROM device_shares WHERE id=?').run(grant);
  assert.equal(call(a).error, 'withdrawn');
  assert.equal(
    db.prepare('SELECT count(*) FROM project_collaboration WHERE grant_id=?').pluck().get(grant),
    0
  );
});
