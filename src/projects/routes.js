const db = require('../db');
const net = require('./transport');
const model = require('./model');
const router = require('express').Router();
const { check } = model;
let server, opening, timer;
const active = new Map();
function open() {
  if (server?.listening) return Promise.resolve();
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const s = net.serve(model.publish);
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
  if (!db.prepare('SELECT 1 FROM project_grants').get() && server) {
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
          model.update(peer, await net.read(peer.code));
        } catch (error) {
          model.update(peer, null, error.message);
        }
      })().finally(() => active.delete(peer.id))
    );
  }
  return active.get(peer.id);
}
const refresh = (id) =>
  Promise.all(
    model
      .peers()
      .filter((p) => id === undefined || p.project === id)
      .map(sync)
  );
function start() {
  if (timer) return;
  if (db.prepare('SELECT 1 FROM project_grants').get()) open().catch((err) => console.warn(err.message));
  refresh().catch(console.error);
  timer = setInterval(() => refresh().catch(console.error), 30000);
  timer.unref();
}
router.get('/', (req, res) =>
  res.json({ projects: model.list(), addresses: net.addresses(), listening: !!server?.listening })
);
router.get('/summary', (req, res) => {
  const people = model.list().flatMap((p) => p.members);
  res.json({
    total: people.length,
    online: people.filter((p) => p.state === 'online').length,
    review: people.flatMap((m) => m.links).filter((e) => e.state === 'review').length,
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
      res.status(400).json({ error: reason });
    }
  });
post('save', model.save);
post('invite', async ({ id, ip, label, rev }) => {
  check(net.addresses().includes(ip), '사용 가능한 사설망 주소를 선택하세요.');
  await open();
  try {
    check(model.project(id).rev === rev, '공유 항목을 다시 확인하세요.');
    check(model.own(id).rows.length, '먼저 공유할 내 업무를 선택하세요.');
    const key = model.grant(id, label);
    const { secret } = model.publish(key);
    return { code: `AL1:${ip}:${key}:${secret}` };
  } finally {
    closeUnused();
  }
});
post('stop', ({ id }) => {
  check(typeof id === 'string');
  db.prepare('DELETE FROM project_grants WHERE id=?').run(id);
  closeUnused();
});
post('join', async ({ id, code }) => {
  model.project(id);
  net.parse(code);
  let data;
  try {
    data = await net.read(code);
  } catch {
    throw Error('코드와 공유 PC의 연결 상태를 확인하세요.');
  }
  model.connect(id, code.trim(), data);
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
  model.project(id);
  db.transaction(() => {
    for (const peer of model.peers()) if (peer.project === id) model.disconnect(peer.id);
    db.prepare('DELETE FROM projects WHERE id=?').run(id);
  })();
  closeUnused();
});
post('link', model.link);
post('unlink', ({ id }) => {
  check(Number.isSafeInteger(id));
  db.prepare('DELETE FROM project_edges WHERE id=?').run(id);
});
post('decision', async (body) => {
  check(Number.isSafeInteger(body.id));
  const edge = model.edge(body.id);
  check(edge, '업무 연결을 확인하세요.');
  const peer = model.source(edge.peer);
  await sync(peer);
  return model.decide(body);
});
module.exports = { router, start };
