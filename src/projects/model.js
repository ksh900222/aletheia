const db = require('../db');
const { hex } = require('./transport');
const { requiredStart, diffDays } = require('../engine/scheduler');
const { add } = require('../work/calendar');
const impact = require('../engine/impact');
const { createHash } = require('node:crypto');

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
function frozen(id) {
  return db.prepare('SELECT captured FROM project_freezes WHERE project=?').pluck().get(id);
}
function snapshot(id) {
  const json = db.prepare('SELECT snapshot FROM project_freezes WHERE project=?').pluck().get(id);
  return json && JSON.parse(json);
}
// Polling and publishing must not deserialize reports and private link text.
function overview(id) {
  const json = db.prepare('SELECT overview FROM project_freezes WHERE project=?').pluck().get(id);
  return json && JSON.parse(json);
}
function editable(id) {
  const p = project(id);
  if (frozen(id)) throw Object.assign(Error('동결한 프로젝트는 읽기 전용입니다.'), { status: 423 });
  return p;
}
function save({ id, title, alias, ids, rev, privateIds }) {
  return db.transaction(() => {
    const label = name(title),
      owner = require('./personal').profile()?.name || name(alias);
    check(privateIds === undefined, '일정별 공개 설정이 없어졌습니다. 새로고침하세요.');
    if (id) {
      check(editable(id).rev === rev, '다른 화면에서 프로젝트가 바뀌었습니다. 새로고침하세요.');
      check(ids === undefined, '프로젝트 설정이 변경되었습니다. 새로고침하세요.');
      db.prepare('UPDATE projects SET name=?,alias=?,rev=rev+1 WHERE id=?').run(label, owner, id);
      db.prepare('UPDATE device_shares SET title=? WHERE project=?').run(label,id);
    } else
      id = db
        .prepare('INSERT INTO projects(uid,name,alias) VALUES(?,?,?)')
        .run(hex(16), label, owner).lastInsertRowid;
    // Editing project metadata must never reset existing memberships, even from a stale form.
    if (ids !== undefined) {
      check(Array.isArray(ids) && ids.every(Number.isSafeInteger) && new Set(ids).size === ids.length);
      const put = db.prepare('INSERT INTO project_tasks VALUES(?,?)');
      const available = db.prepare(`SELECT 1 FROM schedules s WHERE s.id=?
        AND NOT EXISTS(SELECT 1 FROM local_categories WHERE item=s.category_id)
        AND NOT EXISTS(SELECT 1 FROM project_tasks WHERE schedule=s.id)
        AND NOT EXISTS(SELECT 1 FROM local_schedules WHERE item=s.id)`);
      for (const sid of ids) {
        check(available.get(sid), '다른 프로젝트에 속한 일정은 추가할 수 없습니다.');
        put.run(id, sid);
      }
      if (ids.length) require('./isolation').separate(db);
    }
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
function share({ id, device, rev, collaboration }) {
  const p = editable(id);
  check(p.rev === rev, '저장된 공개 범위를 다시 확인하세요.');
  check(
    typeof device === 'string' &&
      db.prepare("SELECT 1 FROM devices WHERE id=? AND state='approved'").get(device),
    '승인한 기기를 선택하세요.'
  );
  db.transaction(() => {
    const grant = hex(16);
    db.prepare('INSERT INTO device_shares VALUES(?,?,?,?)').run(grant, id, device, p.name);
    db.prepare(`DELETE FROM team_resume WHERE person IN
      (SELECT id FROM project_roster WHERE project=? AND device=?)`).run(id, device);
    if (collaboration === true) db.prepare('INSERT INTO project_collaboration VALUES(?)').run(grant);
  })();
}
function setCollaboration({ grant, enabled, rev }) {
  check(typeof grant === 'string' && typeof enabled === 'boolean');
  db.transaction(() => {
    const id = db.prepare('SELECT project FROM device_shares WHERE id=?').pluck().get(grant);
    const current = editable(id);
    if (enabled) check(current.rev === rev, '공유 설정을 다시 확인하세요.');
    if (enabled) db.prepare('INSERT OR IGNORE INTO project_collaboration VALUES(?)').run(grant);
    else db.prepare('DELETE FROM project_collaboration WHERE grant_id=?').run(grant);
    db.prepare('UPDATE projects SET rev=rev+1 WHERE id=?').run(id);
  })();
}
function offers(device, legacy = false) {
  const offers = db
    .prepare(
      `SELECT g.project,p.uid source,p.name title,g.id,i.token invite
    FROM device_shares g JOIN projects p ON g.project=p.id
    LEFT JOIN project_invitations i ON i.grant_id=g.id
    WHERE g.device=?`
    )
    .all(device);
  const replies = db.prepare('SELECT token FROM project_replies WHERE grant_id=?').pluck();
  const team = require('./team');
  return offers
    .filter((g) => g.invite || team.permitted(g.id))
    .map(({ project, id, source, title, invite }) => {
      const tokens = replies.all(id);
      return {
        source,
        title,
        ...team.metadata(project, id, legacy),
        ...(invite ? { invite } : {}),
        ...(tokens.length ? { replies: tokens } : {}),
      };
    });
}
function roster(project) {
  return db
    .prepare(
      `SELECT r.id,r.label,r.device,i.token IS NOT NULL AS pending,
    (d.grant_id IS NOT NULL OR x.person IS NOT NULL) AS declined, m.pub IS NOT NULL AS participating,
    b.pub IS NOT NULL AS stopped
    FROM project_roster r LEFT JOIN device_shares g ON g.project=r.project AND g.device=r.device
    LEFT JOIN project_invitations i ON i.grant_id=g.id
    LEFT JOIN team_members m ON m.project=r.project AND m.device=r.device
    LEFT JOIN team_declined x ON x.person=r.id
    LEFT JOIN devices v ON v.id=r.device
    LEFT JOIN team_stops b ON b.project=r.project AND b.pub=v.public_key
    LEFT JOIN declined_requests d ON d.grant_id=g.id WHERE r.project=? ORDER BY r.id`
    )
    .all(project);
}
function publish(device, uid, acceptingGrant) {
  const grant = db
    .prepare(
      'SELECT g.id,g.project FROM device_shares g JOIN projects p ON g.project=p.id WHERE g.device=? AND p.uid=?'
    )
    .get(device, uid);
  if (!grant || (grant.id !== acceptingGrant && !require('./team').permitted(grant.id))) return null;
  const saved = overview(grant.project);
  return saved ? { source: uid, alias: saved.alias, rows: saved.rows } : own(grant.project);
}
const peers = () => db.prepare('SELECT * FROM project_sources').all();
const source = (id) => db.prepare('SELECT * FROM project_sources WHERE id=?').get(id);
const live = new Map();
function connect(id, code, data) {
  editable(id);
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
  if (!current || current.code !== peer.code || current.uid !== peer.uid ||
      current.project !== peer.project || frozen(current.project)) return;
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
function ownsFollowUp(project, schedule) {
  return require('./home').projectOf('schedule', schedule) === project;
}
function link({ peer, remote, local, relation, lag }) {
  check(
    [peer, remote, local, lag].every(Number.isSafeInteger) &&
      lag >= 0 &&
      lag <= 3650 &&
      ['SS', 'FS', 'FF'].includes(relation)
  );
  const p = source(peer);
  if (p) editable(p.project);
  check(
    p && status(p) === 'online' && JSON.parse(p.cache).some((r) => r.id === remote),
    '연결된 팀원의 현재 일정을 선택하세요.'
  );
  check(ownsFollowUp(p.project, local), '같은 프로젝트의 내 후속 업무를 선택하세요.');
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
  // Keep legacy cross-project edges removable, but never propose or apply them.
  if (!ownsFollowUp(p.project, e.local))
    return { id: e.id, relation: e.relation, lag_days: e.lag_days, remoteTitle: remote?.title,
      localTitle: '다른 프로젝트의 업무', state: 'outside' };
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
  editable(p.project);
  check(ownsFollowUp(p.project, e.local), '다른 프로젝트의 후속 업무는 변경할 수 없습니다.');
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
  const result = impact.run(
    { moves: [r.move], version }, action === 'preview', true, require('./home').scope(p.project)
  );
  check(!result.error, '일정이 변경되었습니다. 다시 검토하세요.');
  return result;
}
function disconnect(id) {
  const p = source(id);
  if (p) editable(p.project);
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
      const saved = overview(p.id);
      const members = saved
        ? saved.members.map((m) => ({ ...m, state: 'frozen', links: [] }))
        : sources
            .filter((s) => s.project === p.id)
            .map((s) => {
              const rows = JSON.parse(s.cache),
                map = new Map(rows.map((r) => [r.id, r]));
              return {
                id: s.id,
                device: s.code,
                person: s.person,
                uid: s.uid,
                alias: s.alias,
                state: status(s),
                updated: s.updated,
                rows,
                links: allEdges
                  .filter((e) => e.peer === s.id)
                  .map((e) => proposal(e, s, map.get(e.remote))),
              };
            });
      const grants = db
        .prepare(
          'SELECT g.id,d.label,g.device,g.title,EXISTS(SELECT 1 FROM project_collaboration WHERE grant_id=g.id) collaboration FROM device_shares g JOIN devices d ON d.id=g.device WHERE g.project=?'
        )
        .all(p.id);
      for (const g of grants) {
        g.companyUntil = require('./handoff').expiry(g.id);
        const team = require('./team');
        const relation = team.relation(p.id, g);
        if (relation) g.team = relation;
        if (!team.permitted(g.id)) g.paused = true;
      }
      if (saved)
        return {
          ...p,
          grants,
          members,
          frozenAt: saved.captured,
          teamSize: saved.teamSize,
          privateRows: saved.privateRows,
          rows: saved.rows,
        };
      return {
        ...p,
        team: require('./team').role(p.id),
        roster: roster(p.id),
        grants,
        members,
        privateRows: own(p.id, true).rows,
        rows: own(p.id).rows,
      };
    });
}
module.exports = {
  check,
  project,
  editable,
  frozen,
  snapshot,
  save,
  own,
  publish,
  share,
  setCollaboration,
  offers,
  roster,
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
