// A group is local to one project. Device pairing, membership, publication
// and subscription are separate facts. A roster never contains work records.
const { createHash } = require('node:crypto');
const db = require('../db');
const model = require('./model');
const { check } = model;
const net = require('./transport');
const keys = () => require('./devices').keys();
require('./teamMigration')(db, keys);
const groups = db.prepare('SELECT * FROM team_groups WHERE project=?');
const members = db.prepare('SELECT * FROM team_members WHERE project=?');
const member = db.prepare('SELECT * FROM team_members WHERE project=? AND pub=?');
const deviceById = db.prepare('SELECT * FROM devices WHERE id=?');
const grantFor = db.prepare('SELECT id FROM device_shares WHERE project=? AND device=?').pluck();
const sourceFor = db
  .prepare('SELECT id FROM project_sources WHERE project=? AND code=? AND uid=?')
  .pluck();
const host = db.prepare(`SELECT h.*,a.grant_id IS NOT NULL automatic FROM team_hosts h
 LEFT JOIN team_pending a ON a.grant_id=h.grant_id WHERE h.grant_id=?`);
const gone = db.prepare('SELECT 1 FROM team_exits WHERE gid=? AND pub=? AND seat=?');
const stopped = db.prepare('SELECT 1 FROM team_stops WHERE project=? AND pub=?');
const addMember = db.prepare('INSERT INTO team_members VALUES(?,?,?,?,?,?,?,?,?,?)');
const pubId = (x) => typeof x === 'string' && /^[\w-]{43}$/.test(x);
function role(id) {
  const g = groups.get(id);
  return !g ? '' : g.sponsor ? 'member' : 'host';
}
function active(id, device) {
  return db.prepare('SELECT * FROM team_members WHERE project=? AND device=?').get(id, device);
}
function invite(id, grant, token, automatic) {
  const d = db.prepare('SELECT device FROM device_shares WHERE id=? AND project=?').get(grant, id);
  check(d && !active(id, d.device), '이미 참여 중인 팀원입니다.');
  if (!groups.get(id))
    db.prepare("INSERT INTO team_groups VALUES(?,?,?,'')").run(id, net.hex(16), net.hex(16));
  db.prepare('INSERT INTO team_hosts(grant_id,token) VALUES(?,?)').run(grant, token);
  if (automatic) db.prepare('INSERT INTO team_pending VALUES(?)').run(grant);
}
function admission(grant) {
  const h = host.get(grant);
  check(h);
  const id = db.prepare('SELECT project FROM device_shares WHERE id=?').pluck().get(grant);
  const { gid, seat, sponsor } = groups.get(id);
  return { gid, seat, sponsor };
}
function accept(id, device, grant, token, source, owned, automaticSource, info) {
  check(!role(id), '이미 다른 팀에 연결된 프로젝트입니다. 별도 프로젝트를 선택하세요.');
  check(
    net.validId(info?.gid) &&
      net.validId(info.seat) &&
      (info.sponsor === '' || pubId(info.sponsor)),
    '양쪽 앱을 0.2.38 이상으로 업데이트하세요.'
  );
  const { public_key: pub } = deviceById.get(device);
  check(
    !gone.get(info.gid, pub, info.seat) && !gone.get(info.gid, keys().pub, token),
    '종료된 팀 초대입니다.'
  );
  db.prepare('INSERT INTO team_groups VALUES(?,?,?,?)').run(id, info.gid, token, pub);
  addMember.run(
    id,
    pub,
    model.source(source).uid,
    info.seat,
    info.sponsor,
    device,
    owned ? grant : null,
    automaticSource ? source : null,
    1,
    1
  );
}
function cancel(grant) {
  const h = host.get(grant);
  if (!h) return;
  const { project: id, device } = db
    .prepare('SELECT project,device FROM device_shares WHERE id=?')
    .get(grant);
  // A remote acceptance may already be in flight when the sender cancels.
  const g = groups.get(id);
  if (g) retire(g, { pub: deviceById.get(device).public_key, seat: h.token, actor: keys().pub });
  db.prepare('DELETE FROM team_hosts WHERE grant_id=?').run(grant);
  if (h.automatic) db.prepare('DELETE FROM device_shares WHERE id=?').run(grant);
  if (
    !members.get(id) &&
    !db
      .prepare(
        'SELECT 1 FROM team_hosts h JOIN device_shares g ON g.id=h.grant_id WHERE g.project=?'
      )
      .get(id)
  )
    db.prepare("DELETE FROM team_groups WHERE project=? AND sponsor=''").run(id);
}
function confirm(grant, source, token, automaticSource) {
  const h = host.get(grant);
  if (!h) return;
  check(h.token === token, '팀 초대를 먼저 수락해야 합니다.');
  const s = model.source(source),
    g = groups.get(s.project),
    d = deviceById.get(s.code);
  check(g && !gone.get(g.gid, d.public_key, token));
  addMember.run(
    s.project,
    d.public_key,
    s.uid,
    token,
    keys().pub,
    s.code,
    h.automatic ? grant : null,
    automaticSource ? source : null,
    1,
    1
  );
  db.prepare('DELETE FROM team_hosts WHERE grant_id=?').run(grant);
}
function metadata(id, grant, legacy) {
  // During a rolling upgrade 0.2.37 treats a missing token as a departure.
  // Echo only its own existing handshake, never a legacy directory.
  if (legacy) {
    const old = db.prepare('SELECT * FROM team_legacy WHERE grant_id=?').get(grant);
    if (old) return old.inviter ? { team: true, invite: old.token } : { joined: old.token };
  }
  if (host.get(grant)) return { team: true };
  const g = groups.get(id);
  if (
    g &&
    db.prepare('SELECT 1 FROM project_replies WHERE grant_id=? AND token=?').get(grant, g.seat)
  )
    return { joined: g.seat, group: g.gid };
  return {};
}
function relation(project, grant) {
  if (host.get(grant.id)) return 'invited';
  const m = active(project, grant.device);
  if (m) return m.auto_grant ? 'peer' : 'direct';
}
function permitted(grant) {
  if (host.get(grant)?.automatic) return false;
  const row = db.prepare('SELECT confirmed FROM team_members WHERE auto_grant=?').get(grant);
  return !row || !!row.confirmed;
}

// Only auto-created grants and feeds end with an admission. Keep direct
// subscriptions and explicit stops, even through removal and re-admission.
function detach(m) {
  const id = m.project;
  db.prepare('DELETE FROM team_legacy WHERE grant_id=?').run(grantFor.get(id, m.device) || '');
  if (m.auto_grant) {
    const full = db
      .prepare('SELECT 1 FROM project_collaboration WHERE grant_id=?')
      .get(m.auto_grant);
    db.prepare('INSERT OR REPLACE INTO team_scopes VALUES(?,?,?,?)').run(
      id,
      m.pub,
      m.uid,
      full ? 1 : 0
    );
    db.prepare('DELETE FROM device_shares WHERE id=?').run(m.auto_grant);
    db.prepare('DELETE FROM team_stops WHERE project=? AND pub=?').run(id, m.pub);
  }
  if (m.auto_source) db.prepare('DELETE FROM project_sources WHERE id=?').run(m.auto_source);
  db.prepare('DELETE FROM team_members WHERE project=? AND pub=?').run(id, m.pub);
  db.prepare(
    `DELETE FROM project_roster WHERE project=? AND device=?
 AND NOT EXISTS(SELECT 1 FROM device_shares WHERE project=? AND device=?)
 AND NOT EXISTS(SELECT 1 FROM project_sources WHERE person=project_roster.id)`
  ).run(id, m.device, id, m.device);
}
function retire(g, exit) {
  const { gid, project: id } = g;
  const { pub, seat, actor } = exit;
  if (gone.get(gid, pub, seat)) return;
  const own = pub === keys().pub;
  const target = own ? g : member.get(id, pub);

  db.prepare('INSERT INTO team_exits VALUES(?,?,?,?)').run(gid, pub, seat, actor);
  const send = db.prepare('INSERT OR IGNORE INTO team_notices VALUES(?,?,?,?)');
  if (!own) send.run(pub, gid, pub, seat);
  if (target?.seat !== seat) return;
  if (!own) return detach(target);
  for (const m of members.all(id)) {
    send.run(m.pub, gid, pub, seat);
    detach(m);
  }
  for (const h of db
    .prepare(
      'SELECT h.grant_id FROM team_hosts h JOIN device_shares d ON d.id=h.grant_id WHERE d.project=?'
    )
    .all(id)) {
    db.prepare('DELETE FROM project_invitations WHERE grant_id=?').run(h.grant_id);
    cancel(h.grant_id);
  }
  db.prepare('DELETE FROM team_groups WHERE project=?').run(id);
  db.prepare('UPDATE projects SET rev=rev+1 WHERE id=?').run(id);
}
// All participants have the same exclusion right. Notify reachable peers
// after commit. Durable notices and directory entries cover missed pushes.
function depart(id, target) {
  const g = groups.get(id);
  check(g, '참여 중인 팀이 없습니다.');
  const exit = { pub: target?.pub || keys().pub, seat: target?.seat || g.seat, actor: keys().pub };
  const outgoing = members
    .all(id)
    .filter((m) => m.device && m.confirmed)
    .map((m) => ({
      device: m.device,
      gid: g.gid,
      sender: g.seat,
      recipient: m.seat,
      exit,
    }));
  retire(g, exit);
  return outgoing;
}
function notify(outgoing) {
  return Promise.allSettled(
    outgoing.map(({ device, ...message }) => {
      const d = deviceById.get(device);
      return d?.state === 'approved' && net.request(keys(), d, { op: 'team-exit', ...message });
    })
  ).then(() => ({ ok: true }));
}
function receiveExit(d, { gid, sender, recipient, exit }) {
  check(
    net.validId(gid) && pubId(exit?.pub) && net.validId(exit.seat) && exit.actor === d.public_key
  );
  const g = byGroup.get(gid),
    m = g && active(g.project, d.id);
  check(m?.confirmed && m.pub === d.public_key && m.seat === sender && g.seat === recipient);
  db.transaction(retire)(g, exit);
  return { ok: true };
}

// Each authenticated poll is addressed to one particular admission on the
// other PC. Send only a handshake until that PC confirms the same pairing.
function directory(device) {
  const d = deviceById.get(device);
  const groups = db
    .prepare(
      `SELECT g.*,p.uid,m.uid remote,m.seat recipient,m.confirmed
 FROM team_groups g JOIN projects p ON p.id=g.project JOIN team_members m ON m.project=g.project
 WHERE m.device=? AND m.pub=?`
    )
    .all(device, d.public_key);
  const lists = groups.map(
    ({ project, gid, seat, sponsor, uid, remote, recipient, confirmed }) => ({
      gid,
      seat,
      sponsor,
      uid,
      remote,
      recipient,
      members: confirmed
        ? db
            .prepare(
              `SELECT m.pub,m.uid,m.seat,m.sponsor,d.ip,coalesce(s.alias,d.label) alias
 FROM team_members m JOIN devices d ON d.id=m.device AND d.public_key=m.pub
 LEFT JOIN project_sources s ON s.project=m.project AND s.uid=m.uid AND s.code=m.device
 WHERE m.project=? AND m.device<>? AND m.confirmed=1 AND d.state='approved'`
            )
            .all(project, device)
        : [],
      exits: confirmed
        ? db.prepare('SELECT pub,seat,actor FROM team_exits WHERE gid=?').all(gid)
        : [],
    })
  );
  const notices = db
    .prepare(
      `SELECT e.* FROM team_notices n JOIN team_exits e USING(gid,pub,seat)
 WHERE n.recipient=?`
    )
    .all(d.public_key);
  return { lists, notices };
}
function introduce(g, m) {
  const id = g.project;
  check(
    pubId(m.pub) &&
      net.validId(m.uid) &&
      net.validId(m.seat) &&
      net.lan(m.ip) &&
      (m.sponsor === '' || pubId(m.sponsor)) &&
      typeof m.alias === 'string' &&
      m.alias.trim() &&
      m.alias.length <= 50
  );
  if (
    m.pub === keys().pub ||
    member.get(id, m.pub) ||
    gone.get(g.gid, m.pub, m.seat) ||
    require('./personal').registered(m.pub) ||
    db.prepare('SELECT 1 FROM projects WHERE uid=?').get(m.uid)
  )
    return;
  const existing = db.prepare('SELECT * FROM devices WHERE public_key=?').get(m.pub);
  if (existing && existing.state !== 'approved') return;
  const device =
    existing?.id ||
    createHash('sha256')
      .update(['aletheia-team-v1', ...[keys().pub, m.pub].sort()].join('/'))
      .digest('hex')
      .slice(0, 32);
  keys().derive(device, m.pub);
  if (!existing)
    db.prepare("INSERT INTO devices VALUES(?,?,?,?,'approved',0)").run(
      device,
      m.pub,
      m.ip,
      m.alias
    );
  const person = db
    .prepare('SELECT id FROM project_roster WHERE project=? AND device=?')
    .pluck()
    .get(id, device);
  const resume =
    db
      .prepare('SELECT collaboration FROM team_scopes WHERE project=? AND pub=? AND uid=?')
      .get(id, m.pub, m.uid) ||
    (person &&
      db
        .prepare('SELECT collaboration FROM team_resume WHERE person=? AND uid=?')
        .get(person, m.uid));
  const grant = grantFor.get(id, device);
  // Two participants can invite the same newcomer before either sees the
  // other's decision. The accepted admission supersedes our pending offer,
  // but never bypasses the direct handshake or takes over a manual grant.
  const pending = grant && host.get(grant);
  let auto = pending?.automatic ? grant : null;
  if (pending) {
    db.prepare('DELETE FROM project_invitations WHERE grant_id=?').run(grant);
    db.prepare('DELETE FROM team_hosts WHERE grant_id=?').run(grant);
  }
  if (!grant && !stopped.get(id, m.pub) && (!person || resume)) {
    model.share({
      id,
      device,
      rev: model.project(id).rev,
      collaboration: !resume || !!resume.collaboration,
    });
    auto = grantFor.get(id, device);
  }
  db.prepare('INSERT OR IGNORE INTO project_roster(project,device,label) VALUES(?,?,?)').run(
    id,
    device,
    m.alias
  );
  const source = sourceFor.get(id, device, m.uid);
  addMember.run(id, m.pub, m.uid, m.seat, m.sponsor, device, auto, null, 0, source ? 1 : 0);
}
const byGroup = db.prepare(
  'SELECT g.*,p.uid FROM team_groups g JOIN projects p ON p.id=g.project WHERE gid=?'
);
function merge(d, packet) {
  if (!Array.isArray(packet?.lists) || !Array.isArray(packet.notices)) return [];
  const feeds = [];
  for (const e of packet.notices) {
    if (!net.validId(e?.gid) || !pubId(e.pub) || !net.validId(e.seat) || !pubId(e.actor)) continue;
    const g = byGroup.get(e.gid);
    if (!g) continue;
    const sender = active(g.project, d.id);
    if (!sender || !sender.confirmed || sender.pub !== d.public_key) continue;
    if (e.pub === d.public_key || e.pub === keys().pub) retire(g, e);
  }
  for (const list of packet.lists) {
    if (!net.validId(list?.gid)) continue;
    const g = byGroup.get(list.gid);
    if (!g) continue;
    const id = g.project,
      m = active(id, d.id);
    if (
      !m ||
      m.pub !== d.public_key ||
      m.seat !== list.seat ||
      m.uid !== list.uid ||
      g.uid !== list.remote ||
      g.seat !== list.recipient ||
      m.sponsor !== list.sponsor
    )
      continue;
    if (!m.confirmed)
      db.prepare('UPDATE team_members SET confirmed=1 WHERE project=? AND device=?').run(id, d.id);
    check(Array.isArray(list.exits) && Array.isArray(list.members) && list.members.length <= 500);
    for (const e of list.exits) {
      if (!pubId(e?.pub) || !net.validId(e.seat) || !pubId(e.actor)) continue;
      retire(g, e);
      if (!groups.get(id)) break;
    }
    if (!groups.get(id) || !active(id, d.id) || model.frozen(id)) continue;
    for (const entry of list.members) {
      try {
        db.transaction(introduce)(g, entry);
      } catch {
        /* A bad introduction must not block other members. */
      }
    }
    if (!m.subscribed) feeds.push(m);
  }
  return feeds;
}
async function subscribe(m) {
  const data = await require('./devices').read(m.device, m.uid);
  db.transaction(() => {
    const current = member.get(m.project, m.pub);
    if (
      !current?.confirmed ||
      current.seat !== m.seat ||
      current.device !== m.device ||
      current.subscribed ||
      model.frozen(m.project)
    )
      return;
    const prior = sourceFor.get(m.project, m.device, m.uid);
    const source = prior || model.connect(m.project, m.device, data);
    db.prepare('UPDATE team_members SET subscribed=1,auto_source=? WHERE project=? AND pub=?').run(
      prior ? null : source,
      m.project,
      m.pub
    );
  })();
}
async function refresh(device, packet) {
  const d = deviceById.get(device);
  if (d?.state !== 'approved') return;
  const feeds = db.transaction(merge)(d, packet);
  await Promise.allSettled(feeds.map(subscribe));
}
module.exports = {
  relation,
  role,
  invite,
  accept,
  confirm,
  metadata,
  permitted,
  refresh,
  host,
  admission,
  cancel,
  active,
  depart,
  notify,
  receiveExit,
  directory,
};
