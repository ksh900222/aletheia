const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { once } = require('node:events');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-viewer-'));
Object.assign(process.env, {
  ALETHEIA_TEST_MEMORY: '1',
  ALETHEIA_HOME: root,
  ALETHEIA_TEST_UPLOADS: root,
  TEAM_SETTINGS_JSON: path.join(root, 'settings.json'),
});
delete process.env.ALETHEIA_LEGACY_TEAM;
fs.writeFileSync(process.env.TEAM_SETTINGS_JSON, '{}');
const db = require('../src/db'),
  model = require('../src/projects/model'),
  app = require('../src/server'),
  access = require('../src/work/access');
after(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});
test('all project schedules are shared, while other projects and write APIs stay local', async (t) => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const id = model.save({ title: 'abc', alias: '담당자', ids: [] }).id;
  const other = model.save({ title: 'private', alias: 'private', ids: [] }).id;
  db.exec("INSERT INTO categories(name) VALUES ('범주'),('private')");
  db.exec(`INSERT INTO local_categories VALUES(1,${id}),(2,${other})`);
  let cookie = '';
  function call(url, body, method = body ? 'POST' : 'GET', project = id) {
    return fetch(base + url, {
      method,
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/json',
        'X-Aletheia-Project': String(project),
      },
      body: JSON.stringify(body),
    });
  }
  for (const [title, isPrivate] of [
    ['공개', undefined],
    ['private', true],
    ['공개2', false],
  ]) {
    const r = await call(
      '/api/schedules',
      {
        category_id: isPrivate ? 2 : 1,
        title,
        planned_start: '2026-01-03',
        planned_end: '2026-01-04',
      },
      'POST',
      isPrivate ? other : id
    );
    assert.equal(r.status, 201);
  }
  assert.deepEqual(
    model.own(id).rows.map((r) => r.title),
    ['공개', '공개2']
  );
  assert.equal(model.own(id, true).rows.length, 0);
  const draft = {
    category_id: 1,
    title: '전체 보기',
    planned_start: '2026-01-03',
    planned_end: '2026-01-03',
  };
  assert.equal((await call('/api/schedules', { ...draft, private_project: true })).status, 409);
  const createInAll = () =>
    fetch(base + '/api/schedules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(draft),
    });
  assert.equal((await createInAll()).status, 201);
  assert.equal(model.own(id).rows.at(-1).title, '전체 보기');
  assert.throws(() => db.prepare('INSERT INTO local_categories VALUES(1,?)').run(other), /UNIQUE/);
  assert.equal((await call('/api/schedules', draft, 'POST', other)).status, 404);
  assert.equal((await call('/api/schedules/1', undefined, 'GET', other)).status, 404);
  assert.equal((await call('/api/schedules/1', { category_id: 2 }, 'PUT')).status, 409);
  assert.equal((await call('/api/schedules/1', undefined, 'DELETE', other)).status, 404);
  assert.equal(
    (await call('/api/schedules/batch-status', { items: [{ id: 1 }, { id: 2 }], status: 'done' }))
      .status,
    404
  );
  assert.equal((await call('/api/schedules/apply', { moves: [{ id: 2 }] })).status, 404);
  assert.equal(
    (
      await call('/api/dependencies', {
        pred_type: 'schedule',
        pred_id: 1,
        succ_type: 'schedule',
        succ_id: 2,
        link_type: 'strong',
      })
    ).status,
    400
  );
  for (const [project, schedule] of [
    [id, 1],
    [other, 2],
  ]) {
    assert.equal(
      (await call('/api/schedules/' + schedule, { priority: 1 }, 'PUT', project)).status,
      200
    );
  }
  assert.equal(db.prepare('SELECT count(*) FROM schedules WHERE priority=1').pluck().get(), 2);
  assert.equal(model.own(id).rows.length, 3);
  assert.equal(model.own(other).rows.length, 1);
  db.exec(`INSERT INTO dependencies(pred_type,pred_id,succ_type,succ_id,link_type) VALUES('schedule',1,'schedule',3,'strong'),('schedule',1,'schedule',2,'weak');
 INSERT INTO reports(report_date,body,exclude_from_team) VALUES ('2026-01-03','공개 리포트',0),('2026-01-03','private',0),('2026-01-03','private',1);
 INSERT INTO report_schedules VALUES(1,1),(2,2),(3,1);
 INSERT INTO attachments(report_id,kind,path,display_name) VALUES(1,'upload','example','다운로드.txt'),(2,'upload','example','private');`);
  fs.writeFileSync(path.join(root, 'example'), 'contents');
  t.mock.method(require('../src/team/peerWatcher'), 'getLocalIPs', () => new Set());
  assert.equal((await call('/view')).status, 401);
  const login = async (role) => {
    const account = { name: 'reader', password: 'requires-a-long-password' };
    await access.upsert(account.name, account.password, role, [id]);
    const r = await call('/session/login', account);
    assert.equal(r.status, 204);
    cookie = r.headers.get('set-cookie').split(';')[0];
  };
  await login('comment');
  assert.deepEqual((await (await call('/view')).json()).projects, [{ id, name: 'abc' }]);
  const url = '/view/' + id;
  const data = await (await call(url)).json();
  assert.equal(data.categories.length, 1);
  assert.equal(data.dependencies.length, 1);
  assert.equal(data.reports.length, 1);
  assert.doesNotMatch(JSON.stringify(data), /private/);
  assert.equal(await (await call(url + '/1/files/1')).text(), 'contents');
  assert.equal((await call(url + '/2/files/2')).status, 404);
  // A previously valid URL must stop working as soon as the tags cross projects.
  db.exec('INSERT INTO report_categories VALUES(1,2)');
  assert.deepEqual((await (await call(url)).json()).reports, []);
  assert.equal((await call(url + '/1/files/1')).status, 404);
  assert.equal((await call(url + '/1/comments', { text: 'hidden' })).status, 404);
  db.exec('DELETE FROM report_categories WHERE report_id=1 AND category_id=2');
  assert.equal((await call('/view/' + other)).status, 403);
  assert.equal((await call(url + '/2/comments', { text: 'hidden' })).status, 404);
  assert.equal(
    (await call(url + '/1/comments', { text: '확인했습니다', author: 'fake' })).status,
    201
  );
  assert.equal((await (await call(url)).json()).reports[0].comments[0].author, 'reader');
  for (const route of [
    '/api/schedules',
    '/api/work/projects/save',
    '/api/desktop/quit',
    '/api/reports',
    '/api/work/admin/account',
  ]) {
    assert.equal((await call(route, {})).status, 403);
  }
  assert.equal((await call('/uploads/example')).status, 403);
  await login('read');
  assert.equal((await call(url + '/1/comments', { text: 'no' })).status, 403);
  assert.equal((await call(url + '/1/files/1')).status, 200);
  access.invalidate('reader');
  assert.equal((await call(url)).status, 401);
});
