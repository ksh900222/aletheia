'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const Database = require('better-sqlite3');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ep-owner-'));
const file = path.join(root, 'EP-Personal-CDP', 'data', 'ep_schedule.sqlite3');
fs.mkdirSync(path.dirname(file), { recursive: true });
Object.assign(process.env, {
  ALETHEIA_HOME: root,
  ALETHEIA_TEST_MEMORY: '1',
  ALETHEIA_TEST_UPLOADS: root,
  XDG_DATA_HOME: root,
  LOCALAPPDATA: root,
  TEAM_SETTINGS_JSON: path.join(root, 'settings.json'),
});
delete process.env.ALETHEIA_EP_DB;
delete process.env.ALETHEIA_LEGACY_TEAM;
fs.writeFileSync(process.env.TEAM_SETTINGS_JSON, '{}');
const app = require('../src/server');
const db = require('../src/db');
const model = require('../src/projects/model');
const devices = require('../src/projects/devices');
const net = require('../src/projects/transport');
const access = require('../src/work/access');
const source = require('../src/ep/source');
const reader = require('../src/ep/reader');
const reminders = require('../src/ep/reminders');
const sql = fs.readFileSync(path.join(__dirname, 'fixtures/ep-demo.sql'), 'utf8');
after(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});
const april = '2026-04';
const day = (result, i) =>
  result.days.find((r) => r.day === april + '-' + String(i).padStart(2, '0'));
function shared(result) {
  assert.equal(result.month, april);
  assert.equal(result.days.length, 6);
  assert.deepEqual(result.totals, { registeredDays: 2, minutes: 1020 });
  assert.deepEqual(day(result, 6).events, [
    { start: '10:00', end: '11:00', title: '예시 회의 <A>', place: '가상 회의실' },
  ]);
  assert.deepEqual(day(result, 6).work, ['08:00~17:00']);
  assert.equal(day(result, 6).attendance, '근무');
  assert.deepEqual(day(result, 8), {
    day: '2026-04-08',
    attendance: '출장',
    work: [],
    minutes: null,
    events: [],
  });
  assert.equal(day(result, 9), undefined);
  assert.equal(day(result, 10).attendance, '휴가');
  assert.equal(day(result, 11).attendance, '주말');
  assert.deepEqual(day(result, 11).work, []);
  assert.doesNotMatch(
    JSON.stringify(result),
    /taps|17:30|11:15|span|net|away|outings|latest|외출|입장|개인|비공개|해외|lastKnown|missingSince|ep_schedule|source_id|account/
  );
}
test('read-only EP discovery, validation, timezone, missing records and collector edits', async () => {
  assert.match(source.status().error, /찾을 수 없/);
  assert.equal(fs.existsSync(file), false);
  fs.writeFileSync(file, 'not sqlite');
  await assert.rejects(source.configure('connect'), /SQLite/);
  assert.equal(source.saved().file, null);
  fs.unlinkSync(file);
  const external = new Database(file);
  try {
    external.exec('CREATE TABLE not_ep(v)');
    await assert.rejects(source.configure('connect'), /필수/);
    external.exec(sql);
    const original = fs.readFileSync(file);
    assert.equal(source.status().candidate, fs.realpathSync(file));
    assert.equal(source.month(april).error, 'unavailable');
    await source.configure('connect');
    assert.throws(() => reader.open(file, (d) => d.exec('DELETE FROM records')), /readonly/);
    const result = source.month(april);
    assert.equal(result.days.length, 7);
    assert.deepEqual(result.totals, {
      registeredDays: 2,
      minutes: 1020,
      confirmedDays: 2,
      span: 66600,
      net: 58500,
    });
    assert.equal(day(result, 6).span, 34200);
    assert.equal(day(result, 6).minutes, 540);
    assert.equal(day(result, 7).outings.length, 2);
    assert.equal(day(result, 7).away, 4500);
    assert.equal(day(result, 7).net, 27900);
    assert.equal(day(result, 8).span, null);
    assert.equal(day(result, 8).away, 3600);
    assert.equal(day(result, 9).net, null);
    assert.equal(day(result, 10).attendance, '휴가');
    assert.equal(day(result, 10).events[0].start, null);
    assert.equal(day(result, 11).lastKnown, true);
    assert.equal(day(result, 12), undefined);
    assert.equal(day(result, 30).events[0].end, '24:00');
    assert.equal(source.month('2026-05').days[0].events[0].start, '00:00');
    assert.equal(reader.attendance(['12:00:00', '08:00:00', '12:00:00']).span, 14400);
    assert.equal(result.latest, '2026-05-01T09:00:00.000000+09:00');
    assert.deepEqual(fs.readFileSync(file), original);
    external.exec("UPDATE records SET title='변경된 일정' WHERE id=11");
    assert.equal(day(source.month(april), 6).events[0].title, '변경된 일정');
    external.exec("UPDATE records SET title='예시 회의 <A>' WHERE id=11");
  } finally {
    external.close();
  }
  const other = path.join(root, 'custom.sqlite3');
  fs.renameSync(file, other);
  assert.match(source.month(april).error, /찾을 수 없/);
  assert(!fs.existsSync(file));
  fs.writeFileSync(path.join(root, 'data', 'ep-path.txt'), other);
  await source.configure('connect');
  fs.unlinkSync(path.join(root, 'data', 'ep-path.txt'));
  assert.equal(source.saved().file, fs.realpathSync(other));
  assert.equal(source.month(april).month, april);
});
test('EP reminders use Korean dates, exclude all-day and cancelled events, and cross month boundaries', async () => {
  const now = Date.parse('2026-04-30T23:54:00+09:00');
  const overnight = { title: '야간 회의', place: 'A' };
  const months = {
    '2026-04': {
      days: [
        {
          day: '2026-04-30',
          events: [
            { ...overnight, start: '23:30', end: '24:00' },
            { start: null, end: null, title: '종일' },
            { start: '23:54', title: '이미 시작' },
            { start: '23:56', title: '점검' },
            { start: '23:59', title: '월말 회의' },
          ],
        },
      ],
    },
    '2026-05': {
      days: [
        {
          day: '2026-05-01',
          events: [
            { ...overnight, start: '00:00', end: '00:30' },
            { start: '00:00', title: '자정' },
            { start: '00:04', title: '다음 달' },
            { start: '00:10', title: '나중' },
          ],
        },
      ],
    },
  };
  const results = reminders.upcoming(now, (month) => months[month]);
  assert.deepEqual(
    results.map((e) => e.title),
    ['이미 시작', '점검', '월말 회의', '자정', '다음 달']
  );
  assert.deepEqual(
    results.map((e) => (e.at - now) / 60000),
    [0, 2, 5, 6, 10]
  );
  const afterMidnight = (time) =>
    reminders
      .upcoming(Date.parse('2026-05-01T' + time + '+09:00'), (m) => months[m])
      .map((e) => e.title);
  assert.deepEqual(afterMidnight('00:03:59'), ['월말 회의', '자정', '다음 달', '나중']);
  assert.deepEqual(afterMidnight('00:04:00'), ['자정', '다음 달', '나중']);
  assert.deepEqual(afterMidnight('00:05:00'), ['다음 달', '나중']);
  const external = new Database(file);
  external.exec(sql);
  await source.configure('connect');
  const before = Date.parse('2026-04-06T09:50:00+09:00');
  const [event] = reminders.list(before);
  assert.equal(event.title, '예시 회의 <A>');
  assert.deepEqual(reminders.list(event.at + 299999), [event]);
  assert.deepEqual(reminders.list(event.at + 300000), []);
  assert.deepEqual(Object.keys(event).sort(), ['at', 'end', 'id', 'place', 'start', 'title']);
  try {
    external.exec("UPDATE records SET retired_at='2026-04-06' WHERE id=11");
    assert.deepEqual(reminders.list(before), []);
  } finally {
    external.close();
    fs.unlinkSync(file);
  }
});
test('personal link includes gates, project and browser share only hours, events and status labels', async (t) => {
  const fixture = new Database(file);
  fixture.exec(sql);
  fixture.exec("UPDATE records SET title='해외 출장 (비공개 출장지)', place='비공개' WHERE id=3");
  fixture.exec("UPDATE records SET title='외출 11:15' WHERE id=4");
  fixture.exec("UPDATE records SET title='휴가 - 개인 사유' WHERE id=5");
  fixture.exec("UPDATE records SET kind='attendance',title='출장' WHERE id=10");
  fixture.close();
  await source.configure('connect');
  assert.equal(day(source.month(april), 8).attendance, '해외 출장 (비공개 출장지)');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (url, body) =>
    fetch(base + url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  assert.equal((await post('/api/ep', { action: 'connect', file })).status, 400);
  assert.equal((await fetch(base + '/api/ep/local/2026-13')).status, 400);
  assert.equal((await (await fetch(base + '/api/ep/local/' + april)).json()).totals.span, 66600);
  const id = model.save({ title: 'VnV', alias: 'owner' }).id;
  const other = model.save({ title: '비공개', alias: 'owner' }).id;
  const { uid } = model.project(id);
  const gid = net.hex(16);
  const peer = net.identity(path.join(root, 'peer.pem')),
    mine = net.identity(path.join(root, 'own.pem'));
  const teamId = net.hex(16),
    ownId = net.hex(16);
  db.prepare("INSERT INTO devices VALUES(?,?,'127.0.0.1','peer','approved',0)").run(
    teamId,
    peer.pub
  );
  db.prepare("INSERT INTO personal_profile VALUES(1,?,'owner',?,0,1)").run(gid, devices.keys().pub);
  db.prepare(
    "INSERT INTO personal_devices VALUES(?,?,'127.0.0.1','owner','approved',0,1,'child')"
  ).run(ownId, mine.pub);
  model.share({ id, device: teamId, rev: model.project(id).rev, collaboration: true });
  const transport = net
    .serve(devices.keys(), devices.allowed, devices.handle)
    .listen(0, '127.0.0.1');
  await once(transport, 'listening');
  t.after(() => transport.close());
  const call = (keys, id, body) =>
    net.request(
      keys,
      { ip: '127.0.0.1', public_key: devices.keys().pub, id },
      body,
      transport.address().port
    );
  const own = { op: 'personal', part: 'ep', month: april, gid };
  const team = { op: 'collaboration', part: 'ep', month: april, uid, privateView: true };
  assert.equal((await call(mine, ownId, own)).totals.span, 66600);
  await assert.rejects(call(peer, teamId, own));
  await assert.rejects(call(mine, ownId, { ...own, gid: net.hex(16) }));
  // A new project becomes visible as soon as access is granted. No EP opt-in per project.
  const grant = db.prepare('SELECT id FROM device_shares WHERE project=?').pluck().get(id);
  db.prepare('INSERT INTO project_invitations VALUES(?,?)').run(grant, net.hex(16));
  assert.equal((await call(peer, teamId, team)).error, 'unavailable');
  db.prepare('DELETE FROM project_invitations WHERE grant_id=?').run(grant);
  shared(await call(peer, teamId, team));
  assert.equal(
    (await call(peer, teamId, { ...team, uid: model.project(other).uid })).error,
    'withdrawn'
  );
  // Loop the receiving UI's requests back into the publisher using the opposite device keys.
  const request = net.request;
  let outage = false,
    denied = false;
  const loop = t.mock.method(net, 'request', (_, device, body) => {
    if (outage) throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    if (denied) throw Error('연결 요청 실패');
    return request(
      device.id === ownId ? mine : peer,
      { ...device, public_key: devices.keys().pub },
      body,
      transport.address().port
    );
  });
  const feed = db
    .prepare(
      "INSERT INTO project_sources(project,uid,alias,code,cache,updated) VALUES(?,?,'owner',?,'[]',0)"
    )
    .run(other, uid, teamId).lastInsertRowid;
  const menu = await (await fetch(base + '/api/ep')).json();
  assert.equal(menu.computers[0].key, 'personal-' + ownId);
  assert.equal(menu.team[0].key, 'team-' + feed);
  const getMonth = (key) => fetch(base + '/api/ep/' + key + '/' + april);
  assert.equal((await (await getMonth(menu.computers[0].key)).json()).totals.span, 66600);
  shared(await (await getMonth(menu.team[0].key)).json());
  const ownKey = menu.computers[0].key;
  outage = true;
  const offline = await (await getMonth(ownKey)).json();
  const due = Date.parse('2026-04-06T09:50:00+09:00');
  assert.equal(reminders.list(due).length, 1); // Local and personal copies.
  const local = t.mock.method(source, 'month', () => ({ days: [] }));
  assert.equal(reminders.list(due)[0].title, '예시 회의 <A>');
  assert.ok(offline.offlineAt);
  assert.equal(day(offline, 6).taps.length, 4);
  assert.equal((await fetch(base + '/api/ep/' + ownKey + '/2026-03')).status, 404);
  assert.equal((await getMonth(menu.team[0].key)).status, 404);
  // Reopen the on-disk snapshot via a new module instance.
  delete require.cache[require.resolve('../src/ep/cache')];
  const fresh = require('../src/ep/cache');
  const d = require('../src/projects/personal').get(ownId);
  assert.equal(
    (await fresh.fetchMonth(devices.keys(), d, gid, april)).offlineAt,
    offline.offlineAt
  );
  outage = false;
  denied = true;
  assert.equal((await getMonth(ownKey)).status, 404);
  assert.deepEqual(reminders.list(due), []);
  local.mock.restore();
  denied = false;
  const updated = new Database(file);
  updated.exec("UPDATE records SET start_at='2026-04-06 18:00:00+09:00' WHERE id=18");
  updated.close();
  assert.equal(day(await (await getMonth(ownKey)).json(), 6).span, 36000);
  outage = true;
  assert.equal(day(await (await getMonth(ownKey)).json(), 6).span, 36000);
  fresh.observe(devices.keys(), d, gid, null);
  assert.equal((await getMonth(ownKey)).status, 404);
  outage = false;
  const current = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7);
  fresh.observe(devices.keys(), d, gid, source.saved().id);
  await fresh.fetchMonth(devices.keys(), d, gid, current);
  outage = true;
  assert.ok((await fresh.fetchMonth(devices.keys(), d, gid, current)).offlineAt);
  outage = false;
  db.prepare('DELETE FROM project_sources WHERE id=?').run(feed);
  assert.equal((await getMonth(menu.team[0].key)).status, 404);
  loop.mock.restore();
  await call(mine, ownId, { op: 'personal-forget', leave: false });
  assert.equal((await getMonth(ownKey)).status, 404);
  const savedMonths = new Database(path.join(root, 'data', 'ep-cache.db'), { readonly: true });
  assert.equal(
    savedMonths.prepare('SELECT count(*) FROM months WHERE device=?').pluck().get(ownId),
    0
  );
  savedMonths.close();
  await assert.rejects(call(mine, ownId, own));
  t.mock.method(require('../src/team/peerWatcher'), 'getLocalIPs', () => new Set());
  const login = { name: 'reader', password: 'test-ep-pass-1234' };
  await access.upsert(login.name, login.password, 'read', [id]);
  const url = base + '/view/' + id + '/ep/' + april;
  assert.equal((await fetch(url)).status, 401);
  const response = await post('/session/login', login);
  const headers = { Cookie: response.headers.get('set-cookie').split(';')[0] };
  shared(await (await fetch(url + '?privateView=true', { headers })).json());
  for (const route of [
    '/api/ep',
    '/api/ep/reminders',
    '/api/ep/local/' + april,
    '/view/' + other + '/ep/' + april,
  ])
    assert.equal((await fetch(base + route, { headers })).status, 403);
  model.share({ id: other, device: teamId, rev: model.project(other).rev, collaboration: false });
  shared(await call(peer, teamId, { ...team, uid: model.project(other).uid }));
  db.prepare('DELETE FROM device_shares WHERE project=?').run(other);
  assert.equal(
    (await call(peer, teamId, { ...team, uid: model.project(other).uid })).error,
    'withdrawn'
  );
  await source.configure('disconnect');
  assert.equal((await fetch(url, { headers })).status, 404);
  assert.equal((await call(peer, teamId, team)).error, 'unavailable');
  assert.equal(source.month(april).error, 'unavailable');
});
