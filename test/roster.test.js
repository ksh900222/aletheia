const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-roster-'));
Object.assign(process.env, {
  ALETHEIA_HOME: root,
  ALETHEIA_TEST_MEMORY: '1',
  TEAM_SETTINGS_JSON: path.join(root, 'settings.json'),
});
fs.writeFileSync(process.env.TEAM_SETTINGS_JSON, '{}');
const db = require('../src/db'),
  model = require('../src/projects/model'),
  roster = require('../src/projects/roster'),
  net = require('../src/projects/transport'),
  devices = require('../src/projects/devices');
after(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});
function device() {
  const id = net.hex(16);
  db.prepare("INSERT INTO devices VALUES(?,?,?,?,'approved',0)").run(
    id,
    net.hex(32),
    '127.0.0.1',
    '동명이인'
  );
  return id;
}
const create = (title) => model.save({ title, alias: '나', ids: [] }).id;
const view = (id) => model.list().find((p) => p.id === id);
const args = (id, device) => ({ id, device, rev: model.project(id).rev });
const feed = () => ({ alias: '같은 이름', source: net.hex(16), rows: [] });
test('removing one member revokes all their local project links but leaves other projects and namesakes intact', async () => {
  const a = create('A'),
    b = create('B'),
    d = device(),
    other = device();
  for (const id of [a, b]) {
    await roster.configure({ ...args(id, d), scope: 'full' });
    for (let i = 0; i < 2; i++) model.connect(id, d, feed());
    assert.equal(view(id).roster.length, 1);
  }
  const old = view(a);
  await roster.configure({ ...args(a, other), scope: 'none' });
  const person = old.roster[0].id;
  assert.throws(() => roster.remove({ id: b, rev: view(b).rev, person }));
  assert.throws(() => roster.remove({ id: a, rev: old.rev, person }));
  assert.equal(view(a).roster.length, 2);
  const before = view(b);
  roster.remove({ id: a, rev: view(a).rev, person });
  assert.deepEqual(view(b), before);
  assert.equal(view(a).grants.length, 0);
  assert.equal(view(a).members.length, 0);
  assert.equal(view(a).roster[0].device, other);
  assert.deepEqual(
    model.offers(d).map((g) => g.title),
    ['B']
  );
  assert.ok(devices.rows().some((x) => x.id === d));
  // Revoking the whole pairing keeps its roster slot and received history.
  devices.handle(d, devices.rows().find((x) => x.id === d).public_key, '127.0.0.1', {
    op: 'forget',
  });
  const after = view(b);
  assert.equal(after.roster[0].device, null);
  assert.equal(after.grants.length, 0);
  assert.ok(after.members.every((m) => !m.device && m.person === after.roster[0].id));
  roster.remove({ id: b, person: after.roster[0].id, rev: after.rev });
  assert.equal(view(b).members.length, 0);
});
test('a mutual response is tied to its inviter and cannot revive cancelled or removed membership', async (t) => {
  const id = create('요청'),
    d = device(),
    other = device(),
    remote = feed();
  t.mock.method(devices, 'read', async () => remote);
  await roster.configure({ ...args(id, d), scope: 'summary', invite: true });
  const [offer] = model.offers(d);
  const replies = [{ source: remote.source, replies: [offer.invite] }];
  await roster.collectReplies(other, replies);
  assert.equal(view(id).members.length, 0);
  roster.cancelRequest(args(id, d));
  await roster.collectReplies(d, replies);
  assert.equal(view(id).members.length, 0);
  await roster.configure({ ...args(id, d), scope: 'keep', invite: true });
  const next = model.offers(d)[0];
  assert.notEqual(next.invite, offer.invite);
  await roster.collectReplies(d, [{ source: remote.source, replies: [next.invite] }]);
  assert.equal(view(id).members.length, 1);
  assert.equal(view(id).roster[0].pending, 0);
  model.disconnect(view(id).members[0].id);
  await roster.collectReplies(d, [{ source: remote.source, replies: [next.invite] }]);
  assert.equal(view(id).members.length, 0);
  const stale = args(id, d);
  const reading = roster.configure({ ...stale, source: remote.source });
  roster.remove({ ...stale, person: view(id).roster[0].id });
  await assert.rejects(reading, /변경/);
  assert.equal(view(id).roster.length, 0);
  assert.equal(view(id).grants.length, 0);
});
test('accepting an invitation creates the named project once and cannot merge another project by accident', async (t) => {
  const deviceId = device(),
    remote = feed(),
    title = 'abc',
    reply = net.hex(16);
  const existing = create('xyz');
  const input = { device: deviceId, title, reply, source: remote.source, alias: '담당자' };
  t.mock.method(devices, 'info', () => ({
    devices: [
      { id: deviceId, offers: [{ source: remote.source, invite: reply, team: true, title }] },
    ],
  }));
  t.mock.method(devices, 'read', async () => remote);
  await assert.rejects(roster.acceptInvite({ ...input, ...args(existing, deviceId) }), /이름/);
  await assert.rejects(roster.acceptInvite({ ...input, title: 'xyz' }), /초대/);
  await assert.rejects(roster.acceptInvite({ ...input, alias: '' }));
  assert.equal(
    model.list().some((p) => p.name === title),
    false
  );
  const { id } = await roster.acceptInvite(input);
  assert.equal(view(id).name, title);
  assert.equal(view(id).members[0].uid, remote.source);
  assert.equal(view(id).grants[0].collaboration, 1);
  assert.equal(view(existing).grants.length, 0);
  await assert.rejects(roster.acceptInvite(input));
  assert.equal(model.list().filter((p) => p.name === title).length, 1);
});
test('confirming team defaults upgrades a summary grant in place and rejects stale settings', async () => {
  const id = create('기본 공유'),
    d = device();
  await roster.configure({ ...args(id, d), scope: 'summary' });
  const [before] = view(id).grants;
  const settings = { ...args(id, d), scope: 'full', invite: true, team: true };
  await roster.configure(settings);
  await assert.rejects(roster.configure(settings));
  const project = view(id);
  assert.equal(project.grants.length, 1);
  assert.equal(project.grants[0].id, before.id);
  assert.equal(project.grants[0].collaboration, 1);
  assert.equal(project.roster[0].pending, 1);
  assert.equal(model.offers(d)[0].team, true);
});

test('a refusal resolves only the pending request to that device, preserving existing shares', async () => {
  const id = create('거절 검증'),
    d = device(),
    other = device();
  await roster.configure({ ...args(id, d), scope: 'full', invite: true, team: true });
  const [offer] = model.offers(d);
  const refusal = { source: offer.source, token: offer.invite };
  const before = view(id);
  roster.collectDeclines(other, [refusal]);
  roster.collectDeclines(d, [null, {}, { ...refusal, source: net.hex(16) }]);
  assert.deepEqual(view(id), before);
  roster.collectDeclines(d, [refusal, refusal]);
  const after = view(id);
  assert.equal(after.roster[0].pending, 0);
  assert.equal(after.roster[0].declined, 1);
  assert.equal(after.team, '');
  assert.equal(after.members.length, 0);
  assert.equal(after.grants[0].id, before.grants[0].id);
  assert.equal(after.grants[0].collaboration, 1);
  await roster.configure({ ...args(id, d), scope: 'keep', invite: true });
  roster.collectDeclines(d, [refusal]);
  assert.equal(view(id).roster[0].declined, 0);
  assert.equal(view(id).roster[0].pending, 1);
  assert.notEqual(model.offers(d)[0].invite, offer.invite);
});

test('declining during an acceptance prevents creating a project or sharing anything', async (t) => {
  const d = device(),
    remote = feed(),
    title = '결정 검증',
    reply = net.hex(16);
  const input = { device: d, source: remote.source, title, reply, alias: '담당자' };
  t.mock.method(devices, 'info', () => ({
    devices: [
      { id: d, state: 'approved', offers: [{ source: remote.source, invite: reply, title }] },
    ],
  }));
  t.mock.method(devices, 'read', async () => remote);
  assert.throws(() => roster.declineInvite({ ...input, reply: net.hex(16) }));
  assert.throws(() => roster.declineInvite({ ...input, source: net.hex(16) }));
  const accepting = roster.acceptInvite(input);
  roster.declineInvite(input);
  await assert.rejects(accepting, /이미 거절/);
  assert.equal(
    model.list().some((p) => p.name === title),
    false
  );
  assert.deepEqual(model.offers(d), []);
  const peer = devices.rows().find((r) => r.id === d);
  const list = devices.handle(d, peer.public_key, peer.ip, { op: 'list' });
  assert.deepEqual(list.declines, [{ source: remote.source, token: reply }]);
  devices.handle(d, peer.public_key, peer.ip, { op: 'forget' });
  assert.equal(
    db.prepare('SELECT COUNT(*) FROM project_declines WHERE device=?').pluck().get(d),
    0
  );
});
