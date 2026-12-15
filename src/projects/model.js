const db = require('../db');
const { hex } = require('./transport');
const { requiredStart, diffDays } = require('../engine/scheduler');
const { add } = require('../work/calendar');
const impact = require('../engine/impact');
const { createHash } = require('node:crypto');

db.exec(`CREATE TABLE IF NOT EXISTS projects(
 id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT UNIQUE NOT NULL, name TEXT NOT NULL UNIQUE, alias TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS project_tasks(
 project INTEGER REFERENCES projects ON DELETE CASCADE, schedule INTEGER REFERENCES schedules ON DELETE CASCADE,
 PRIMARY KEY(project,schedule));
CREATE TABLE IF NOT EXISTS project_sources(
 id INTEGER PRIMARY KEY AUTOINCREMENT,project INTEGER NOT NULL REFERENCES projects ON DELETE CASCADE,
 uid TEXT NOT NULL,alias TEXT NOT NULL,code TEXT NOT NULL,cache TEXT NOT NULL,updated INTEGER NOT NULL,
 UNIQUE(project,uid));
CREATE TABLE IF NOT EXISTS project_edges(
 id INTEGER PRIMARY KEY AUTOINCREMENT,peer INTEGER NOT NULL REFERENCES project_sources ON DELETE CASCADE,
 remote INTEGER NOT NULL,local INTEGER NOT NULL REFERENCES schedules ON DELETE CASCADE,
 relation TEXT NOT NULL,lag_days INTEGER NOT NULL,kept TEXT, UNIQUE(peer,remote,local));
CREATE TABLE IF NOT EXISTS devices(
 id TEXT PRIMARY KEY, public_key TEXT UNIQUE NOT NULL, ip TEXT NOT NULL, label TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('incoming','waiting','approved')), expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS device_shares(
 id TEXT PRIMARY KEY, project INTEGER NOT NULL REFERENCES projects ON DELETE CASCADE,
 device TEXT NOT NULL REFERENCES devices ON DELETE CASCADE, title TEXT NOT NULL, UNIQUE(project,device));
CREATE TRIGGER IF NOT EXISTS share_created AFTER INSERT ON device_shares
 BEGIN UPDATE projects SET rev=rev+1 WHERE id=NEW.project; END;
CREATE TRIGGER IF NOT EXISTS share_removed AFTER DELETE ON device_shares
 BEGIN UPDATE projects SET rev=rev+1 WHERE id=OLD.project; END;
-- Retire bearer credentials. Preserve local snapshots and advisory links.
DROP TABLE IF EXISTS project_grants;
UPDATE project_sources SET code='' WHERE code LIKE 'AL1:%';`);
require('./home');
function check(ok, reason = '입력 내용을 확인하세요.') {
  if (!ok) throw Error(reason);
}
function name(s) {
  check(typeof s === 'string' && s.trim().length > 0 && s.length <= 50, '이름은 1~50자로 입력하세요.');
  return s.trim();
}
function project(id) {
  check(Number.isSafeInteger(id));
  const result = db.prepare('SELECT * FROM projects WHERE id=?').get(id);
  check(result, '프로젝트를 찾을 수 없습니다.');
  return result;
}
function save({ id, title, alias, ids, rev, privateIds = [] }) {
  return db.transaction(() => {
    const label = name(title),
      owner = name(alias);
    check(
      Array.isArray(ids) &&
        ids.length <= 2000 &&
        ids.every(Number.isSafeInteger) &&
        new Set(ids).size === ids.length
    );
    if (id) {
      check(project(id).rev === rev, '다른 화면에서 공유 범위가 바뀌었습니다. 새로고침하세요.');
      db.prepare('UPDATE projects SET name=?,alias=?,rev=rev+1 WHERE id=?').run(label, owner, id);
    } else
      id = db
        .prepare('INSERT INTO projects(uid,name,alias) VALUES(?,?,?)')
        .run(hex(16), label, owner).lastInsertRowid;
    db.prepare('DELETE FROM project_tasks WHERE project=?').run(id);
    const put = db.prepare('INSERT INTO project_tasks VALUES(?,?)');
    for (const sid of ids) put.run(id, sid);
    check(
      Array.isArray(privateIds) && privateIds.every(Number.isSafeInteger) && privateIds.length <= 2000
    );
    db.prepare('DELETE FROM local_schedules WHERE project=?').run(id);
    const hidden = db.prepare('INSERT INTO local_schedules VALUES(?,?)');
    const selected = new Set(ids);
    for (const sid of privateIds) if (!selected.has(sid)) hidden.run(sid, id);
    return { id };
  })();
}
// A project's public data always comes from the local schedules table, never
// from the imported or cached rows visible on this machine.
function own(id, privateOnly = false) {
  const p = project(id);
  const rows = db
    .prepare(
      `SELECT s.id,substr(s.title,1,500) title,s.status,s.planned_start,s.planned_end,
 coalesce(s.actual_start,s.planned_start) actual_start,coalesce(s.actual_end,s.planned_end) actual_end
 FROM ${privateOnly ? 'local_schedules' : 'project_tasks'} t JOIN schedules s ON s.id=t.${privateOnly ? 'item' : 'schedule'} WHERE t.project=? ORDER BY s.id`
    )
    .all(id);
  return { source: p.uid, alias: p.alias, rows };
}
function share({ id, device, rev }) {
  const p = project(id);
  check(p.rev === rev && own(id).rows.length, '저장된 공개 범위를 다시 확인하세요.');
  check(
    typeof device === 'string' &&
      db.prepare("SELECT 1 FROM devices WHERE id=? AND state='approved'").get(device),
    '승인한 기기를 선택하세요.'
  );
  db.prepare('INSERT INTO device_shares VALUES(?,?,?,?)').run(hex(16), id, device, p.name);
}
function offers(device) {
  return db
    .prepare(
      'SELECT p.uid source,g.title FROM device_shares g JOIN projects p ON g.project=p.id WHERE device=?'
    )
    .all(device);
}
function publish(device, uid) {
  const grant = db
    .prepare(
      'SELECT g.project FROM device_shares g JOIN projects p ON g.project=p.id WHERE g.device=? AND p.uid=?'
    )
    .get(device, uid);
  return grant ? own(grant.project) : null;
}
const peers = () => db.prepare('SELECT * FROM project_sources').all();
const source = (id) => db.prepare('SELECT * FROM project_sources WHERE id=?').get(id);
const live = new Map();
function connect(id, code, data) {
  project(id);
  check(
    !db.prepare('SELECT 1 FROM projects WHERE uid=?').get(data.source),
    '내 프로젝트 코드는 연결할 수 없습니다.'
  );
  const prior = db
    .prepare('SELECT id,code FROM project_sources WHERE project=? AND uid=?')
    .get(id, data.source);
  if (prior) {
    check(
      prior.code === code,
      '같은 프로젝트의 이전 기록이 있습니다. 기존 수신을 해제하거나 새 프로젝트에 추가하세요.'
    );
    db.prepare('UPDATE project_sources SET code=?,alias=?,cache=?,updated=? WHERE id=?').run(
      code,
      data.alias,
      JSON.stringify(data.rows),
      Date.now(),
      prior.id
    );
  } else {
    db.prepare(
      'INSERT INTO project_sources(project,uid,alias,code,cache,updated) VALUES(?,?,?,?,?,?)'
    ).run(id, data.source, data.alias, code, JSON.stringify(data.rows), Date.now());
  }
  const peer = db
    .prepare('SELECT id,code FROM project_sources WHERE project=? AND uid=?')
    .get(id, data.source).id;
  live.set(peer, 'online');
  return peer;
}
function update(peer, data, error) {
  const current = source(peer.id);
  if (!current || current.code !== peer.code) return;
  if (error === 'withdrawn') {
    db.prepare("UPDATE project_sources SET cache='[]' WHERE id=?").run(peer.id);
    live.set(peer.id, 'withdrawn');
  } else if (!data || peer.uid !== data.source) {
    live.set(peer.id, 'offline');
  } else {
    db.prepare('UPDATE project_sources SET cache=?,alias=?,updated=? WHERE id=?').run(
      JSON.stringify(data.rows),
      data.alias,
      Date.now(),
      peer.id
    );
    live.set(peer.id, 'online');
  }
}
function status(p) {
  if (!p.code) return 'offline';
  const state = live.get(p.id) || 'offline';
  return state === 'online' && Date.now() - p.updated > 75000 ? 'offline' : state;
}
function link({ peer, remote, local, relation, lag }) {
  check(
    [peer, remote, local, lag].every(Number.isSafeInteger) &&
      lag >= 0 &&
      lag <= 3650 &&
      ['SS', 'FS', 'FF'].includes(relation)
  );
  const p = source(peer);
  check(
    p && status(p) === 'online' && JSON.parse(p.cache).some((r) => r.id === remote),
    '연결된 팀원의 현재 일정을 선택하세요.'
  );
  check(db.prepare('SELECT 1 FROM schedules WHERE id=?').get(local));
  // Local follow-up work does not have to be shared back.
  db.prepare('INSERT INTO project_edges(peer,remote,local,relation,lag_days) VALUES(?,?,?,?,?)').run(
    peer,
    remote,
    local,
    relation,
    lag
  );
}
const edges = () => db.prepare('SELECT * FROM project_edges').all();
const edge = (id) => db.prepare('SELECT * FROM project_edges WHERE id=?').get(id);
function proposal(e, p, remote) {
  const t = db
    .prepare(
      `SELECT s.*,t.performed_end,
 coalesce((SELECT max(id) FROM schedule_history WHERE schedule_id=s.id),0) history_version
 FROM schedules s JOIN schedule_tracking t ON t.schedule_id=s.id WHERE s.id=?`
    )
    .get(e.local);
  const { kept, ...item } = e;
  const base = { ...item, localTitle: t.title, localStart: t.actual_start, remoteTitle: remote?.title };
  if (status(p) !== 'online' || !remote) return { ...base, state: 'unavailable' };
  if (t.status === 'done' || t.performed_end) return { ...base, state: 'complete' };
  try {
    const start = requiredStart(e, remote.actual_start, remote.actual_end, t.actual_start, t.actual_end);
    if (!start || start <= t.actual_start) return { ...base, state: 'clear' };
    const end = add(start, diffDays(t.planned_start, t.planned_end));
    const move = {
      id: t.id,
      history_version: t.history_version,
      planned_start: start,
      planned_end: end,
    };
    const key = createHash('sha256')
      .update(JSON.stringify([item, move, remote, t.actual_start, t.actual_end]))
      .digest('hex');
    return {
      ...base,
      key,
      move,
      days: diffDays(t.actual_start, start),
      state: key === kept ? 'kept' : 'review',
    };
  } catch {
    return { ...base, state: 'invalid' };
  }
}
function decide({ id, key, action, version }) {
  const e = edge(id);
  check(e, '연결이 해제되었습니다.');
  const p = source(e.peer);
  const r = proposal(
    e,
    p,
    JSON.parse(p.cache).find((s) => s.id === e.remote)
  );
  check(r.key && r.key === key, '연결 상태나 일정이 변경되었습니다. 현황을 다시 확인하세요.');
  if (action === 'keep' || action === 'reopen') {
    db.prepare('UPDATE project_edges SET kept=? WHERE id=?').run(action === 'keep' ? key : null, id);
    return { ok: true };
  }
  check(r.state === 'review' && ['preview', 'apply'].includes(action));
  const result = impact.run({ moves: [r.move], version }, action === 'preview', true);
  check(!result.error, '일정이 변경되었습니다. 다시 검토하세요.');
  return result;
}
function disconnect(id) {
  db.prepare('DELETE FROM project_sources WHERE id=?').run(id);
  live.delete(id);
}
function list() {
  const sources = peers(),
    allEdges = edges();
  return db
    .prepare('SELECT id,name,alias,rev FROM projects ORDER BY id')
    .all()
    .map((p) => {
      const members = sources
        .filter((s) => s.project === p.id)
        .map((s) => {
          const rows = JSON.parse(s.cache),
            map = new Map(rows.map((r) => [r.id, r]));
          return {
            id: s.id,
            device: s.code,
            uid: s.uid,
            alias: s.alias,
            state: status(s),
            updated: s.updated,
            rows,
            links: allEdges.filter((e) => e.peer === s.id).map((e) => proposal(e, s, map.get(e.remote))),
          };
        });
      const grants = db
        .prepare(
          'SELECT g.id,d.label,g.device,g.title FROM device_shares g JOIN devices d ON d.id=g.device WHERE g.project=?'
        )
        .all(p.id);
      return { ...p, grants, members, privateRows: own(p.id, true).rows, rows: own(p.id).rows };
    });
}
module.exports = {
  check,
  project,
  save,
  own,
  publish,
  share,
  offers,
  peers,
  source,
  connect,
  update,
  link,
  edge,
  decide,
  list,
  disconnect,
};
