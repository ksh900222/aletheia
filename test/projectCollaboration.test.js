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
  const create = (title) => model.save({ title, alias: 'owner', ids: [1] }).id;
  const id = create('project'),
    other = model.save({title:'other',alias:'owner'}).id;
  assert.throws(()=>create('duplicate'), /다른 프로젝트/);
  db.exec(`INSERT INTO local_reports VALUES(1,${id}),(4,${other}),(5,${id}),(7,${id})`);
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
  db.exec(`INSERT INTO collab_links(url,title,hidden) VALUES
      ('https://example.org/shared','selected',0),('https://example.org/secret','private',0),
      ('https://example.org/hidden','hidden',1);
    INSERT INTO local_collab_links VALUES(1,${id}),(1,${other}),(2,${id}),(3,${id});
    INSERT INTO shared_collab_links VALUES(1,${id}),(3,${id});`);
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
  assert.deepEqual(
    view(a).links.map((l) => l.title),
    ['selected']
  );
  assert.deepEqual(view(a, other).links, []);
  assert.equal(
    require('../src/projects/collaboration').projectView(id, model.project(id).uid, 'web/test')
      .links,
    undefined
  );
  db.exec(
    'UPDATE collab_links SET hidden=1 WHERE id=1; UPDATE collab_links SET hidden=0 WHERE id=1'
  );
  assert.deepEqual(view(a).links, []);
  db.exec(
    `INSERT INTO shared_collab_links VALUES(1,${id}); DELETE FROM local_collab_links WHERE item=1 AND project=${id}`
  );
  assert.deepEqual(view(a).links, []);
  const comment = { part: 'comment', report: 1 };
  const challenge = (d, project = id) =>
    call(d, { ...comment, action: 'challenge' }, project).nonce;
  const add = { ...comment, action: 'add', author: 'fake', text: 'hello', nonce: challenge(a) };
  assert.ok(call(a, add).ok);
  assert.throws(() => call(a, add));
  const [c] = view(a).reports[0].comments;
  assert.equal(c.author, a.label);
  assert.equal(c.mine, 1);
  assert.equal(view(b).reports[0].comments[0].mine, 0);
  assert.ok(!view(a, other).reports.some(r=>r.id===1));
  assert.throws(()=>challenge(a, other));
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
  assert.ok(view(a, other).rows);
  assert.equal(
    db.prepare('SELECT count(*) FROM project_collaboration WHERE grant_id=?').pluck().get(grant),
    0
  );
});

test('paired projects include empty categories and unambiguous category-only reports', () => {
  const { projectView, visibleReport } = require('../src/projects/collaboration');
  const project = model.save({ title: 'VnV', alias: 'tester', ids: [] }).id;
  const uid = model.project(project).uid;
  db.exec(`INSERT INTO categories(id,name,description) VALUES(70,'empty','about'),(71,'mixed','unrelated'),(72,'private','outside');
    INSERT INTO local_categories VALUES(70,${project}),(71,1),(72,${project});
    INSERT INTO schedules(id,category_id,title,planned_start,planned_end) VALUES(70,72,'outside','2026-01-01','2026-01-02');
    INSERT INTO local_schedules VALUES(70,${project});
    INSERT INTO reports(id,report_date,body,exclude_from_team) VALUES
    (70,'2026-01-01','tag only',0),(71,'2026-01-02','mixed',0),(72,'2026-01-02','hidden',1),
    (73,'2026-01-02','private',0),(74,'2026-01-02','outside',0);
    INSERT INTO report_categories VALUES(70,70),(71,70),(71,71),(72,70),(73,70),(74,70);
    INSERT INTO report_schedules VALUES(73,70);
    INSERT INTO local_reports VALUES(74,1);`);
  const view = () => projectView(project, uid, 'device', true);
  assert.equal(view().categories.find((c) => c.id === 70).description, 'about');
  assert.ok(!view().categories.some((c) => c.id === 72));
  assert.deepEqual(
    view().reports.map((r) => r.id),
    [70]
  );
  assert.ok(visibleReport(project, 70, true));
  assert.ok(!visibleReport(project, 70));
  assert.ok(!visibleReport(project, 71, true));
  db.exec('DELETE FROM schedules WHERE id=70');
  assert.ok(!visibleReport(project, 73, true));
});

test('legacy assignment moves only inbox and unassigned data, preserving reports and attachments', () => {
  const legacy = require('../src/projects/legacy');
  const { projectView } = require('../src/projects/collaboration');
  const id = model.save({ title: 'test VnV', alias: 'Linux' }).id;
  const inbox = model.save({ title: '기본 개인 프로젝트', alias: '나' }).id;
  const other = model.save({ title: 'separate', alias: '나' }).id;
  db.exec(`INSERT INTO categories(id,name) VALUES(101,'장기검증'),(102,'별개');
    INSERT INTO schedules(id,category_id,title,planned_start,planned_end) VALUES
      (101,101,'과거','2025-01-01','2025-01-02'),(102,102,'외부','2025-01-01','2025-01-02');
    INSERT INTO project_tasks VALUES(${inbox},101),(${other},102);
    INSERT INTO reports(id,report_date,body,exclude_from_team) VALUES
      (101,'2025-01-01','기존 보고',0),(102,'2025-01-01','다른 프로젝트',0),
      (103,'2025-01-01','공유 제외',1),(104,'2025-01-01','혼합',0),(105,'2025-01-01','개인함 기록',0);
    INSERT INTO report_schedules VALUES(101,101),(102,102),(103,101),(104,101),(104,102);
    INSERT INTO local_reports VALUES(105,${inbox});
    INSERT INTO attachments(report_id,kind,path,display_name) VALUES(101,'upload','file','이전.txt');`);
  const prev = legacy.preview({ id });
  db.exec("INSERT INTO categories(name) VALUES('추가')");
  assert.throws(() => legacy.assign({ id, token: prev.token }), /변경/);
  assert.equal(model.own(inbox).rows.length, 1);
  const { token } = legacy.preview({ id });
  assert.throws(() => legacy.assign({ id: other, token }), /변경/);
  legacy.assign({ id, token });
  assert.throws(() => legacy.assign({ id, token }), /변경/);
  const data = projectView(id, model.project(id).uid, 'Windows', true);
  assert.deepEqual(
    data.rows.map((s) => s.id),
    [101]
  );
  assert.deepEqual(
    data.reports.filter((r) => r.id >= 101).map((r) => r.id),
    [101, 105]
  );
  assert.equal(data.reports.find((r) => r.id === 101).attachments[0].display_name, '이전.txt');
  assert.equal(model.own(inbox).rows.length, 0);
  assert.deepEqual(
    model.own(other).rows.map((s) => s.id),
    [102]
  );
  assert.equal(legacy.preview({ id }).tasks, 0);
});
