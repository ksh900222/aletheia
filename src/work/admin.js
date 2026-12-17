const db = require('../db');
const fs = require('node:fs');
const disabled = require('node:path').join(require('../storageRoot'), '.updates-disabled');
const router = require('express').Router();
const access = require('./access'),
  vault = require('./vault')();
const sync = require('../team/sync'),
  cache = require('../team/cache');
const run = (work) => async (req, res) => {
  try {
    res.json((await work(req.body || {})) || { ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
};
router.get('/', (req, res) =>
  res.json({
    autoUpdate: req.desktop ? !fs.existsSync(disabled) : undefined,
    accounts: db
      .prepare('SELECT name,role FROM work_users')
      .all()
      .map((a) => ({
        ...a,
        projects: db
          .prepare('SELECT project FROM viewer_projects WHERE account=?')
          .pluck()
          .all(a.name),
      })),
    trash: db.prepare('SELECT id,label,kind,created FROM work_trash ORDER BY id DESC').all(),
    backups: db.memory ? { items: [] } : vault.list(),
    peers: cache
      .getAllPeerStates()
      .map(({ name, status, lastSuccessAt, lastError }) => ({
        name,
        status,
        lastSuccessAt,
        lastError,
      })),
  })
);
router.post('/updates', (req, res) => {
  if (!req.desktop || !req.isOwner) return res.sendStatus(403);
  if (req.body?.id === 'on') fs.rmSync(disabled, { force: true });
  else if (req.body?.id === 'off') fs.writeFileSync(disabled, '', { mode: 0o600 });
  else return res.sendStatus(400);
  res.json({ ok: true });
});
router.post(
  '/account',
  run(({ name, password, role, projects }) => access.upsert(name, password, role, projects))
);
router.post(
  '/revoke',
  run(({ name }) => {
    db.prepare('DELETE FROM work_users WHERE name=?').run(name);
    access.invalidate(name);
  })
);
router.post(
  '/recover',
  run(({ id }) => require('./trash').restore(id))
);
router.post(
  '/check',
  run(() => {
    vault.integrity(db);
  })
);
router.post(
  '/backup',
  run(() => {
    if (process.env.TEAM_SETTINGS_JSON || process.env.TEAM_PEERS_DB)
      throw Error('사용자 지정 경로는 별도로 백업해주세요.');
    return vault.create(db, require('../team/peerStore').db, { purpose: 'manual' });
  })
);
router.post(
  '/verify-backup',
  run(({ id }) => {
    if (db.memory) throw Error('기본 데이터 경로에서만 검사할 수 있습니다.');
    vault.verify(id);
  })
);
router.post(
  '/restore',
  run(({ id }) => {
    if (db.memory || process.env.TEAM_SETTINGS_JSON || process.env.TEAM_PEERS_DB)
      throw Error('기본 데이터 경로에서만 복원할 수 있습니다.');
    vault.stage(id);
  })
);
router.post(
  '/retry',
  run(async ({ name, accept }) => {
    const peer = require('../team/peerWatcher')
      .getPeers()
      .find((p) => p.name === name);
    if (!peer || cache.getMode() !== 'ON') throw Error('팀 모드를 켜고 등록된 팀원을 확인하세요.');
    await sync.syncPeer(peer, accept === true);
    const result = cache.getPeerState(name);
    if (result.status !== 'ok') throw Error(result.lastError);
  })
);
module.exports = router;
