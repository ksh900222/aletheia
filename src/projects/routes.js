const db = require('../db');
const net = require('./transport');
const model = require('./model');
const router = require('express').Router();
const { check } = model;
const devices = require('./devices');
let server,
  opening,
  timer,
  pairingCount = 0;
const active = new Map();
function open() {
  if (server?.listening) return Promise.resolve();
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const s = net.serve(devices.keys(), devices.allowed, devices.handle);
    s.on('error', () =>
      reject(Error('공유 포트 3177을 열지 못했습니다. 다른 Aletheia 인스턴스를 확인하세요.'))
    );
    s.listen(net.port, process.env.ALETHEIA_TEST_MEMORY === '1' ? '127.0.0.1' : '0.0.0.0', () => {
      server = s;
      s.unref();
      resolve();
    });
  }).finally(() => {
    opening = null;
  });
  return opening;
}
function closeUnused() {
  if (!pairingCount && !devices.needed() && server) {
    server.close();
    server.closeAllConnections();
    server = null;
  }
}
function sync(peer) {
  if (!active.has(peer.id)) {
    active.set(
      peer.id,
      (async () => {
        try {
          model.update(peer, await devices.read(peer.code, peer.uid));
        } catch (error) {
          model.update(peer, null, error.message);
        }
      })().finally(() => active.delete(peer.id))
    );
  }
  return active.get(peer.id);
}
async function refresh(id) {
  if (devices.needed() && !server) await open().catch((err) => console.warn(err.message));
  await Promise.all([
    devices.personalPoll(),
    ...devices.rows().map(devices.poll),
    ...model
      .peers()
      .filter((p) => p.code && !model.frozen(p.project) && (id === undefined || p.project === id))
      .map(sync),
  ]);
  closeUnused();
}
function start() {
  if (timer) return;
  refresh().catch(console.error);
  let ticks = 0;
  timer = setInterval(() => {
    if (++ticks % 10 === 0) refresh().catch(console.error);
    else {
      closeUnused();
      if (ticks % 2 === 0) devices.personalPoll().catch(console.error);
      for (const d of devices.rows())
        if (d.state === 'waiting') devices.poll(d).catch(console.error);
    }
  }, 3000);
  timer.unref();
}
const network = () => ({
  ...devices.info(),
  addresses: net.addresses(),
  listening: !!server?.listening,
});
router.get('/devices', (req, res) => res.json(network()));
router.get('/', (req, res) => res.json({ projects: model.list(), ...network() }));
router.get('/summary', (req, res) => {
  const projects = model.list().filter((p) => !p.frozenAt);
  const people = projects.flatMap((p) => p.roster);
  const feeds = projects.flatMap((p) => p.members);
  res.json({
    pending: [...devices.rows(), ...require('./personal').rows()].filter(
      (d) => d.state === 'incoming'
    ).length,
    total: people.length,
    online: new Set(feeds.filter((m) => m.state === 'online').map((m) => m.person)).size,
    review: feeds.flatMap((m) => m.links).filter((e) => e.state === 'review').length,
  });
});
const post = (route, fn) =>
  router.post('/' + route, async (req, res) => {
    try {
      const result = await fn(req.body || {});
      res.json(result || { ok: true });
    } catch (e) {
      const reason =
        e.code === 'SQLITE_CONSTRAINT_UNIQUE'
          ? '이미 등록된 프로젝트 또는 업무 관계입니다.'
          : e.code
            ? '프로젝트와 일정을 다시 확인하세요.'
            : e.message;
      res.status(e.status || 400).json({ error: reason });
    }
  });
post('save', model.save);
post('legacy-preview', require('./legacy').preview);
post('legacy-assign', require('./legacy').assign);
async function pairing(work) {
  pairingCount++;
  try {
    await open();
    return await work();
  } finally {
    pairingCount--;
    closeUnused();
  }
}
post('invite', (body) => pairing(() => devices.issue(body)));
post('join', (body) => pairing(() => devices.join(body)));
post('cancel', () => {
  devices.cancel();
  closeUnused();
});
post('approve', async ({ id, personal }) => {
  devices.approve(id, 'incoming', personal === true);
  await refresh();
});
post('forget', async ({ id, leave }) => {
  const result = await devices.forget(id, leave);
  closeUnused();
  return result;
});
post('personal-resolve', (body) => require('./personal').resolve(body, devices.keys()));
post('poll', () => refresh());
const roster = require('./roster');
post('roster', roster.configure);
post('accept-invite', roster.acceptInvite);
post('decline-invite', roster.declineInvite);
post('share-roster', roster.shareAll);
post('remove-member', roster.remove);
post('leave-team', roster.leave);
post('cancel-request', roster.cancelRequest);
post('share', model.share);
post('collaboration', model.setCollaboration);
router.use('/members', require('./memberRoutes'));
post('company-consent', (body) => require('./handoff').approve(body));
post('stop', ({ id }) => {
  require('./handoff').revoke(id);
  check(net.validId(id));
  db.transaction(() => {
    require('./team').cancel(id);
    db.prepare('DELETE FROM device_shares WHERE id=?').run(id);
  })();
});
post('receive', async ({ id, device, uid }) => {
  const rev = model.editable(id).rev;
  const data = await devices.read(device, uid);
  check(model.editable(id).rev === rev, '구성원이 변경됐습니다. 다시 확인하세요.');
  db.transaction(roster.received)(id, device, data);
});
post('refresh', async ({ id }) => {
  model.project(id);
  await refresh(id);
});
post('disconnect', ({ id }) => {
  check(Number.isSafeInteger(id));
  model.disconnect(id);
});
post('remove', ({ id }) => {
  model.editable(id);
  const teams = require('./team');
  let outgoing;
  db.transaction(() => {
    if (teams.role(id)) outgoing = teams.depart(id);
    for (const peer of model.peers()) if (peer.project === id) model.disconnect(peer.id);
    db.prepare('DELETE FROM projects WHERE id=?').run(id);
  })();
  closeUnused();
  if (outgoing) return teams.notify(outgoing);
});
post('link', model.link);
post('unlink', ({ id }) => {
  check(Number.isSafeInteger(id));
  const edge = model.edge(id);
  if (edge) model.editable(model.source(edge.peer).project);
  db.prepare('DELETE FROM project_edges WHERE id=?').run(id);
});
post('decision', async (body) => {
  check(Number.isSafeInteger(body.id));
  const edge = model.edge(body.id);
  check(edge, '업무 연결을 확인하세요.');
  const peer = model.source(edge.peer);
  model.editable(peer.project);
  await sync(peer);
  return model.decide(body);
});
router.use(require('./records').router);
module.exports = { router, start };
