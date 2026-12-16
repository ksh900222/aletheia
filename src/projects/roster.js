// Membership is local to this project. Only a grant can publish records.
const db = require('../db');
const model = require('./model');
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
function cancelRequest({ id, device, rev }) {
  current(id, rev);
  check(
    validId(device) && cancel.run(grantFor.get(id, device) || '').changes,
    '진행 중인 요청이 없습니다.'
  );
  bump.run(id);
}
function received(id, device, data) {
  const source = model.connect(id, device, data);
  cancel.run(grantFor.get(id, device) || '');
  return source;
}
async function configure({ id, rev, device, scope = 'none', source, invite = false, reply }) {
  current(id, rev);
  check(validId(device) && ['none', 'summary', 'full', 'keep'].includes(scope));
  check(typeof invite === 'boolean' && (!invite || (!source && scope !== 'none')));
  check(!reply || (validId(reply) && source && scope !== 'none'));
  const devices = require('./devices');
  let data;
  if (source) {
    check(validId(source));
    data = await devices.read(device, source, reply);
  }
  return db.transaction(() => {
    // The member or grant might have been removed while the remote read ran.
    current(id, rev);
    add(id, device);
    if (scope === 'summary' || scope === 'full') {
      model.share({ id, device, rev: model.project(id).rev, collaboration: scope === 'full' });
    }
    const grant = grantFor.get(id, device);
    if (scope !== 'none') check(grant, '공유 설정을 다시 확인하세요.');
    if (invite) {
      check(
        !db.prepare('SELECT 1 FROM project_sources WHERE project=? AND code=?').get(id, device),
        '이미 수신 중인 팀원입니다.'
      );
      db.prepare('INSERT INTO project_invitations VALUES(?,?)').run(grant, hex(16));
      bump.run(id);
    }
    if (data) {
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
        bump.run(id);
      }
    }
    return { ok: true };
  })();
}
function remove({ id, person, rev }) {
  const grant = db.transaction(() => {
    current(id, rev);
    check(Number.isSafeInteger(person));
    const row = db.prepare('SELECT device FROM project_roster WHERE project=? AND id=?').get(id, person);
    check(row, '프로젝트 구성원을 확인하세요.');
    const grant = grantFor.get(id, row.device);
    if (grant) db.prepare('DELETE FROM device_shares WHERE id=?').run(grant);
    for (const s of db
      .prepare('SELECT id FROM project_sources WHERE project=? AND (person=? OR code=?)')
      .all(id, person, row.device))
      model.disconnect(s.id);
    db.prepare('DELETE FROM project_roster WHERE id=? AND project=?').run(person, id);
    return grant;
  })();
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
        const data = await require('./devices').read(device, offer.source);
        if (pending.get(token, device) !== id || model.frozen(id)) continue;
        db.transaction(received)(id, device, data);
      } catch {
        // Try again on the next authenticated poll if the invitation still exists.
      }
    }
  }
}
module.exports = { configure, remove, cancelRequest, collectReplies, confirms, received };
