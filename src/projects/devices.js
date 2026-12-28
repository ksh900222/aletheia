const path = require('node:path');
const crypto = require('node:crypto');
const db = require('../db');
const net = require('./transport');
const model = require('./model');
const { check } = model;
const personal = require('./personal');
const machines = require('./personalMachines');
const pendingMs = 10 * 60 * 1000;
let local, invite;
function keys() {
  return (local ??= net.identity(
    path.join(require('../storageRoot'), 'data', 'credentials', 'device.pem')
  ));
}
const rows = () => db.prepare('SELECT * FROM devices').all();
const get = (id) => net.validId(id) && db.prepare('SELECT * FROM devices WHERE id=?').get(id);
const status = new Map();
// A peer whose address changed can still reach our old address. Only
// persist its new address after a fresh authenticated round trip.
const verifying = new Set();
async function verifyAddress(d, ip) {
  if (verifying.has(d.id) || ip === d.ip) return;
  verifying.add(d.id);
  try {
    const result = await net.request(keys(), { ...d, ip }, { op: 'probe' });
    if (result.confirmed === true)
      db.prepare("UPDATE devices SET ip=? WHERE id=? AND public_key=? AND state='approved'").run(
        ip,
        d.id,
        d.public_key
      );
  } catch {
    // Keep the known address if the reverse path is unavailable.
  } finally {
    verifying.delete(d.id);
  }
}
function label(value) {
  check(
    typeof value === 'string' && value.trim() && value.length <= 50,
    '내 표시 이름을 입력하세요.'
  );
  return value.trim();
}
function drop(id) {
  for (const g of db.prepare('SELECT id FROM device_shares WHERE device=?').all(id))
    require('./handoff').revoke(g.id);
  db.transaction(() => {
    // A remote disconnect may end permissions, never delete local history.
    db.prepare("UPDATE project_sources SET code='' WHERE code=?").run(id);
    db.prepare('DELETE FROM devices WHERE id=?').run(id);
  })();
  status.delete(id);
}
function prune() {
  if (invite && invite.expires <= Date.now()) invite = null;
  personal.prune();
  for (const d of rows()) if (d.expires && d.expires <= Date.now()) drop(d.id);
}
function needed() {
  prune();
  return !!invite || personal.needed() || !!db.prepare('SELECT 1 FROM devices').get();
}
function number(d) {
  const key = keys().derive(d.id, d.public_key);
  return crypto
    .createHmac('sha256', key)
    .update('compare')
    .digest('hex')
    .slice(0, 10)
    .toUpperCase()
    .match(/.{5}/g)
    .join(' ');
}
const declines = db.prepare('SELECT source,token FROM project_declines WHERE device=?');
function info() {
  prune();
  const accepted = new Set(db.prepare('SELECT token FROM project_replies').pluck().all());
  return {
    expires: invite?.expires,
    personal: personal.info(number),
    devices: rows().map((d) => {
      const seen = status.get(d.id);
      const online = d.state === 'approved' && !!seen && Date.now() - seen.at < 75000;
      const declined = new Map(declines.all(d.id).map((r) => [r.source, r.token]));
      return {
        id: d.id,
        ip: d.ip,
        label: d.label,
        state: d.state,
        number: number(d),
        online,
        offers: online
          ? seen.offers
              // A declined invitation must not come back as a read-only offer.
              .filter(
                (o) => !declined.has(o.source) || (o.invite && declined.get(o.source) !== o.invite)
              )
              .map(({ source, title, invite, team }) => ({
                source,
                title,
                ...(invite && !accepted.has(invite)
                  ? { invite, ...(team ? { team: true } : {}) }
                  : {}),
              }))
          : [],
      };
    }),
  };
}
function issue({ ip, name, personal: own = false }) {
  check(typeof own === 'boolean', '코드 종류를 확인하세요.');
  personal.canIssue(own);
  check(net.addresses().includes(ip), '사용 가능한 사설망 주소를 선택하세요.');
  const pub = keys().pub;
  const owner = (own ? personal.saved() : personal.profile())?.name;
  invite = {
    name: label(owner || name),
    own,
    id: net.hex(16),
    token: net.hex(32),
    expires: Date.now() + pendingMs,
  };
  return {
    code: `${own ? 'ALM1' : 'AL2'}:${ip}:${invite.id}:${pub}:${invite.token}`,
    expires: invite.expires,
  };
}
function cancel() {
  invite = null;
}
function add({ id, ip, public_key }, name, state) {
  db.prepare('INSERT INTO devices VALUES(?,?,?,?,?,?)').run(
    id,
    public_key,
    ip,
    label(name),
    state,
    Date.now() + pendingMs
  );
}
function approve(id, expected = 'incoming', own = false) {
  prune();
  if (own) return personal.approve(id, keys().pub);
  check(
    net.validId(id) &&
      db
        .prepare("UPDATE devices SET state='approved',expires=0 WHERE id=? AND state=?")
        .run(id, expected).changes,
    '만료되거나 변경된 연결 요청입니다.'
  );
}
function allowed(id, pub) {
  return (
    (invite?.id === id && invite.expires > Date.now()) ||
    get(id)?.public_key === pub ||
    personal.get(id)?.public_key === pub
  );
}
function handle(id, public_key, ip, body, localAddress) {
  prune();
  if (body.op === 'join' || body.op === 'personal-join') {
    const own = body.op === 'personal-join';
    check(invite && invite.id === id && invite.own === own && body.token === invite.token);
    check(!db.prepare('SELECT 1 FROM devices WHERE public_key=?').get(public_key));
    const { name } = invite;
    if (own) {
      const group = personal.describe(keys(), public_key);
      if (!body.mesh && group) return { error: '두 PC 모두 0.2.22 이상으로 업데이트하세요.' };
      let reverse;
      try {
        reverse = personal.plan(group, body.group);
        personal.canIssue(true);
      } catch (error) {
        return { error: error.message };
      }
      const owner = (reverse ? body.group : group)?.name || name;
      personal.add(
        { id, public_key, ip },
        owner,
        'incoming',
        body.machine,
        localAddress,
        body.group,
        reverse
      );
      invite = null;
      return { name: owner, personal: true, mesh: true, group };
    }
    check(!personal.registered(public_key));
    add({ id, public_key, ip }, body.name, 'incoming');
    invite = null;
    return { name };
  }
  const mine = personal.get(id);
  if (mine) {
    check(mine.public_key === public_key);
    return personal.handle(mine, body, ip, localAddress, keys());
  }
  const d = get(id);
  check(d && d.public_key === public_key);
  if (body.op === 'forget') {
    drop(id);
    return { ok: true };
  }
  if (body.op === 'approved' && d.state === 'waiting') approve(id, 'waiting');
  if (get(id).state !== 'approved') return { pending: true };
  if (body.op === 'team-exit') return require('./team').receiveExit(d, body);
  if (body.op === 'team-accepted') {
    check(require('./roster').confirms(id, body.uid, body.reply));
    return poll(d).then(() => ({ ok: true }));
  }
  if (body.op === 'probe') return { confirmed: true };
  if (body.op === 'approved') void verifyAddress(d, ip);
  if (body.op === 'list' || body.op === 'approved')
    return {
      offers: model.offers(id, body.mesh !== true),
      declines: declines.all(id),
      ...(body.mesh === true ? { mesh: require('./team').directory(id) } : {}),
    };
  if (body.op === 'collaboration') return require('./collaboration').handle(d, body);
  if (body.op === 'company') return require('./handoff').handle(id, body);
  check(body.op === 'read' && net.validId(body.uid));
  if (body.reply) check(require('./roster').confirms(id, body.uid, body.reply), 'expired');
  const team = require('./team');
  if (body.expectedTitle !== undefined)
    check(model.offers(id).some((o) => o.source === body.uid && o.title === body.expectedTitle));
  let grant;
  if (body.joinTeam) {
    check(body.reply && body.mesh === true);
    grant = db
      .prepare(
        `SELECT g.id FROM project_invitations i JOIN device_shares g ON g.id=i.grant_id
      JOIN team_hosts h ON h.grant_id=g.id AND h.token=i.token
      WHERE g.device=? AND i.token=?`
      )
      .pluck()
      .get(id, body.reply);
    check(grant);
  }
  return {
    project: model.publish(id, body.uid, grant),
    ...(grant ? { team: true, admission: team.admission(grant) } : {}),
  };
}
async function join({ code, name }) {
  const d = net.parse(code);
  personal.canIssue(d.personal);
  if (!d.personal) check(!personal.registered(d.public_key), '이미 내 컴퓨터로 연결되어 있습니다.');
  check(
    !db.prepare('SELECT 1 FROM devices WHERE public_key=? OR id=?').get(d.public_key, d.id),
    '이미 등록된 기기입니다.'
  );
  keys().derive(d.id, d.public_key);
  const group = d.personal ? personal.describe(keys(), d.public_key) : null;
  const body = d.personal
    ? { op: 'personal-join', token: d.token, machine: machines.local(), mesh: true, group }
    : { op: 'join', name: label(personal.profile()?.name || name), token: d.token };
  let result;
  try {
    result = await net.request(keys(), d, body);
  } catch {
    throw Error(
      '코드가 만료되었거나 이미 사용됐습니다. 사설망과 양쪽 앱의 3177 포트도 확인하세요.'
    );
  }
  if (d.personal) {
    check(!result.error, result.error);
    check(
      result.personal === true && (!group || result.mesh),
      '두 PC 모두 0.2.22 이상으로 업데이트하세요.'
    );
    const reverse = personal.plan(result.group, group);
    personal.add(
      d,
      label(result.name),
      'waiting',
      undefined,
      result.localAddress,
      result.group,
      reverse
    );
    invite = null;
    return;
  }
  add(d, result.name, 'waiting');
}
async function forget(id, leave) {
  if (personal.get(id)) return personal.forget(id, keys(), leave);
  const d = get(id);
  check(d);
  drop(id);
  try {
    await net.request(keys(), d, { op: 'forget' });
  } catch {
    return { offline: true };
  }
  return { ok: true };
}
const polling = new Map();
function poll(d) {
  if (!polling.has(d.id))
    polling.set(
      d.id,
      pollOnce(d).finally(() => polling.delete(d.id))
    );
  return polling.get(d.id);
}
async function pollOnce(d) {
  if (d.state === 'incoming') return;
  try {
    const result = await net.request(keys(), d, {
      op: d.state === 'approved' ? 'approved' : 'list',
      mesh: true,
    });
    if (result.pending || get(d.id)?.public_key !== d.public_key) return;
    const offers = result.offers.map((x) => {
      check(net.validId(x.source));
      const offer = { source: x.source, title: label(x.title) };
      if (net.validId(x.invite)) offer.invite = x.invite;
      if (x.team === true) offer.team = true;
      if (net.validId(x.joined)) offer.joined = x.joined;
      if (net.validId(x.group)) offer.group = x.group;
      if (Array.isArray(x.replies)) offer.replies = x.replies.filter(net.validId);
      return offer;
    });
    if (get(d.id).state === 'waiting') approve(d.id, 'waiting');
    status.set(d.id, { offers, at: Date.now() });
    const roster = require('./roster');
    if (Array.isArray(result.declines)) roster.collectDeclines(d.id, result.declines);
    await roster.collectReplies(d.id, offers);
    if (get(d.id)?.public_key === d.public_key) await require('./team').refresh(d.id, result.mesh);
  } catch {
    status.delete(d.id);
  }
}
async function read(device, uid, reply, joinTeam = false, expectedTitle) {
  const d = get(device);
  check(d?.state === 'approved' && net.validId(uid), '승인한 기기를 확인하세요.');
  const data = await net.request(keys(), d, {
    op: 'read',
    uid,
    reply,
    mesh: true,
    joinTeam,
    expectedTitle,
  });
  if (joinTeam)
    check(data.team === true && data.admission, '양쪽 앱을 0.2.38 이상으로 업데이트하세요.');
  check(get(device)?.state === 'approved' && get(device).public_key === d.public_key);

  if (data.project === null) throw Error('withdrawn');
  const result = net.validate(data.project);
  check(result.source === uid);
  if (joinTeam) result.admission = data.admission;
  return result;
}
async function exchange(device, uid, options, op) {
  const d = get(device);
  check(d?.state === 'approved' && net.validId(uid), 'disconnected');
  const data = await net.request(keys(), d, { ...options, op, uid });
  check(
    get(device)?.state === 'approved' && get(device).public_key === d.public_key,
    'disconnected'
  );
  if (data.error) throw Error(data.error);
  return data;
}
module.exports = {
  // Wake the inviter immediately. A lost notification is retried by the normal poll.
  accepted: (device, uid, reply) =>
    exchange(device, uid, { reply }, 'team-accepted').catch(() => {}),
  company: (device, uid, options) => exchange(device, uid, options, 'company'),
  collaboration: (device, uid, options) => exchange(device, uid, options, 'collaboration'),
  personalPoll: () => (personal.needed() ? personal.poll(keys()) : Promise.resolve()),
  keys,
  allowed,
  handle,
  info,
  needed,
  issue,
  cancel,
  join,
  forget,
  approve,
  read,
  rows,
  poll,
};
