// A slot identifies the author of a change, never a permission level. The
// member record survives disconnection but cannot authenticate a request.
// Odd generations are admissions, even ones are revocations. Only a fresh
// approved pairing can supersede a revocation on the admitting PC.
const db = require('../db');
const net = require('./transport');
const { check } = require('./model');
const machines = require('./personalMachines');
const { hash } = require('./personalRows');
const saved = () => db.prepare('SELECT * FROM personal_profile').get();
const rows = () => db.prepare('SELECT * FROM personal_devices ORDER BY slot').all();
const byKey = (pub) => db.prepare('SELECT * FROM personal_devices WHERE public_key=?').get(pub);
const member = (pub) => db.prepare('SELECT * FROM personal_members WHERE public_key=?').get(pub);
const pending = (id) =>
  db.prepare('SELECT peer FROM personal_pairings WHERE device=?').pluck().get(id);
const ready = (id) => db.prepare('DELETE FROM personal_pairings WHERE device=?').run(id);
const validSlot = (s) => Number.isSafeInteger(s) && s >= 0;
const validGeneration = (g) => Number.isSafeInteger(g) && g > 0 && g < Number.MAX_SAFE_INTEGER - 2;
const active = () => !!db.prepare("SELECT 1 FROM personal_devices WHERE state='approved'").get();
function record(pub, slot, generation) {
  check(validSlot(slot) && validGeneration(generation));
  const old = member(pub);
  check(!old || old.slot === slot, '기기 식별 정보가 일치하지 않습니다.');
  if (!old || old.generation < generation)
    db.prepare(
      `INSERT INTO personal_members VALUES(?,?,?)
      ON CONFLICT(public_key) DO UPDATE SET generation=excluded.generation`
    ).run(pub, slot, generation);
}
function generation(pub) {
  return member(pub)?.generation || 1;
}
function revoke(pub, slot) {
  const g = generation(pub);
  record(pub, slot, g + (g % 2));
}
function admit(pub, slot, other = 1) {
  const g = Math.max(generation(pub), other);
  record(pub, slot, g % 2 ? g : g + 1);
}
function describe(keys, peer) {
  const p = saved();
  if (!p) return null;
  return {
    gid: p.gid,
    name: p.name,
    slot: p.slot,
    generation: generation(keys.pub),
    active: active(),
    linked: !!byKey(peer),
  };
}
function validate(other) {
  if (other == null) return;
  check(
    net.validId(other.gid) &&
      validSlot(other.slot) &&
      validGeneration(other.generation) &&
      typeof other.name === 'string' &&
      other.name.trim() &&
      other.name.length <= 50 &&
      typeof other.active === 'boolean' &&
      typeof other.linked === 'boolean'
  );
}
function plan(local, remote) {
  validate(local);
  validate(remote);
  if (local && remote) {
    check(local.gid === remote.gid, '서로 다른 내 컴퓨터 그룹의 자료는 자동으로 합칠 수 없습니다.');
    check(local.slot !== remote.slot, '이미 같은 기기 번호를 사용하는 데이터베이스입니다.');
    check(!local.linked || !remote.linked, '이미 내 컴퓨터로 연결되어 있습니다.');
  }
  // Prefer an established group in either direction, even if a new PC
  // issued the one-time code. Approval always remains with the issuer.
  return !!remote && (!local || (!local.active && remote.active));
}
function reserve(id, peer) {
  db.prepare('INSERT INTO personal_pairings VALUES(?,?)').run(id, JSON.stringify(peer ?? null));
}
function admitPeer(d, p, pub, first) {
  const peer = JSON.parse(pending(d.id) || 'null');
  // Independent issuers can add PCs while offline. Derive a stable 48-bit
  // slot from each key instead of racing on each replica's serial counter.
  const slot =
    peer?.slot ??
    member(d.public_key)?.slot ??
    (first ? 1 : 1000000 + parseInt(hash(p.gid + d.public_key).slice(0, 12), 16));
  check(slot !== p.slot);
  admit(pub, p.slot);
  admit(d.public_key, slot, peer?.generation);
  db.prepare("UPDATE personal_devices SET state='approved',expires=0,slot=? WHERE id=?").run(
    slot,
    d.id
  );
  db.prepare('UPDATE personal_profile SET serial=max(serial,?)').run(slot);
}
function directory(p, d, pub) {
  const nodes = rows()
    .filter((x) => x.state === 'approved' && x.id !== d.id && !pending(x.id))
    .map(({ id, slot, public_key, ip }) => ({
      slot,
      public_key,
      ip,
      machine: machines.lookup(id),
      generation: generation(public_key),
    }));
  const removed = db.prepare('SELECT * FROM personal_members WHERE generation%2=0').all();
  return {
    name: p.name,
    slot: d.slot,
    sender: p.slot,
    generation: generation(pub),
    assigned: generation(d.public_key),
    nodes,
    removed,
  };
}
function learn(p, d, remote, keys, remove, alternate) {
  const legacy = remote.sender === undefined;
  if (legacy && d.path !== 'leader') return;
  const sender = legacy ? 0 : remote.sender;
  check(validSlot(sender) && sender !== p.slot && d.slot === sender && remote.slot === p.slot);
  check(Array.isArray(remote.nodes));
  if (!legacy) {
    check(
      validGeneration(remote.generation) &&
        remote.generation % 2 === 1 &&
        validGeneration(remote.assigned) &&
        remote.assigned % 2 === 1
    );
    admit(keys.pub, p.slot, remote.assigned);
    admit(d.public_key, sender, remote.generation);
    check(Array.isArray(remote.removed));
    for (const n of remote.removed) {
      check(
        validGeneration(n.generation) &&
          n.generation % 2 === 0 &&
          n.public_key !== keys.pub &&
          n.public_key !== d.public_key &&
          n.slot !== p.slot &&
          n.slot !== sender
      );
      if (generation(n.public_key) >= n.generation) continue;
      const link = byKey(n.public_key);
      if (link && link.state !== 'approved') continue;
      record(n.public_key, n.slot, n.generation);
      if (link) remove(link.id);
    }
  }
  for (const n of remote.nodes) {
    const g = n.generation ?? 1;
    check(
      validSlot(n.slot) &&
        n.slot !== p.slot &&
        n.slot !== sender &&
        net.lan(n.ip) &&
        validGeneration(g) &&
        g % 2 === 1
    );
    if (generation(n.public_key) > g) continue;
    const link = byKey(n.public_key);
    if (link && link.state !== 'approved') continue;
    if (link && link.slot === n.slot && generation(n.public_key) === g) {
      if (link.ip !== n.ip && link.path === 'sibling') alternate.set(link.id, n.ip);
      if (!machines.lookup(link.id)) machines.remember(link.id, n.machine);
      continue;
    }
    // Never elevate a team connection into a personal one via a directory.
    if (db.prepare('SELECT 1 FROM devices WHERE public_key=?').get(n.public_key)) continue;
    // Preserve existing 0.2.21 sibling links. A new admission after a
    // revocation gets a fresh link ID on both ends, even via a third PC.
    const endpoint = (pub, slot, epoch) => pub + ':' + slot + (epoch > 1 ? ':' + epoch : '');
    const pair = [
      endpoint(keys.pub, p.slot, generation(keys.pub)),
      endpoint(n.public_key, n.slot, g),
    ].sort();
    const id = hash(JSON.stringify([p.gid, ...pair])).slice(0, 32);
    keys.derive(id, n.public_key);
    if (link) remove(link.id);
    record(n.public_key, n.slot, g);
    db.prepare("INSERT INTO personal_devices VALUES(?,?,?,?,'approved',0,?,'sibling')").run(
      id,
      n.public_key,
      n.ip,
      p.name,
      n.slot
    );
    machines.remember(id, n.machine);
  }
}
module.exports = {
  saved,
  rows,
  active,
  byKey,
  describe,
  plan,
  reserve,
  pending,
  ready,
  revoke,
  admitPeer,
  directory,
  learn,
};
