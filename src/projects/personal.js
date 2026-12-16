// A personal device has a separate trust relationship. Only the issuing
// computer admits new devices and distributes their authenticated public keys.
const db = require('../db');
const net = require('./transport');
const { check } = require('./model');
const sync = require('./personalSync');
const profile = () => db.prepare('SELECT * FROM personal_profile').get();
const rows = () => db.prepare('SELECT * FROM personal_devices ORDER BY slot').all();
const get = (id) =>
  net.validId(id) && db.prepare('SELECT * FROM personal_devices WHERE id=?').get(id);
const needed = () => !!db.prepare('SELECT 1 FROM personal_devices').get();
const registered = (pub) =>
  !!db.prepare('SELECT 1 FROM personal_devices WHERE public_key=?').get(pub);
const machines = require('./personalMachines');
const status = new Map();
const choices = new Map();
const alternate = new Map();
function info(number) {
  const p = profile();
  return {
    name: p?.name,
    secondary: !!p?.slot,
    computer: p || needed() ? machines.self() : null,
    devices: rows().map((d) => {
      const s = status.get(d.id);
      return {
        id: d.id,
        label: d.label,
        ip: d.ip,
        state: d.state,
        computer: machines.peer(d),
        sibling: d.path === 'sibling',
        number: number(d),
        last: s?.last,
        online: !!s?.at && Date.now() - s.at < 35000,
        error: s?.error,
        conflicts: s?.conflicts,
      };
    }),
  };
}
function canIssue(own) {
  check(
    !profile()?.slot && !rows().some((d) => d.state === 'waiting'),
    '추가 컴퓨터 등록과 팀원 연결은 처음 코드를 발급한 컴퓨터에서 진행하세요.'
  );
  if (own)
    check(
      !rows().some((d) => d.state === 'incoming'),
      '먼저 내 컴퓨터 연결 요청을 승인하거나 거절하세요.'
    );
}
function canJoin() {
  check(!profile() && !needed(), '이미 내 컴퓨터 그룹에 연결됐거나 요청이 진행 중입니다.');
}
function add({ id, public_key, ip }, name, state, machine, localAddress) {
  if (state === 'waiting') canJoin();
  else canIssue(true);
  db.prepare('INSERT INTO personal_devices VALUES (?,?,?,?,?,?,0,?)').run(
    id,
    public_key,
    ip,
    name,
    state,
    Date.now() + 600000,
    state === 'waiting' ? 'leader' : 'child'
  );
  machines.remember(id, machine);
  machines.connected(id, localAddress);
}
function install(gid, name, leader, slot) {
  db.prepare('INSERT INTO personal_profile VALUES (1,?,?,?,?,0)').run(gid, name, leader, slot);
  db.prepare('UPDATE projects SET alias=?,rev=rev+1 WHERE alias<>?').run(name, name);
}
function backup() {
  if (!db.memory) require('../work/vault')().create(db);
}
function approve(id, pub) {
  const d = get(id);
  check(d?.state === 'incoming' && d.path === 'child', '만료되거나 변경된 요청입니다.');
  const first = !profile();
  backup();
  db.transaction(() => {
    if (first) install(net.hex(16), d.label, pub, 0);
    const p = profile();
    check(p.slot === 0 && p.name === d.label && p.leader === pub);
    db.prepare('UPDATE personal_profile SET serial=serial+1').run();
    db.prepare("UPDATE personal_devices SET state='approved',expires=0,slot=? WHERE id=?").run(
      p.serial + 1,
      id
    );
    if (first) require('../team/settings').setSelfName(d.label);
  })();
}
function remove(id) {
  db.prepare('DELETE FROM personal_devices WHERE id=?').run(id);
  status.delete(id);
  choices.delete(id);
  alternate.delete(id);
  machines.disconnected(id);
}
const drop = db.transaction((d) => {
  if (d.path === 'leader') {
    for (const row of rows()) remove(row.id);
  } else remove(d.id);
  if (!needed()) {
    db.exec(
      'DELETE FROM personal_profile; DELETE FROM personal_ids; DELETE FROM personal_versions; DELETE FROM personal_notes'
    );
    sync.reset();
  }
});
function prune() {
  for (const d of rows()) if (d.expires && d.expires <= Date.now()) drop(d);
}
async function forget(id, keys) {
  const d = get(id);
  check(d && d.path !== 'sibling', '기기 관리는 처음 코드를 발급한 컴퓨터에서 진행하세요.');
  const targets = d.path === 'leader' ? rows() : [d];
  drop(d);
  const results = await Promise.allSettled(
    targets.map((peer) => net.request(keys, peer, { op: 'personal-forget' }))
  );
  return { ok: true, offline: results.some((r) => r.status === 'rejected') };
}
function handle(d, body, ip, localAddress) {
  if (body.op === 'personal-forget') {
    drop(d);
    return { ok: true };
  }
  check(body.op === 'personal');
  if (d.state !== 'approved') return { pending: true };
  const p = profile();
  check(p && (body.gid === p.gid || (!body.gid && d.path === 'child')));
  if (ip !== d.ip && net.lan(ip)) alternate.set(d.id, ip);
  if (body.part !== 'info') return sync.chunk(body);
  machines.connected(d.id, localAddress);
  let meta;
  try {
    meta = sync.metadata(p);
  } catch (error) {
    return { error: error.code ? '상대 PC에서 자료를 읽을 수 없습니다.' : error.message };
  }
  meta.machine = machines.local();
  if (d.path !== 'child') return { ...meta, gid: p.gid };
  // Never send another device's pairing secret or private key.
  const nodes = rows()
    .filter((x) => x.state === 'approved' && x.id !== d.id)
    .map(({ id, slot, public_key, ip }) => ({
      slot,
      public_key,
      ip,
      machine: machines.lookup(id),
    }));
  return { ...meta, gid: p.gid, name: p.name, slot: d.slot, nodes };
}
function directory(p, nodes, keys) {
  check(Array.isArray(nodes));
  const keep = new Set();
  for (const n of nodes) {
    check(Number.isSafeInteger(n.slot) && n.slot > 0 && n.slot !== p.slot && net.lan(n.ip));
    const pair = [keys.pub + ':' + p.slot, n.public_key + ':' + n.slot].sort();
    const id = sync.hash(JSON.stringify([p.gid, ...pair])).slice(0, 32);
    keys.derive(id, n.public_key);
    keep.add(id);
    if (!get(id))
      db.prepare("INSERT INTO personal_devices VALUES(?,?,?,?,'approved',0,?,'sibling')").run(
        id,
        n.public_key,
        n.ip,
        p.name,
        n.slot
      );
    else if (get(id).ip !== n.ip) alternate.set(id, n.ip);
    if (!machines.lookup(id)) machines.remember(id, n.machine);
  }
  for (const d of rows()) if (d.path === 'sibling' && !keep.has(d.id)) remove(d.id);
}
let busy;
async function pull(keys, d) {
  if (d.state === 'incoming' || !get(d.id)) return;
  const initial = d.state === 'waiting';
  const old = status.get(d.id);
  let connected = false;
  try {
    const live = () => {
      const current = get(d.id);
      check(
        current?.public_key === d.public_key &&
          current.state === d.state &&
          (!current.expires || current.expires > Date.now()),
        '연결이 종료되었습니다.'
      );
    };
    const gid = profile()?.gid;
    const request = async (part) => {
      live();
      const result = await net.request(keys, d, { op: 'personal', gid, ...part });
      live();
      return result;
    };
    const other = alternate.get(d.id);
    if (other) {
      alternate.delete(d.id);
      d.ip = other;
    }
    const remote = await request({ part: 'info' });
    machines.connected(d.id, remote.localAddress);
    if (remote.pending) return;
    connected = true;
    if (remote.error) throw Error(remote.error);
    check(net.validId(remote.gid) && (initial || remote.gid === gid));
    if (d.path === 'leader')
      check(remote.name === d.label && Number.isSafeInteger(remote.slot) && remote.slot > 0);
    if (other) db.prepare('UPDATE personal_devices SET ip=? WHERE id=?').run(other, d.id);
    machines.remember(d.id, remote.machine);
    const p = initial
      ? { gid: remote.gid, name: d.label, leader: d.public_key, slot: remote.slot }
      : profile();
    const result = await sync.receive(
      p,
      remote,
      request,
      initial,
      choices.get(d.id),
      () => {
        live();
        if (initial) {
          backup();
        }
      },
      () => {
        live();
        if (initial) {
          install(p.gid, p.name, p.leader, p.slot);
          db.prepare("UPDATE personal_devices SET state='approved',expires=0 WHERE id=?").run(d.id);
        }
        if (d.path === 'leader') directory(p, remote.nodes, keys);
        if (initial) require('../team/settings').setSelfName(p.name);
      }
    );
    if (result?.conflicts) {
      // A confirmed device can spend longer than the code lifetime comparing data.
      if (initial)
        db.prepare('UPDATE personal_devices SET expires=0 WHERE id=? AND expires<>0').run(d.id);
      status.set(d.id, { last: old?.last, at: Date.now(), conflicts: result.conflicts });
      return;
    }
    choices.delete(d.id);
    status.set(d.id, { last: Date.now(), at: Date.now() });
  } catch (e) {
    if (get(d.id))
      status.set(d.id, {
        last: old?.last,
        at: connected ? Date.now() : null,
        error: connected
          ? e.code
            ? '자료를 확인할 수 없어 동기화를 보류했습니다.'
            : e.message
          : '연결 대기 중',
      });
  }
}
function poll(keys) {
  if (!busy)
    busy = (async () => {
      prune();
      for (const d of rows()) await pull(keys, d);
    })().finally(() => {
      busy = null;
    });
  return busy;
}
async function resolve({ id, answers }, keys) {
  if (busy) await busy;
  const pending = status.get(id)?.conflicts;
  check(
    get(id) &&
      pending?.length &&
      answers &&
      pending.every((c) => c.options.some((o) => o.value === answers[c.token])),
    '충돌 내용이 변경되었습니다. 다시 확인하세요.'
  );
  choices.set(id, { ...choices.get(id), ...answers });
  await poll(keys);
}
module.exports = {
  profile,
  rows,
  get,
  needed,
  registered,
  info,
  prune,
  canIssue,
  canJoin,
  add,
  approve,
  forget,
  handle,
  poll,
  resolve,
};
