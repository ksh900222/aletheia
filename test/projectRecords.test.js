const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path'),
  fs = require('node:fs'),
  { once } = require('node:events');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'project-record-'));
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
  devices = require('../src/projects/devices');
const app = require('../src/server');
after(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});
async function api(t) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  return (route, data, project) =>
    fetch(base + route, {
      method: data ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(project ? { 'X-Aletheia-Project': String(project) } : {}),
      },
      body: JSON.stringify(data),
    });
}
const check = 'work/projects/check-record',
  freeze = 'admin/freeze',
  archive = 'work/projects/archive';
const mk = (title) => model.save({ title, alias: '나', ids: [1] }).id;
const peer = (id, code, alias) =>
  model.connect(id, code, {
    source: code.padEnd(32, '1'),
    alias,
    rows: [{ id: 1, title: '오래된 기록' }],
  });
db.exec(`INSERT INTO categories(name) VALUES('업무'),('OUTSIDE');
 INSERT INTO schedules(category_id,title,planned_start,planned_end) VALUES
 (1,'공용 업무','2026-01-01','2026-01-02'),(2,'OUTSIDE','2026-02-01','2026-02-02');`);
test('no global freeze, preview excludes other projects, stale approvals and partial records fail closed', async (t) => {
  const call = await api(t);
  assert.equal((await call(freeze, {})).status, 400);
  assert.equal((await call('archive/export')).status, 410);
  const id = mk('A');
  const p = peer(id, 'a', '설계');
  peer(mk('다른 프로젝트'), 'x', 'OUTSIDE');
  let missing;
  t.mock.method(devices, 'read', async (code) => {
    if (code === missing) throw Error('withdrawn');
    return { alias: code, rows: [] };
  });
  const inspect = async (mode) => (await call(check, { id, mode })).json();
  const prev = await inspect('freeze');
  assert.equal(prev.ready, true);
  assert.equal(prev.members.length, 1);
  const second = peer(id, 'b', '시험');
  assert.equal((await call(freeze, prev)).status, 400);
  const both = await inspect('freeze');
  const zip = await inspect('archive');
  assert.equal((await call(freeze, zip)).status, 400);
  missing = 'b';
  assert.equal((await call(freeze, both)).status, 409);
  assert.equal((await call(archive, zip)).status, 409);
  assert.equal((await inspect('freeze')).members[1].state, 'withdrawn');
  assert.equal(model.frozen(id), undefined);
  assert.equal(require('../src/team/settings').isFrozen(), false);
  db.prepare("UPDATE project_sources SET code='' WHERE id=?").run(second);
  assert.equal((await inspect('freeze')).members[1].state, 'disconnected');
  model.disconnect(second);
  db.exec("INSERT INTO devices VALUES('out','pk','127.0.0.1','발신 전용','approved',0)");
  model.share({ id, device: 'out', rev: model.project(id).rev });
  assert.equal((await inspect('freeze')).members[1].state, 'missing');
  t.mock.method(devices, 'read', async () => {
    model.disconnect(p);
    return { alias: 'a', rows: [] };
  });
  assert.equal((await call(check, { id, mode: 'freeze' })).status, 400);
  assert.equal(model.frozen(id), undefined);
});

async function unpack(res) {
  assert.equal(res.status, 200);
  const data = Buffer.from(await res.arrayBuffer());
  return new Promise((resolve, reject) =>
    require('yauzl').fromBuffer(data, { lazyEntries: true }, (err, z) => {
      if (err) return reject(err);
      const files = {};
      z.on('error', reject);
      z.on('end', () => resolve(files));
      z.on('entry', (e) =>
        z.openReadStream(e, (err, s) => {
          if (err) return reject(err);
          const parts = [];
          s.on('data', (b) => parts.push(b))
            .on('error', reject)
            .on('end', () => {
              files[e.fileName] = Buffer.concat(parts).toString();
              z.readEntry();
            });
        })
      );
      z.readEntry();
    })
  );
}
test('ZIP is project-only, immutable freeze preserves local files and fresh team data without locking shared originals', async (t) => {
  const call = await api(t),
    id = mk('기록 <A>'),
    other = mk('B');
  const member = peer(id, 'c', '기존');
  db.exec(`INSERT INTO reports(report_date,body) VALUES('2026-01-01','내 리포트'),('2026-02-01','OUTSIDE');
 INSERT INTO report_schedules VALUES(1,1),(2,2);
 INSERT INTO attachments(report_id,kind,path,display_name,size_bytes) VALUES(1,'upload','sample.txt','샘플.txt',5),(2,'upload','other.txt','OUTSIDE.txt',5),(1,'local_path','/OUTSIDE','OUTSIDE',0);
 INSERT INTO collab_links(url,title,category_id) VALUES('https://example.org','업무 링크',1),('https://example.org','OUTSIDE',2);`);
  db.exec("INSERT INTO devices VALUES('out2','pk2','127.0.0.1','설계','approved',0)");
  model.share({ id, device: 'out2', rev: model.project(id).rev });
  db.prepare("UPDATE project_sources SET code='out2' WHERE id=?").run(member);
  let online = true;
  t.mock.method(devices, 'read', async () => {
    if (!online) throw Error('offline');
    return { alias: '설계', rows: [{ id: 1, title: '최근 업무' }] };
  });
  const inspect = async (mode) => (await call(check, { id, mode })).json();
  const preview = await inspect('freeze');
  assert.equal((await call(freeze, preview)).status, 400);
  assert.equal(model.frozen(id), undefined);
  fs.writeFileSync(path.join(root, 'sample.txt'), 'hello');
  const live = await unpack(await call(archive, await inspect('archive')));
  assert.doesNotMatch(JSON.stringify(live), /OUTSIDE|오래된 기록|public_key/);
  assert.match(live['index.html'], /기록 &lt;A&gt;/);
  assert.equal(live['uploads/1.txt'], 'hello');
  assert.equal(model.frozen(id), undefined);
  assert.equal((await call(freeze, preview)).status, 200);
  assert.equal((await call(freeze, preview)).status, 423);
  assert.equal((await call('work/projects/remove', { id })).status, 423);
  assert.equal((await call('work/projects/disconnect', { id: member })).status, 423);
  assert.equal((await call('categories', { name: '불가' }, id)).status, 423);
  assert.equal((await call('categories', { name: '가능' }, other)).status, 201);
  assert.throws(
    () => model.save({ id, rev: model.project(id).rev, title: 'update', alias: '나', ids: [] }),
    /동결/
  );
  assert.equal((await call('admin/freeze-status?project=' + other)).status, 200);
  db.exec(
    "UPDATE schedules SET title='원본 변경' WHERE id=1; DELETE FROM reports; DELETE FROM collab_links"
  );
  online = false;
  fs.unlinkSync(path.join(root, 'sample.txt'));
  const read = async (project) => (await call('schedules', undefined, project)).json();
  assert.equal((await read(other))[0].title, '원본 변경');
  assert.equal((await read(id))[0].title, '공용 업무');
  const publicData = model.publish('out2', model.project(id).uid);
  assert.equal(publicData.rows[0].title, '공용 업무');
  assert.doesNotMatch(JSON.stringify(publicData), /최근 업무|내 리포트/);
  const { grants, members } = model.list().find((p) => p.id === id);
  assert.equal(members[0].rows[0].title, '최근 업무');
  assert.equal((await call('work/projects/stop', { id: grants[0].id })).status, 200);
  assert.equal(model.publish('out2', model.project(id).uid), null);
  const saved = await unpack(await call(archive, await inspect('archive')));
  assert.match(saved['project.json'], /업무 링크/);
  assert.match(saved['index.html'], /최근 업무/);
  assert.match(saved['index.html'], /내 리포트/);
  assert.equal(saved['uploads/1.txt'], 'hello');
  assert.equal(await (await call('work/projects/' + id + '/record/uploads/1.txt')).text(), 'hello');
  const single = await (await call(check, { id: other, mode: 'freeze' })).json();
  assert.deepEqual(single.members, []);
  assert.equal(single.ready, true);
});
