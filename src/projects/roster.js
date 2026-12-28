// Membership is local to this project. Only a grant can publish records.
const db = require('../db');
const model = require('./model');
const teams = require('./team');
const { check } = model;
const { hex, validId } = require('./transport');
const grantFor = db.prepare('SELECT id FROM device_shares WHERE project=? AND device=?').pluck();
const personFor = db.prepare('SELECT id FROM project_roster WHERE project=? AND device=?').pluck();
const bump = db.prepare('UPDATE projects SET rev=rev+1 WHERE id=?');
const cancel = db.prepare('DELETE FROM project_invitations WHERE grant_id=?');
const pending = db
  .prepare(
    `SELECT g.project FROM project_invitations i
 JOIN device_shares g ON g.id=i.grant_id WHERE i.token=? AND g.device=?`
  )
  .pluck();
function current(id, rev) {
  check(model.editable(id).rev === rev, '구성원 또는 공개 범위가 변경됐습니다. 새로고침하세요.');
}
function add(id, device) {
  check(validId(device), '연결한 기기를 선택하세요.');
  db.prepare(
    `INSERT OR IGNORE INTO project_roster(project,device,label)
    SELECT ?,id,label FROM devices WHERE id=? AND state='approved'`
  ).run(id, device);
  check(personFor.get(id, device), '연결한 기기를 확인하세요.');
}
const cancelRequest = db.transaction(({ id, device, rev }) => {
  current(id, rev);
  check(
    validId(device) && cancel.run(grantFor.get(id, device) || '').changes,
    '진행 중인 요청이 없습니다.'
  );
  teams.cancel(grantFor.get(id, device));
  bump.run(id);
});
const clearDeclined = db.prepare('DELETE FROM declined_requests WHERE grant_id=?');
const existingSource = db.prepare(
  'SELECT 1 FROM project_sources WHERE project=? AND code=? AND uid=?'
);
function received(id, device, data, joined) {
  const prior = existingSource.get(id, device, data.source);
  const source = model.connect(id, device, data);
  const grant = grantFor.get(id, device) || '';
  clearDeclined.run(grant);
  db.prepare('DELETE FROM project_declines WHERE device=? AND source=?').run(device, data.source);
  teams.confirm(grant, source, joined, !prior);
  cancel.run(grant);
  return source;
}
function request(id, device, grant, team, automatic) {
  db.prepare('DELETE FROM team_declined WHERE person=?').run(personFor.get(id, device));
  const token = hex(16);
  if (team) teams.invite(id, grant, token, automatic);
  else
    check(
      !db.prepare('SELECT 1 FROM project_sources WHERE project=? AND code=?').get(id, device),
      '이미 수신 중인 팀원입니다.'
    );
  clearDeclined.run(grant);
  db.prepare('INSERT INTO project_invitations VALUES(?,?)').run(grant, token);
  bump.run(id);
}
function shareAll({ id, rev }) {
  return db.transaction(() => {
    current(id, rev);
    const members = model
      .roster(id)
      .filter((r) => r.device && !r.participating && !r.pending && !r.declined && !r.stopped);
    check(members.length, '초대할 구성원이 없습니다.');
    for (const { device } of members) {
      const existing = grantFor.get(id, device);
      if (!existing) model.share({ id, device, rev: model.project(id).rev, collaboration: true });
      request(id, device, grantFor.get(id, device), true, !existing);
    }
  })();
}
// A refusal needs no local project, alias or grant. Persist it before polling
// so an offline inviter will receive the decision when it next reconnects.
function declineInvite({ device, source, reply, title }) {
  const peer = require('./devices')
    .info()
    .devices.find((d) => d.id === device);
  check(
    validId(reply) &&
      peer?.state === 'approved' &&
      peer.offers.some((o) => o.source === source && o.invite === reply && o.title === title),
    '초대가 변경됐습니다. 다시 동기화하세요.'
  );
  db.prepare(
    `INSERT INTO project_declines(device,source,token) VALUES(?,?,?)
    ON CONFLICT(device,source) DO UPDATE SET token=excluded.token`
  ).run(device, source, reply);
}

// Only the addressed device can decline this exact, still-pending request.
// The sender's independent publication and existing feeds stay intact.
const collectDeclines = db.transaction((device, decisions) => {
  for (const decision of decisions) {
    if (!validId(decision?.source) || !validId(decision.token)) continue;
    const id = pending.get(decision.token, device);
    if (!id || model.frozen(id) || model.project(id).uid !== decision.source) continue;
    const grant = grantFor.get(id, device);
    cancel.run(grant);
    teams.cancel(grant);
    if (grantFor.get(id, device))
      db.prepare('INSERT OR IGNORE INTO declined_requests VALUES(?)').run(grant);
    else db.prepare('INSERT OR IGNORE INTO team_declined VALUES(?)').run(personFor.get(id, device));
    bump.run(id);
  }
});

// Resolve the invitation independently of the selected project. A same-name
// project may be reused only after its ID and revision were explicitly reviewed.
async function acceptInvite({ id, rev, device, source, reply, title, alias }) {
  const devices = require('./devices');
  const offer = devices
    .info()
    .devices.find((d) => d.id === device)
    ?.offers.find((o) => o.source === source && o.invite === reply);
  check(
    (reply === undefined || validId(reply)) && offer && offer.title === title,
    '초대가 변경됐습니다. 다시 동기화하세요.'
  );
  if (id != null) {
    current(id, rev);
    check(model.project(id).name === title, '초대받은 프로젝트와 이름이 다릅니다.');
  }
  const team = !!offer.team;
  const data = await devices.read(device, source, reply, team, title);
  const result = db.transaction(() => {
    if (id == null) {
      check(
        !db.prepare('SELECT 1 FROM projects WHERE name=?').get(title),
        '같은 이름의 프로젝트가 생겼습니다. 다시 확인하세요.'
      );
      id = model.save({ title, alias, ids: [] }).id;
      rev = model.project(id).rev;
    }
    current(id, rev);
    const scope = reply ? (grantFor.get(id, device) ? 'keep' : 'full') : 'none';
    apply({ id, rev, device, scope, reply, team, data });
    return { id };
  })();
  if (team) await devices.accepted(device, source, reply);
  return result;
}
async function configure({ id, rev, device, scope, source, invite, reply, team }) {
  current(id, rev);
  const automatic = scope === undefined && !source && invite === undefined && team === undefined;
  if (automatic) check(validId(device) && !personFor.get(id, device), '이미 등록된 구성원입니다.');
  scope ??= automatic ? 'full' : 'none';
  invite ??= automatic;
  team ??= automatic;
  check(
    typeof team === 'boolean' && (!team || ((invite || reply) && ['full', 'keep'].includes(scope)))
  );
  check(validId(device) && ['none', 'summary', 'full', 'keep'].includes(scope));
  check(typeof invite === 'boolean' && (!invite || (!source && scope !== 'none')));
  check(!reply || (validId(reply) && source && scope !== 'none'));
  const devices = require('./devices');
  let data;
  if (source) {
    check(validId(source));
    const expectedTitle = reply ? model.project(id).name : undefined;
    data = await devices.read(device, source, reply, team, expectedTitle);
  }
  const result = apply({ id, rev, device, scope, invite, reply, team, data });
  if (team && reply) await devices.accepted(device, source, reply);
  return result;
}
function apply({ id, rev, device, scope, invite, reply, team, data }) {
  return db.transaction(() => {
    // The member or grant might have been removed while the remote read ran.
    current(id, rev);
    // Another window may have declined while the peer was answering the read.
    if (reply)
      check(
        !db
          .prepare('SELECT 1 FROM project_declines WHERE device=? AND source=? AND token=?')
          .get(device, data.source, reply),
        '이미 거절한 요청입니다.'
      );
    add(id, device);
    const previous = grantFor.get(id, device);
    if (!previous && (scope === 'summary' || scope === 'full')) {
      model.share({ id, device, rev: model.project(id).rev, collaboration: scope === 'full' });
    }
    const grant = previous || grantFor.get(id, device);
    if (scope !== 'none') check(grant, '공유 설정을 다시 확인하세요.');
    // Reuse the existing grant so changing scope cannot orphan team links or replies.
    if (previous && !team && (scope === 'summary' || scope === 'full')) {
      const enabled = scope !== 'summary';
      const current = db.prepare('SELECT 1 FROM project_collaboration WHERE grant_id=?').get(grant);
      if (!!current !== enabled)
        model.setCollaboration({ grant, enabled, rev: model.project(id).rev });
    }
    if (invite) request(id, device, grant, team, !previous);
    if (data) {
      const prior = existingSource.get(id, device, data.source);
      const peer = received(id, device, data);
      if (reply) {
        check(
          !db.prepare('SELECT 1 FROM project_replies WHERE token=?').get(reply),
          '이미 수락한 요청입니다.'
        );
        db.prepare(
          `INSERT INTO project_replies(grant_id,source,token) VALUES(?,?,?)
          ON CONFLICT(source) DO UPDATE SET grant_id=excluded.grant_id,token=excluded.token`
        ).run(grant, peer, reply);
        if (team) teams.accept(id, device, grant, reply, peer, !previous, !prior, data.admission);
        bump.run(id);
      }
    }
    return { ok: true };
  })();
}
function leave({ id, rev }) {
  const outgoing = db.transaction(() => {
    current(id, rev);
    return teams.depart(id);
  })();
  return teams.notify(outgoing);
}
function remove({ id, person, rev }) {
  let outgoing;
  const grant = db.transaction(() => {
    current(id, rev);
    check(Number.isSafeInteger(person));
    const row = db
      .prepare('SELECT device FROM project_roster WHERE project=? AND id=?')
      .get(id, person);
    check(row, '프로젝트 구성원을 확인하세요.');
    const member = row.device && teams.active(id, row.device);
    if (member) {
      outgoing = teams.depart(id, member);
      return;
    }
    const grant = grantFor.get(id, row.device);
    if (grant) {
      teams.cancel(grant);
      db.prepare('DELETE FROM device_shares WHERE id=?').run(grant);
    }
    for (const s of db
      .prepare('SELECT id FROM project_sources WHERE project=? AND (person=? OR code=?)')
      .all(id, person, row.device))
      model.disconnect(s.id);
    db.prepare('DELETE FROM project_roster WHERE id=? AND project=?').run(person, id);
    return grant;
  })();
  if (outgoing) return teams.notify(outgoing);
  if (grant) require('./handoff').revoke(grant);
}
function confirms(device, uid, token) {
  return (
    validId(token) &&
    db
      .prepare('SELECT uid FROM projects WHERE id=?')
      .pluck()
      .get(pending.get(token, device) || -1) === uid
  );
}
// An invite is one use, tied to one approved device and grant. An offer with
// the same project name is never enough to subscribe. Only reads are added.
async function collectReplies(device, offers) {
  for (const offer of offers) {
    for (const token of offer.replies || []) {
      const id = pending.get(token, device);
      if (!id || model.frozen(id)) continue;
      try {
        const grant = grantFor.get(id, device);
        if (
          teams.host.get(grant) &&
          (offer.joined !== token || offer.group !== teams.admission(grant).gid)
        )
          continue;
        const data = await require('./devices').read(device, offer.source);
        if (pending.get(token, device) !== id || model.frozen(id)) continue;
        db.transaction(received)(id, device, data, offer.joined === token ? token : undefined);
      } catch {
        // Try again on the next authenticated poll if the invitation still exists.
      }
    }
  }
}
module.exports = {
  acceptInvite,
  declineInvite,
  collectDeclines,
  shareAll,
  configure,
  remove,
  leave,
  cancelRequest,
  collectReplies,
  confirms,
  received,
};
