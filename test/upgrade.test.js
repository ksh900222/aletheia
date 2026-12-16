const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Database = require('better-sqlite3');
const vault = require('../src/work/vault');
const { version } = require('../package.json');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), '플래너 upgrade '));
  const handles = [];
  t.after(() => {
    // Windows cannot remove a database while a fixture still holds it open.
    for (const db of handles) if (db.open) db.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const file = (...parts) => path.join(root, ...parts);
  fs.mkdirSync(file('data'));
  const open = () => {
    const db = new Database(file('data/planner.db'));
    handles.push(db);
    return db;
  };
  function boot(expected = 0) {
    const r = spawnSync(process.execPath, [require.resolve('../src/db')], {
      env: { ...process.env, ALETHEIA_HOME: root, ALETHEIA_TEST_MEMORY: '0' },
      encoding: 'utf8',
    });
    assert.equal(r.status, expected, r.stdout + r.stderr);
    return r.stderr;
  }
  return { root, file, open, boot };
}

test('upgrade preserves legacy WAL reports, creates a verified restorable backup and assigns old tasks to an unconnected inbox once', (t) => {
  const { root, file, open, boot } = fixture(t);
  const legacy = open();
  legacy.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE reports(id INTEGER PRIMARY KEY,report_date TEXT,body TEXT,created_at TEXT,updated_at TEXT);
    INSERT INTO reports VALUES(1,'2026-01-01','중요',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
    CREATE TABLE categories(id INTEGER PRIMARY KEY,name TEXT,description TEXT,color TEXT,created_at TEXT);
    INSERT INTO categories VALUES(1,'설계',NULL,NULL,CURRENT_TIMESTAMP);
    CREATE TABLE schedules(id INTEGER PRIMARY KEY,category_id INTEGER,title TEXT,description TEXT,
      planned_start TEXT,planned_end TEXT,actual_start TEXT,actual_end TEXT,status TEXT,created_at TEXT,updated_at TEXT);
    INSERT INTO schedules VALUES(1,1,'일정',NULL,'2026-01-01','2026-01-02',NULL,NULL,'pending',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);`);
  fs.mkdirSync(file('uploads'));
  fs.writeFileSync(file('uploads', '원본.txt'), 'hello');
  fs.mkdirSync(file('uploads', '시험 기록'));
  fs.writeFileSync(file('uploads', '시험 기록', '도면.txt'), 'nested');
  fs.writeFileSync(file('data/team_peers.csv'), 'old');
  const peer = new Database(file('data/team_peers.db'));
  peer.exec('CREATE TABLE peers(name); INSERT INTO peers VALUES(1)');
  peer.close();
  boot();
  legacy.close();
  const v = vault(root);
  const [item] = v.list().items;
  assert.equal(item.upgradeTo, version);
  v.verify(item.id);
  const saved = path.join(root, 'data/vault', item.id);
  const copy = new Database(path.join(saved, 'data/planner.db'), { readonly: true });
  assert.equal(copy.prepare('select body from reports').pluck().get(), '중요');
  assert.equal(
    copy.prepare("select count(*) from sqlite_master where name='app_release'").pluck().get(),
    0
  );
  copy.close();
  assert.equal(fs.readFileSync(path.join(saved, 'uploads/원본.txt'), 'utf8'), 'hello');
  let db = open();
  assert.equal(db.prepare('select body from reports').pluck().get(), '중요');
  assert.equal(
    db
      .prepare('select name from projects join project_tasks on project=id where schedule=1')
      .pluck()
      .get(),
    '기본 개인 프로젝트'
  );
  for (const table of ['local_schedules', 'device_shares'])
    assert.equal(
      db
        .prepare('select count(*) from ' + table)
        .pluck()
        .get(),
      0
    );
  db.exec('DELETE FROM projects');
  db.close();
  boot();
  db = open();
  assert.equal(db.prepare('select count(*) from projects').pluck().get(), 0);
  db.close();
  assert.equal(v.list().items.length, 1);
  fs.writeFileSync(file('uploads/원본.txt'), 'new');
  v.stage(item.id);
  fs.unlinkSync(file('uploads', '시험 기록', '도면.txt'));
  v.apply();
  assert.equal(fs.readFileSync(file('uploads', '시험 기록', '도면.txt'), 'utf8'), 'nested');
  assert.equal(fs.readFileSync(file('uploads/원본.txt'), 'utf8'), 'hello');
  boot();
});

test('existing memberships and permissions survive upgrades, even with a name collision', (t) => {
  const { open, boot } = fixture(t);
  boot();
  const db = open();
  db.exec(`DELETE FROM schema_migrations WHERE name IN ('private_inbox_v1','private_collab_v1');
    INSERT INTO collab_links(url) VALUES('https://example.org/old');
    DROP TABLE app_release;
    INSERT INTO categories(name) VALUES('테스트');
    INSERT INTO schedules(category_id,title,planned_start,planned_end) VALUES
      (1,'공유','2026-01-01','2026-01-02'),(1,'개인','2026-01-01','2026-01-02'),(1,'미분류','2026-01-01','2026-01-02');
    INSERT INTO projects(uid,name,alias) VALUES('uid','기본 개인 프로젝트','나');
    INSERT INTO project_tasks VALUES(1,1);
    INSERT INTO local_schedules VALUES(2,1);
    INSERT INTO devices VALUES('id','key','127.0.0.1','team','approved',0);
    INSERT INTO device_shares VALUES('s',1,'id','A');`);
  db.close();
  boot();
  const next = open();
  assert.deepEqual(next.prepare('SELECT * FROM local_schedules').all(), []);
  assert.deepEqual(next.prepare('SELECT * FROM local_collab_links').raw().all(), [[1, 2]]);
  assert.deepEqual(next.prepare('SELECT * FROM project_tasks ORDER BY schedule').raw().all(), [
    [1, 1],
    [1, 2],
    [2, 3],
  ]);
  assert.deepEqual(next.prepare('SELECT project FROM device_shares').pluck().all(), [1]);
  next.close();
});

test('backup failure, lost rows, foreign key errors and downgrades leave the original intact', (t) => {
  const { open, file, boot } = fixture(t);
  boot();
  const db = open();
  db.exec(
    "UPDATE app_release SET version='0.2.0'; INSERT INTO categories(name) VALUES('original')"
  );
  db.close();
  fs.writeFileSync(file('data/vault'), 'blocked');
  assert.match(boot(1), /업데이트를 중단/);
  fs.unlinkSync(file('data/vault'));
  for (const [sql, pattern] of [
    ['DELETE FROM categories', /건수 불일치/],
    ['PRAGMA defer_foreign_keys=ON; INSERT INTO local_schedules VALUES(99,99)', /무결성 검사 실패/],
  ]) {
    const d = open();
    assert.throws(
      () => require('../src/upgrade')(d, () => d.exec('CREATE TABLE scratch(n);' + sql)),
      pattern
    );
    const check = open();
    assert.equal(check.prepare('SELECT version FROM app_release').pluck().get(), '0.2.0');
    assert.equal(check.prepare('SELECT name FROM categories').pluck().get(), 'original');
    assert.equal(
      check.prepare("SELECT count(*) FROM sqlite_master WHERE name='scratch'").pluck().get(),
      0
    );
    check.close();
  }
  const newer = open();
  newer.exec("UPDATE app_release SET version='99.0.0'");
  newer.close();
  assert.match(boot(1), /최신 앱/);
});

test('0.2.2 recovers only orphan collaboration links once, preserving hidden rows and scopes', (t) => {
  const { open, boot } = fixture(t);
  boot();
  const db = open();
  db.exec(`UPDATE app_release SET version='0.2.2';
    DELETE FROM schema_migrations WHERE name='private_collab_v1';
    INSERT INTO projects(uid,name,alias) VALUES('one','기존 업무','가'),('two','기본 개인 프로젝트','나');
    INSERT INTO categories(name) VALUES('사용 중'),('빈 분류'),('직접 배정');
    INSERT INTO schedules(category_id,title,planned_start,planned_end) VALUES(1,'업무','2026-01-01','2026-01-02');
    INSERT INTO local_schedules VALUES(1,1);
    INSERT INTO local_categories VALUES(3,1);
    INSERT INTO collab_links(url,title,category_id,hidden) VALUES
      ('https://example.org/1','미분류',NULL,0),('https://example.org/2','숨김',2,1),
      ('https://example.org/3','일정',1,0),('https://example.org/4','직접',NULL,0),
      ('https://example.org/5','분류',3,0);
    INSERT INTO local_collab_links VALUES(4,1);`);
  db.close();
  boot();
  const next = open();
  assert.deepEqual(next.prepare('SELECT * FROM local_collab_links ORDER BY item').raw().all(), [
    [1, 2],
    [2, 2],
    [4, 1],
  ]);
  assert.deepEqual(next.prepare('SELECT * FROM collab_membership ORDER BY item').raw().all(), [
    [1, 2],
    [2, 2],
    [3, 1],
    [4, 1],
    [5, 1],
  ]);
  assert.equal(next.prepare('SELECT title FROM collab_links WHERE hidden=1').pluck().get(), '숨김');
  assert.equal(next.prepare('SELECT count(*) FROM device_shares').pluck().get(), 0);
  next.exec("DELETE FROM local_collab_links WHERE item=1; UPDATE app_release SET version='0.2.2'");
  next.close();
  boot();
  const again = open();
  assert.equal(again.prepare('SELECT count(*) FROM local_collab_links').pluck().get(), 2);
  again.close();
});

test('links follow a single renamed project and stay separate when several projects are ambiguous', (t) => {
  for (const n of [0, 1, 2]) {
    const { open, boot } = fixture(t);
    boot();
    const db = open();
    db.exec(`UPDATE app_release SET version='0.2.2';
      DELETE FROM schema_migrations WHERE name='private_collab_v1';
      INSERT INTO collab_links(url) VALUES('https://example.org');`);
    for (let i = 1; i <= n; i++)
      db.prepare("INSERT INTO projects(uid,name,alias) VALUES(?,?,'나')").run(
        String(i),
        '업무' + i
      );
    db.close();
    boot();
    const next = open();
    assert.equal(
      next.prepare('SELECT name FROM projects JOIN local_collab_links ON project=id').pluck().get(),
      n === 1 ? '업무1' : '기본 개인 프로젝트'
    );
    next.close();
  }
});

test('0.2.6 feeds and grants become distinct roster entries once, with unchanged sharing scopes', (t) => {
  const { open, boot, root } = fixture(t);
  boot();
  const db = open();
  db.exec(`DROP TRIGGER roster_receive;
    DROP TRIGGER roster_unsubscribe;
    DROP TRIGGER roster_share;
    DROP TABLE project_replies;
    DROP TABLE project_invitations;
    ALTER TABLE project_sources DROP COLUMN person;
    DROP TABLE project_roster;
    UPDATE app_release SET version='0.2.6';
    INSERT INTO projects(uid,name,alias) VALUES('p1','A','me'),('p2','B','me');
    INSERT INTO devices VALUES('d1','k1','127.0.0.1','same','approved',0),('d2','k2','127.0.0.1','same','approved',0);
    INSERT INTO device_shares VALUES('g1',1,'d1','A'),('g2',2,'d1','B');
    INSERT INTO project_collaboration VALUES('g1');
    INSERT INTO project_sources(project,uid,alias,code,cache,updated) VALUES
      (1,'s1','design','d1','[]',1),(1,'s2','test','d1','[]',1),(1,'s3','third','d2','[]',1),
      (2,'s4','former','','[]',1);`);
  db.close();
  boot();
  boot();
  const migrated = open();
  assert.equal(migrated.prepare('SELECT COUNT(*) FROM project_roster').pluck().get(), 4);
  assert.equal(
    migrated.prepare('SELECT COUNT(*) FROM project_sources WHERE person IS NULL').pluck().get(),
    0
  );
  assert.equal(
    migrated
      .prepare("SELECT count(DISTINCT person) FROM project_sources WHERE code='d1'")
      .pluck()
      .get(),
    1
  );
  assert.deepEqual(migrated.prepare('SELECT grant_id FROM project_collaboration').pluck().all(), [
    'g1',
  ]);
  assert.equal(migrated.prepare('SELECT count(*) FROM device_shares').pluck().get(), 2);
  assert.equal(migrated.prepare('SELECT count(*) FROM project_invitations').pluck().get(), 0);
  assert.deepEqual(migrated.pragma('foreign_key_check'), []);
  migrated.close();
  assert.equal(vault(root).list().items.length, 1);
});

test('0.2.11 converts previous private tasks in place, without widening frozen projects', (t) => {
  const { open, boot } = fixture(t);
  boot();
  const before = open();
  before.exec(`UPDATE app_release SET version='0.2.11';
    INSERT INTO projects(uid,name,alias) VALUES('v','VnV','Linux'),('archived','Archive','Linux');
    INSERT INTO project_freezes VALUES(2,'2026-01-01','{}','{}');
    INSERT INTO categories(name) VALUES('시험'),('과거');
    INSERT INTO local_categories VALUES(1,1),(2,2);
    INSERT INTO schedules(category_id,title,planned_start,planned_end) VALUES
      (1,'기존 공개','2026-01-01','2026-01-02'),(1,'기존 비공개','2026-01-01','2026-01-02'),
      (2,'동결','2026-01-01','2026-01-02'),(1,'전체 보기','2026-01-01','2026-01-02');
    INSERT INTO project_tasks VALUES(1,1);
    INSERT INTO local_schedules VALUES(2,1),(3,2);
    INSERT INTO reports(report_date,body) VALUES('2026-01-01','이전 리포트');
    INSERT INTO report_schedules VALUES(1,2);
    INSERT INTO attachments(report_id,kind,path,display_name) VALUES(1,'upload','f','첨부.txt');`);
  before.close();
  boot();
  boot();
  const next = open();
  assert.deepEqual(next.prepare('SELECT * FROM local_schedules').raw().all(), [[3, 2]]);
  assert.deepEqual(next.prepare('SELECT * FROM project_tasks ORDER BY schedule').raw().all(), [
    [1, 1],
    [1, 2],
    [1, 4],
  ]);
  assert.deepEqual(
    next
      .prepare(
        `SELECT s.title,r.body,a.display_name FROM project_tasks t
     JOIN schedules s ON t.schedule=s.id JOIN report_schedules l ON l.schedule_id=s.id
     JOIN reports r ON l.report_id=r.id JOIN attachments a ON a.report_id=r.id WHERE t.project=1`
      )
      .raw()
      .all(),
    [['기존 비공개', '이전 리포트', '첨부.txt']]
  );
  assert.equal(next.prepare('SELECT rev FROM projects WHERE id=2').pluck().get(), 0);
  next.close();
});

test('adding invitation decisions preserves pending requests and keeps refusals after restart', (t) => {
  const { open, boot } = fixture(t);
  boot();
  const old = open();
  old.exec(`DROP TABLE project_declines;
    DROP TABLE declined_requests;
    INSERT INTO projects(uid,name,alias) VALUES('outgoing','업무','담당자');
    INSERT INTO devices VALUES('device','peer','127.0.0.1','팀원','approved',0);
    INSERT INTO device_shares VALUES('grant',1,'device','업무');
    INSERT INTO project_invitations VALUES('grant','pending');`);
  old.close();
  boot();
  const current = open();
  current.exec("INSERT INTO project_declines VALUES('device','incoming','declined')");
  current.close();
  boot();
  const next = open();
  assert.equal(next.prepare('SELECT token FROM project_invitations').pluck().get(), 'pending');
  assert.equal(next.prepare('SELECT token FROM project_declines').pluck().get(), 'declined');
  assert.deepEqual(next.pragma('foreign_key_check'), []);
  next.close();
});

test('0.2.16 splits shared categories and schedules, retaining reports, uploads, history and local edges', (t) => {
  const { root, open, boot } = fixture(t);
  boot();
  const db = open();
  // Reproduce the previous schema, including the auto-index on categories.name.
  const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE name='categories'").pluck().get();
  db.exec(`PRAGMA foreign_keys=OFF;
    PRAGMA legacy_alter_table=ON;
    DROP INDEX category_owner;
    DROP INDEX schedule_owner;
    DROP TABLE categories;
    ${ddl.replace(/name\s+TEXT NOT NULL/, 'name TEXT NOT NULL UNIQUE')};
    PRAGMA legacy_alter_table=OFF;
    PRAGMA foreign_keys=ON;
    UPDATE app_release SET version='0.2.16';
    INSERT INTO projects(uid,name,alias) VALUES('a','VnV','나'),('b','Lab','나');
    INSERT INTO categories(name,color) VALUES('시험','#445566');
    INSERT INTO categories(id,name) VALUES(20,'삭제됨');
    DELETE FROM categories WHERE id=20;
    INSERT INTO local_categories VALUES(1,1);
    INSERT INTO schedules(category_id,title,planned_start,planned_end) VALUES
      (1,'공통','2026-01-01','2026-01-02'),(1,'A','2026-01-01','2026-01-02'),
      (1,'B','2026-01-01','2026-01-02'),(1,'미지정','2026-01-01','2026-01-02');
    INSERT INTO project_tasks VALUES(1,1),(2,1),(1,2),(2,3);
    INSERT INTO work_info VALUES(1,'나',3,NULL,0);
    INSERT INTO schedule_history(schedule_id,source,changes) VALUES(1,'edit','{}');
    UPDATE schedule_tracking SET performed_start='2026-01-02' WHERE schedule_id=1;
    INSERT INTO dependencies(pred_type,pred_id,succ_type,succ_id,link_type) VALUES
      ('schedule',1,'schedule',2,'strong'),('schedule',1,'schedule',3,'strong'),
      ('schedule',2,'schedule',3,'strong');
    INSERT INTO reports(report_date,body) VALUES('2026-01-01','기존'),('2026-01-01','비공개 혼합'),('2026-01-01','태그만');
    INSERT INTO report_categories VALUES(1,1),(3,1);
    INSERT INTO report_schedules VALUES(1,1),(2,1),(2,2),(2,3);
    INSERT INTO attachments(report_id,kind,path,display_name) VALUES(1,'upload','test','테스트');
    INSERT INTO report_comments(report_id,author,body) VALUES(1,'나','댓글');
    INSERT INTO collab_links(url,title,category_id) VALUES('https://example.org','기록',1);`);
  db.close();
  boot();
  boot();
  const next = open();
  assert.equal(vault(root).list().items.length, 1);
  const rows = (q) => next.prepare(q).raw().all();
  assert.deepEqual(
    rows(
      `SELECT c.id,l.project,c.name,c.color FROM categories c LEFT JOIN local_categories l ON l.item=c.id ORDER BY c.id`
    ),
    [
      [1, 1, '시험', '#445566'],
      [21, 2, '시험', '#445566'],
      [22, null, '시험', '#445566'],
    ]
  );
  assert.deepEqual(rows('SELECT id,category_id FROM schedules ORDER BY id'), [
    [1, 1],
    [2, 1],
    [3, 21],
    [4, 22],
    [5, 21],
  ]);
  assert.deepEqual(rows('SELECT pred_id,succ_id FROM dependencies ORDER BY id'), [
    [1, 2],
    [5, 3],
  ]);
  assert.deepEqual(rows('SELECT pred_id,succ_id FROM archived_project_dependencies'), [[2, 3]]);
  assert.deepEqual(
    rows(`SELECT t.project,s.id,rc.category_id,r.body,a.display_name,c.body,h.source,w.hours,b.performed_start
    FROM project_tasks t JOIN schedules s ON s.id=t.schedule JOIN report_schedules rs ON rs.schedule_id=s.id
    JOIN reports r ON r.id=rs.report_id JOIN report_categories rc ON rc.report_id=r.id
    JOIN attachments a ON a.report_id=r.id JOIN report_comments c ON c.report_id=r.id
    JOIN schedule_history h ON h.schedule_id=s.id JOIN work_info w ON w.schedule_id=s.id
    JOIN schedule_tracking b ON b.schedule_id=s.id ORDER BY t.project`),
    [
      [1, 1, 1, '기존', '테스트', '댓글', 'edit', 3, '2026-01-02'],
      [2, 5, 21, '기존', '테스트', '댓글', 'edit', 3, '2026-01-02'],
    ]
  );
  assert.deepEqual(rows('SELECT id FROM reports WHERE exclude_from_team=1 ORDER BY id'), [
    [2],
    [3],
  ]);
  assert.deepEqual(rows('SELECT project FROM collab_membership ORDER BY project'), [[1], [2]]);
  assert.deepEqual(rows('SELECT * FROM shared_collab_links'), []);
  assert.throws(() => next.exec('INSERT INTO project_tasks VALUES(1,5)'), /UNIQUE/);
  assert.throws(() => next.exec('INSERT INTO local_categories VALUES(21,1)'), /UNIQUE/);
  next.exec('DELETE FROM categories WHERE id=1');
  assert.deepEqual(rows('SELECT schedule FROM project_tasks WHERE project=2 ORDER BY schedule'), [
    [3],
    [5],
  ]);
  assert.deepEqual(
    rows('SELECT report_id FROM report_schedules WHERE schedule_id=5 ORDER BY report_id'),
    [[2], [4]]
  );
  assert.deepEqual(next.pragma('foreign_key_check'), []);
});
