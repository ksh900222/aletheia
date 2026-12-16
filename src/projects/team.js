// A team has one directory owner. Only mutually accepted members appear in
// the directory. Each member publishes their own records over a direct link.
const { createHash } = require('node:crypto');
const db = require('../db');
const model = require('./model');
const { check } = model;
const net = require('./transport');
const lease = 90000;
const joined = db.prepare(`SELECT j.project,j.token,g.device,s.uid,d.public_key host,p.uid local
  FROM team_join j JOIN project_replies r ON r.token=j.token
  JOIN device_shares g ON g.id=r.grant_id JOIN devices d ON d.id=g.device
  JOIN project_sources s ON s.id=r.source AND s.code=g.device JOIN projects p ON p.id=j.project
  WHERE j.project=?`);
const host = db.prepare('SELECT * FROM team_hosts WHERE grant_id=?');
const directory = db.prepare(`SELECT d.public_key pub,d.ip,s.uid,s.alias
 FROM team_hosts h JOIN device_shares g ON h.grant_id=g.id
 JOIN devices d ON d.id=g.device JOIN project_sources s ON s.id=h.source AND s.code=g.device
 WHERE g.project=? AND g.id<>? AND d.state='approved'`);
const link = db.prepare('SELECT * FROM team_links WHERE project=? AND pub=?');

const role = (id) =>
  joined.get(id)
    ? 'member'
    : db
          .prepare(
            'SELECT 1 FROM team_hosts h JOIN device_shares g ON g.id=h.grant_id WHERE g.project=?'
          )
          .get(id)
      ? 'host'
      : '';
function invite(id, grant, token) {
  check(!joined.get(id), '이 팀의 초대자에게 새 구성원 추가를 요청하세요.');
  db.prepare('INSERT INTO team_hosts(grant_id,token) VALUES(?,?)').run(grant, token);
}
function accept(id, grant, token, owned) {
  check(!role(id), '이미 다른 팀에 연결된 프로젝트입니다. 별도 프로젝트를 선택하세요.');
  db.prepare('INSERT INTO team_join VALUES(?,?,?)').run(id, token, owned ? grant : null);
}
function confirm(grant, source, token) {
  const row = host.get(grant);
  if (!row || row.source) return;
  if (row.token === token)
    db.prepare('UPDATE team_hosts SET source=? WHERE grant_id=?').run(source, grant);
  else db.prepare('DELETE FROM team_hosts WHERE grant_id=?').run(grant);
}
function metadata(id, grant) {
  const h = host.get(grant);
  if (h)
    return h.source
      ? { directory: { token: h.token, members: directory.all(id, grant) } }
      : { team: true };
  const member = joined.get(id);
  if (
    member &&
    db.prepare('SELECT 1 FROM project_replies WHERE token=? AND grant_id=?').get(member.token, grant)
  )
    return { joined: member.token };
  return {};
}
function relation(project, grant) {
  const h = host.get(grant.id);
  if (h) return h.source ? 'accepted' : 'invited';
  if (joined.get(project)?.device === grant.device) return 'owner';
  if (db.prepare('SELECT 1 FROM team_links WHERE grant_id=?').get(grant.id)) return 'peer';
}
function permitted(grant) {
  const row = db.prepare('SELECT seen,confirmed FROM team_links WHERE grant_id=?').get(grant);
  return !row || (!!row.confirmed && row.seen <= Date.now() && row.seen > Date.now() - lease);
}
// A deterministic pair ID is only a routing key. Requests still require the
// two X25519 private keys. Never replace a pairing or override a local refusal.
function introduce(team, m, keys, now) {
  const id = team.project;
  check(
    net.validId(m.uid) &&
      net.lan(m.ip) &&
      typeof m.alias === 'string' &&
      m.alias.trim() &&
      m.alias.length <= 50
  );
  check(m.pub !== team.host && typeof m.pub === 'string' && /^[\w-]{43}$/.test(m.pub));
  const prior = link.get(id, m.pub);
  if (prior) {
    if (prior.uid === m.uid && prior.person && prior.device)
      db.prepare('UPDATE team_links SET seen=? WHERE project=? AND pub=?').run(now, id, m.pub);
    return;
  }
  const existing = db.prepare('SELECT id,state FROM devices WHERE public_key=?').get(m.pub);
  const device =
    existing?.id ||
    createHash('sha256')
      .update(['aletheia-team-v1', ...[keys.pub, m.pub].sort()].join('/'))
      .digest('hex')
      .slice(0, 32);
  keys.derive(device, m.pub);
  check(!existing || existing.state === 'approved');
  if (!existing)
    db.prepare("INSERT INTO devices VALUES(?,?,?,?,'approved',0)").run(device, m.pub, m.ip, m.alias);
  const priorPerson = db
    .prepare('SELECT id FROM project_roster WHERE project=? AND device=?')
    .get(id, device);
  const person =
    priorPerson?.id ||
    db.prepare('INSERT INTO project_roster(project,device,label) VALUES(?,?,?)').run(id, device, m.alias)
      .lastInsertRowid;
  let grant = null;
  const resume = db.prepare('SELECT collaboration FROM team_resume WHERE person=? AND uid=?')
    .get(person, m.uid);
  if (!priorPerson || resume) {
    model.share({
      id, device, rev: model.project(id).rev, collaboration: !resume || !!resume.collaboration,
    });
    grant = db
      .prepare('SELECT id FROM device_shares WHERE project=? AND device=?')
      .pluck()
      .get(id, device);
  }
  const source = db
    .prepare('SELECT id FROM project_sources WHERE project=? AND code=? AND uid=?')
    .pluck()
    .get(id, device, m.uid);
  db.prepare('INSERT INTO team_links VALUES(?,?,?,?,?,?,?,?,?,0)').run(
    id,
    m.pub,
    m.uid,
    device,
    person,
    grant,
    source || null,
    source ? 1 : 0,
    now
  );
}
function reconcile(team, members, keys) {
  const now = Date.now(),
    pubs = new Set();
  check(Array.isArray(members) && members.length <= 500);
  for (const m of members) {
    check(!pubs.has(m.pub));
    pubs.add(m.pub);
    introduce(team, m, keys, now);
  }
  for (const { pub } of db.prepare('SELECT pub FROM team_links WHERE project=?').all(team.project))
    if (!pubs.has(pub))
      db.prepare('DELETE FROM team_links WHERE project=? AND pub=?').run(team.project, pub);
}
async function subscribe(team, m) {
  const before = link.get(team.project, m.pub);
  if (
    !before?.person ||
    !before.device ||
    before.uid !== m.uid ||
    (before.subscribed && before.confirmed)
  )
    return;
  const data = await require('./devices').read(before.device, m.uid, undefined, {
    host: team.host,
    group: team.uid,
    sender: team.local,
  });
  db.transaction(() => {
    const current = link.get(team.project, m.pub);
    if (
      !current?.person ||
      current.device !== before.device ||
      current.uid !== m.uid ||
      joined.get(team.project)?.token !== team.token ||
      model.frozen(team.project)
    )
      return;
    if (!current.confirmed) markConfirmed.run(team.project, current.device);
    if (current.subscribed || !data) return;
    const source = model.connect(team.project, current.device, data);
    db.prepare('UPDATE team_links SET source=?, subscribed=1 WHERE project=? AND pub=?').run(
      source,
      team.project,
      m.pub
    );
  })();
}
const markConfirmed = db.prepare('UPDATE team_links SET confirmed=1 WHERE project=? AND device=?');
function matches(device, uid, request) {
  const row = db
    .prepare(
      'SELECT t.project,t.uid FROM team_links t JOIN projects p ON t.project=p.id WHERE p.uid=? AND t.device=? AND t.person IS NOT NULL AND t.seen>?'
    )
    .get(uid, device, Date.now() - lease);
  const team = row && joined.get(row.project);
  if (
    !team ||
    request.group !== team.uid ||
    request.host !== team.host ||
    request.sender !== row.uid ||
    model.frozen(row.project)
  )
    return false;
  markConfirmed.run(row.project, device);
  return true;
}
async function refresh(device, offers, keys) {
  // A member who left no longer introduces anyone, even if their original
  // one-to-one share remains. Only act on a successful authenticated poll.
  for (const h of db
    .prepare(
      `SELECT g.project,g.id,s.uid,h.token FROM team_hosts h JOIN device_shares g ON g.id=h.grant_id
  JOIN project_sources s ON h.source=s.id WHERE g.device=?`
    )
    .all(device)) {
    if (!offers.some((o) => o.source === h.uid && o.joined === h.token)) {
      db.prepare('DELETE FROM team_hosts WHERE grant_id=?').run(h.id);
      db.prepare('UPDATE projects SET rev=rev+1 WHERE id=?').run(h.project);
    }
  }
  const teams = db
    .prepare(
      `SELECT j.project FROM team_join j JOIN project_replies r ON j.token=r.token
 JOIN device_shares g ON g.id=r.grant_id WHERE g.device=?`
    )
    .all(device);
  for (const { project } of teams) {
    const team = joined.get(project);
    if (!team || team.device !== device) continue;
    const offer = offers.find((o) => o.source === team.uid);
    if (offer?.team && offer.invite === team.token) continue;
    if (offer?.directory?.token !== team.token) {
      db.prepare('DELETE FROM team_join WHERE project=?').run(project);
      continue;
    }
    if (model.frozen(project)) continue;
    const { members } = offer.directory;
    db.transaction(reconcile)(team, members, keys);
    await Promise.allSettled(members.map((m) => subscribe(team, m)));
  }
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
  matches,
  host,
};
