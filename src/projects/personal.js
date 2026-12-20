// Each approved personal PC can introduce another device. Team credentials
// and one-time pairing secrets always remain local.
const db = require('../db');
const net = require('./transport');
const { check } = require('./model');
const sync = require('./personalSync');
const group = require('./personalGroup');
const { rows, saved } = group;
const profile = () => (group.active() ? saved() : undefined);
const get = (id) =>
  net.validId(id) && db.prepare('SELECT * FROM personal_devices WHERE id=?').get(id);
const needed = () => !!db.prepare('SELECT 1 FROM personal_devices').get();
const registered = (pub) =>
  !!db.prepare('SELECT 1 FROM personal_devices WHERE public_key=?').get(pub);
const machines = require('./personalMachines');
const status = new Map();
const choices = new Map();
const alternate = new Map();
function syncState(d, s, online) {
  if (s?.progress) return 'transferring';
  if (s?.conflicts?.length) return 'conflict';
  if (s?.error) return s.at ? 'error' : 'offline';
  if (d.state !== 'approved') return d.state;
  if (!s) return 'checking';
  if (!online) return 'offline';
  const rev = sync.currentRevision();
  if (!rev) return 'checking';
  return rev === s.rev ? 'matched' : 'pending';
}
function info(number) {
  const p = profile();
  return {
    name: p?.name,
    savedName: saved()?.name,
    computer: p || needed() ? machines.self() : null,
    devices: rows().map((d) => {
      const s = status.get(d.id);
      const online = !!s?.at && Date.now() - s.at < 35000;
      return {
        id: d.id,
        label: d.label,
        ip: d.ip,
        state: d.state,
        computer: machines.peer(d),
        number: number(d),
        last: s?.last,
        online,
        syncState: syncState(d, s, online),
        percent: s?.progress?.(),
        matchedAt: s?.matchedAt,
        repaired: s?.repaired,
        repairedAt: s?.repairedAt,
        error: s?.error,
        conflicts: s?.conflicts,
      };
    }),
  };
}
function canIssue(own) {
  if (own)
    check(
      !rows().some((d) => d.state !== 'approved'),
      '먼저 진행 중인 내 컴퓨터 연결 요청을 완료하거나 취소하세요.'
    );
}
function add({ id, public_key, ip }, name, state, machine, localAddress, peer, reverse) {
  canIssue(true);
  const receives = (state === 'waiting') !== reverse;
  db.transaction(() => {
    // After a disconnect while offline, only the other end may still
    // remember this link. Replace it only after an authenticated handshake.
    const stale = group.byKey(public_key);
    if (stale) {
      check(saved() && peer?.gid === saved().gid && !peer.linked);
      remove(stale.id);
    }
    db.prepare('INSERT INTO personal_devices VALUES (?,?,?,?,?,?,?,?)').run(
      id,
      public_key,
      ip,
      name,
      state,
      Date.now() + 600000,
      peer?.slot ?? 0,
      receives ? 'leader' : 'child'
    );
    group.reserve(id, peer);
    machines.remember(id, machine);
  })();
  machines.connected(id, localAddress);
}
function install(gid, name, leader, slot) {
  db.prepare('INSERT INTO personal_profile VALUES (1,?,?,?,?,0)').run(gid, name, leader, slot);
  db.prepare('UPDATE projects SET alias=?,rev=rev+1 WHERE alias<>?').run(name, name);
}
function backup(purpose = 'pairing') {
  if (!db.memory) require('../work/vault')().create(db, undefined, { purpose });
}
function admit(d, pub) {
  const first = !saved();
  backup();
  db.transaction(() => {
    if (first) install(net.hex(16), d.label, pub, 0);
    const p = saved();
    check(p.name === d.label);
    group.admitPeer(d, p, pub, first);
    if (!first)
      db.prepare('UPDATE projects SET alias=?,rev=rev+1 WHERE alias<>?').run(p.name, p.name);
    if (first || require('../team/settings').get().self.name !== p.name)
      require('../team/settings').setSelfName(p.name);
  })();
}
function approve(id, pub) {
  const d = get(id);
  check(d?.state === 'incoming', '만료되거나 변경된 요청입니다.');
  if (d.path === 'child') return admit(d, pub);
  // The issuing PC is joining the recipient's existing group. Only now
  // may it request that group's snapshot and begin its own initial merge.
  db.prepare("UPDATE personal_devices SET state='waiting' WHERE id=?").run(id);
}
function remove(id) {
  db.prepare('DELETE FROM personal_devices WHERE id=?').run(id);
  require('../ep/cache').clear(id);
  status.delete(id);
  choices.delete(id);
  alternate.delete(id);
  machines.disconnected(id);
}
const drop = db.transaction((d, leave, pub) => {
  if (d.state !== 'approved') return remove(d.id);
  if (leave) {
    group.revoke(pub, saved().slot);
    for (const row of rows()) remove(row.id);
  } else {
    group.revoke(d.public_key, d.slot);
    remove(d.id);
  }
  // Membership is gone. Keep row IDs, deletion clocks and report entries
  // for a future approved reunion, including edits made while detached.
  sync.reset();
});
function prune() {
  for (const d of rows()) if (d.expires && d.expires <= Date.now()) remove(d.id);
}
async function forget(id, keys, detachSelf) {
  const d = get(id);
  check(d);
  check(detachSelf === undefined || typeof detachSelf === 'boolean');
  const leave = d.state === 'approved' && (detachSelf ?? d.path === 'leader');
  const targets = leave ? rows() : [d];
  drop(d, leave, keys.pub);
  const results = await Promise.allSettled(
    targets.map((peer) =>
      net.request(keys, peer, { op: 'personal-forget', leave: d.state === 'approved' && !leave })
    )
  );
  return { ok: true, offline: results.some((r) => r.status === 'rejected') };
}
function handle(d, body, ip, localAddress, keys) {
  if (body.op === 'personal-forget') {
    drop(d, body.leave ?? d.path === 'leader', keys.pub);
    return { ok: true };
  }
  if (body.op === 'personal-ready') {
    check(d.state === 'approved' && body.gid === saved().gid);
    group.ready(d.id);
    return { ok: true };
  }
  check(body.op === 'personal');
  if (
    d.state === 'waiting' &&
    d.path === 'child' &&
    body.accepted === true &&
    body.part === 'info'
  ) {
    admit(d, keys.pub);
    d = get(d.id);
  }
  if (d.state !== 'approved') return { pending: true };
  const p = profile();
  check(p && (body.gid === p.gid || (!body.gid && d.path === 'child')));
  if (ip !== d.ip && net.lan(ip)) alternate.set(d.id, ip);
  if (body.part === 'ep') {
    check(body.gid === p.gid && !group.pending(d.id));
    return require('../ep/source').personalMonth(body.month);
  }
  if (body.part !== 'info') return sync.chunk(body, p);
  if (body.gid && !body.accepted && group.pending(d.id)) group.ready(d.id);
  machines.connected(d.id, localAddress);
  let meta;
  try {
    meta = sync.metadata(p);
  } catch (error) {
    return { error: error.code ? '상대 PC에서 자료를 읽을 수 없습니다.' : error.message };
  }
  return { ...meta, epSource: require('../ep/source').saved().id || null, machine: machines.local(), gid: p.gid, ...group.directory(p, d, keys.pub) };
}
let busy;
async function pull(keys, d) {
  if (d.state === 'incoming' || !get(d.id)) return;
  const initial = d.state === 'waiting';
  if (initial && d.path === 'child') return;
  const old = status.get(d.id);
  const history = {
    last: old?.last,
    matchedAt: old?.matchedAt,
    repaired: old?.repaired,
    repairedAt: old?.repairedAt,
  };
  let connected = false, applied = false;
  try {
    const live = () => {
      const current = get(d.id);
      check(
        current?.public_key === d.public_key &&
          current.state === (applied ? 'approved' : d.state) &&
          (!current.expires || current.expires > Date.now()),
        '연결이 종료되었습니다.'
      );
    };
    const previous = saved();
    const gid = previous?.gid;
    const request = async (part) => {
      live();
      const result = await net.request(keys, d, {
        op: 'personal',
        gid: applied ? saved().gid : gid,
        accepted: initial && !applied,
        ...part,
      });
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
    check(net.validId(remote.gid) && (!previous || remote.gid === gid));
    if (initial)
      check(
        remote.name === d.label &&
          Number.isSafeInteger(remote.slot) &&
          remote.slot >= 0 &&
          (!previous || remote.slot === previous.slot)
      );
    if (other) db.prepare('UPDATE personal_devices SET ip=? WHERE id=?').run(other, d.id);
    machines.remember(d.id, remote.machine);
    const p = previous || {
      gid: remote.gid,
      name: d.label,
      leader: d.public_key,
      slot: remote.slot,
    };
    const result = await sync.receive(p, remote, request, {
      initial,
      resume: initial && !!previous,
      answers: choices.get(d.id),
      live,
      before() {
        live();
        if (initial || choices.has(d.id)) {
          try {
            backup(choices.has(d.id) ? 'conflict' : 'pairing');
          } catch {
            throw Error('적용 전 백업에 실패했습니다. 저장 공간과 백업 폴더를 확인하세요.');
          }
        }
      },
      finish() {
        live();
        if (initial) {
          if (!previous) install(p.gid, p.name, p.leader, p.slot);
          db.prepare("UPDATE personal_devices SET state='approved',expires=0 WHERE id=?").run(d.id);
        }
        if (group.pending(d.id)) group.ready(d.id);
        group.learn(p, d, remote, keys, remove, alternate);
        if (initial) require('../team/settings').setSelfName(p.name);
      },
    });
    if (result?.conflicts) {
      // A confirmed device can spend longer than the code lifetime comparing data.
      if (initial)
        db.prepare('UPDATE personal_devices SET expires=0 WHERE id=? AND expires<>0').run(d.id);
      status.set(d.id, { ...history, at: Date.now(), conflicts: result.conflicts });
      return;
    }
    applied = true;
    if (initial && remote.sender !== undefined)
      await net.request(keys, d, { op: 'personal-ready', gid: p.gid }).catch(() => {});
    if (!get(d.id)) return;
    require('../ep/cache').observe(keys, d, p.gid, remote.epSource);
    choices.delete(d.id);
    const complete = (repaired) => {
      const now = Date.now();
      const local = sync.metadata(p);
      const rev = local.pendingFiles ? undefined : remote.rev;
      if (local.rev === rev) history.matchedAt = now;
      if (repaired) {
        history.repaired = repaired;
        history.repairedAt = now;
      }
      status.set(d.id, { ...history, last: now, at: now, rev });
    };
    if (!result?.transfer) return complete();
    const pending = { ...history, at: Date.now(), progress: result.progress };
    status.set(d.id, pending);
    return async () => {
      try {
        const repaired = await result.transfer();
        if (status.get(d.id) === pending) complete(repaired);
      } catch (error) {
        if (status.get(d.id) === pending)
          status.set(d.id, { ...history, at: Date.now(),
            error: '첨부파일 전송이 중단됐습니다. 다음 동기화에서 다시 시도합니다.' });
      }
    };
  } catch (e) {
    // Never retry an interrupted decision silently after a failed backup
    // or a broken connection. The next comparison must prompt again.
    choices.delete(d.id);
    if (get(d.id))
      status.set(d.id, {
        ...history,
        at: connected ? Date.now() : null,
        error: connected
          ? e.code
            ? '자료를 확인할 수 없어 동기화를 보류했습니다.'
            : e.message
          : '연결 대기 중',
      });
  }
}
async function poll(keys) {
  if (!busy)
    busy = (async () => {
      prune();
      const tasks = [];
      for (const d of rows()) {
        const task = await pull(keys, d);
        if (task) tasks.push(task);
      }
      // Release the metadata lock before awaiting large downloads. The next
      // poll can apply edits even if a previous file is still in flight.
      return { files: Promise.all(tasks.map(task => task())) };
    })().finally(() => {
      busy = null;
    });
  return (await busy).files;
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
  const selected = Object.fromEntries(pending.map((c) => [c.token, answers[c.token]]));
  choices.set(id, { ...choices.get(id), ...selected });
  await poll(keys);
}
module.exports = {
  profile,
  saved,
  rows,
  get,
  needed,
  registered,
  info,
  prune,
  canIssue,
  describe: group.describe,
  plan: group.plan,
  add,
  approve,
  forget,
  handle,
  poll,
  resolve,
};
