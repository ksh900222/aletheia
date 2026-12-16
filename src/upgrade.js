'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { version } = require('../package.json');
const vault = require('./work/vault');

function checkVersion(previous) {
  if (!/^\d+\.\d+\.\d+$/.test(previous)) throw Error('알 수 없는 DB 버전');
  const current = version.split('.').map(Number);
  for (const [i, n] of previous.split('.').map(Number).entries()) {
    if (n < current[i]) return;
    if (n > current[i]) throw Error(`더 최신 앱(${previous})에서 사용한 DB입니다.`);
  }
}

// BEGIN IMMEDIATE on the main connection keeps other writers out. VACUUM INTO
// needs a separate connection, which sees the last committed snapshot including WAL.
function backup(db) {
  const base = path.dirname(path.dirname(db.name));
  const peerFile = path.join(base, 'data', 'team_peers.db');
  const open = (file) => new Database(file, { readonly: true, fileMustExist: true });
  const planner = open(db.name);
  let peer;
  try {
    if (fs.existsSync(peerFile)) peer = open(peerFile);
    const { id } = vault(base).create(planner, peer, { upgradeTo: version });
    console.log('[upgrade] verified backup', id);
  } finally {
    peer?.close();
    planner.close();
  }
}

function counts(db, tables) {
  const result = new Map();
  for (const name of tables) {
    // AL1 secrets are deliberately revoked by the new sharing model.
    if (name === 'project_grants') continue;
    const sql = 'SELECT count(*) FROM "' + name.replaceAll('"', '""') + '"';
    result.set(name, db.prepare(sql).pluck().get());
  }
  return result;
}

function createPrivateProject(db) {
  let label = '기본 개인 프로젝트';
  const used = db.prepare('SELECT 1 FROM projects WHERE name=?');
  for (let i = 2; used.get(label); i++) label = '기본 개인 프로젝트 (' + i + ')';
  const { lastInsertRowid: id } = db
    .prepare("INSERT INTO projects(uid,name,alias) VALUES(lower(hex(randomblob(16))),?,'나')")
    .run(label);
  return id;
}

function privateProject(db) {
  let id;
  const marker = 'private_inbox_v1';
  if (db.prepare('SELECT 1 FROM schema_migrations WHERE name=?').get(marker)) return;
  db.exec('CREATE INDEX IF NOT EXISTS project_tasks_schedule ON project_tasks(schedule)');
  const unassigned = `SELECT s.id FROM schedules s
    WHERE NOT EXISTS (SELECT 1 FROM local_schedules WHERE item=s.id)
      AND NOT EXISTS (SELECT 1 FROM project_tasks WHERE schedule=s.id)`;
  if (db.prepare(unassigned + ' LIMIT 1').get()) {
    id = createPrivateProject(db);
    db.prepare('INSERT INTO local_schedules(item,project) SELECT id,? FROM (' + unassigned + ')').run(
      id
    );
    if (
      db.prepare(unassigned + ' LIMIT 1').get() ||
      db.prepare('SELECT 1 FROM project_tasks WHERE project=?').get(id) ||
      db.prepare('SELECT 1 FROM device_shares WHERE project=?').get(id)
    )
      throw Error('개인 프로젝트 비공개 배정 검증 실패');
  }
  db.prepare('INSERT INTO schema_migrations(name) VALUES(?)').run(marker);
  return id;
}

// 0.2.1 and 0.2.2 already recorded private_inbox_v1 without migrating links.
// Keep hidden rows hidden, and leave explicit and category-derived scopes intact.
function recoverCollaboration(db, created) {
  const marker = 'private_collab_v1';
  if (db.prepare('SELECT 1 FROM schema_migrations WHERE name=?').get(marker)) return;
  const missing = 'SELECT id FROM collab_links EXCEPT SELECT item FROM collab_membership';
  const pending = db.prepare(missing).pluck().all();
  if (pending.length) {
    const projects = db.prepare('SELECT id,name FROM projects ORDER BY id').all();
    const defaults = projects.filter((p) => /^기본 개인 프로젝트(?: \(\d+\))?$/.test(p.name));
    const existing = projects.length === 1 ? projects[0] : defaults.length === 1 ? defaults[0] : null;
    const project = created ?? existing?.id ?? createPrivateProject(db);
    const put = db.prepare('INSERT INTO local_collab_links(item,project) VALUES(?,?)');
    for (const item of pending) put.run(item, project);
    if (db.prepare(missing).get()) throw Error('공동작업 링크 배정 검증 실패');
  }
  db.prepare('INSERT INTO schema_migrations(name) VALUES(?)').run(marker);
}

// Run after the old count checks and inside the same backup-protected transaction.
// Frozen snapshots must retain their original visibility and archived membership.
function unifySchedules(db) {
  const active = 'project NOT IN (SELECT project FROM project_freezes)';
  const pending = 'SELECT project,item FROM local_schedules WHERE ' + active;
  db.exec(`UPDATE projects SET rev=rev+1 WHERE id IN (SELECT project FROM local_schedules WHERE ${active});
    INSERT OR IGNORE INTO project_tasks(project,schedule) ${pending}`);
  if (db.prepare(pending + ' EXCEPT SELECT project,schedule FROM project_tasks').get())
    throw Error('프로젝트 일정 연결 검증 실패');
  db.exec('DELETE FROM local_schedules WHERE ' + active);
  // Schedules entered via All can have a project-owned category but no direct assignment.
  db.exec(`INSERT INTO project_tasks(project,schedule)
    WITH membership AS (
      SELECT item,project FROM local_categories
      UNION SELECT s.category_id,t.project FROM schedules s JOIN project_tasks t ON t.schedule=s.id
      UNION SELECT s.category_id,t.project FROM schedules s JOIN local_schedules t ON t.item=s.id
    )
    SELECT c.project,s.id FROM schedules s JOIN local_categories c ON c.item=s.category_id
    WHERE NOT EXISTS(SELECT 1 FROM project_tasks WHERE schedule=s.id)
      AND NOT EXISTS(SELECT 1 FROM local_schedules WHERE item=s.id)
      AND NOT EXISTS(SELECT 1 FROM membership m WHERE m.item=c.item AND m.project<>c.project)
      AND c.project NOT IN (SELECT project FROM project_freezes)`);
  if (db.pragma('foreign_key_check').length) throw Error('프로젝트 일정 무결성 검사 실패');
}

function verify(db, before) {
  const after = counts(db, before.keys());
  const canGrow = new Set([
    'schema_migrations',
    'projects',
    'local_schedules',
    'local_collab_links',
    'schedule_tracking',
    'work_journal',
  ]);
  for (const [table, n] of before) {
    const current = after.get(table);
    if (n !== current && !(canGrow.has(table) && current > n))
      throw Error(`${table} 건수 불일치 (${n} → ${current})`);
  }
  if (db.pragma('integrity_check', { simple: true }) !== 'ok' || db.pragma('foreign_key_check').length)
    throw Error('업데이트 후 DB 무결성 검사 실패');
}

module.exports = function upgrade(db, install) {
  let previous;
  const isolation = require('./projects/isolation');
  const rebuild = db.pragma('index_list(categories)').some(index => index.origin === 'u');
  try {
    // SQLite requires this pragma before BEGIN for a parent-table rebuild.
    if (rebuild) db.pragma('foreign_keys=OFF');
    db.transaction(() => {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .pluck()
        .all();
      if (tables.includes('app_release')) {
        previous = db.prepare('SELECT version FROM app_release WHERE singleton=1').pluck().get();
        checkVersion(previous);
      }
      const changed = previous !== version;
      if (changed && tables.length && !db.memory) backup(db);
      const before = changed ? counts(db, tables) : null;
      if (changed && rebuild) isolation.rebuildCategories(db);
      install();
      if (!changed) return;
      const inbox = privateProject(db);
      recoverCollaboration(db, inbox);
      db.exec(
        'CREATE TABLE IF NOT EXISTS app_release(singleton INTEGER PRIMARY KEY CHECK(singleton=1), version TEXT NOT NULL)'
      );
      db.prepare('INSERT OR REPLACE INTO app_release VALUES(1,?)').run(version);
      verify(db, before);
      unifySchedules(db);
      isolation.separate(db);
      console.log('[upgrade] verified', previous || 'initial', '→', version);
    }).immediate();
    if (rebuild) db.pragma('foreign_keys=ON');
  } catch (cause) {
    const error = new Error('DB 업데이트를 중단했습니다. ' + cause.message, { cause });
    // Only a known, older working release may be restarted automatically.
    if (previous && previous !== version && !db.inTransaction) {
      try {
        checkVersion(previous);
        error.previousRelease = previous;
      } catch {}
    }
    db.close();
    throw error;
  }
};
