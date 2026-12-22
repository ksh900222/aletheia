'use strict';
const router = require('express').Router();
const db = require('../db');
const devices = require('../projects/devices');
const personal = require('../projects/personal');
const machines = require('../projects/personalMachines');
const source = require('./source');
const { validMonth } = require('./reader');
const cache = require('./cache');
const peers = db.prepare(`SELECT s.id, s.code, s.uid, s.alias, p.name FROM project_sources s
  JOIN devices d ON d.id=s.code AND d.state='approved' JOIN projects p ON s.project=p.id
  WHERE p.id NOT IN (SELECT project FROM project_freezes) ORDER BY p.name,s.alias`);
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  if (!req.isOwner) return res.sendStatus(403);
  next();
});
router.get('/', (req, res) => {
  const computers = personal
    .rows()
    .filter((d) => d.state === 'approved')
    .map((d) => {
      const m = machines.peer(d);
      return {
        key: 'personal-' + d.id,
        label: ['내 컴퓨터', m.hostname || m.id, m.os, d.ip].filter(Boolean).join(' · '),
      };
    });
  const team = peers.all().map((s) => ({ key: 'team-' + s.id, label: s.name + ' · ' + s.alias }));
  res.json({ local: source.status(), computers, team });
});
router.post('/', async (req, res) => {
  const { action } = req.body || {};
  if (!req.is('application/json') || Object.keys(req.body || {}).some((k) => k !== 'action'))
    return res.sendStatus(400);
  try {
    await source.configure(action);
    res.sendStatus(204);
  } catch (e) {
    res.status(400).json({ error: e.code ? '이 PC의 설정 저장 권한을 확인하세요.' : e.message });
  }
});
async function remote(key, month) {
  if (key.startsWith('personal-')) {
    const d = personal.get(key.slice(9));
    const gid = personal.profile()?.gid;
    if (!gid || d?.state !== 'approved') return;
    return cache.fetchMonth(devices.keys(), d, gid, month);
  }
  const peer = peers.all().find((s) => 'team-' + s.id === key);
  if (!peer) return;
  const result = await devices.collaboration(peer.code, peer.uid, { part: 'ep', month });
  if (peers.all().some((s) => s.id === peer.id && s.code === peer.code && s.uid === peer.uid))
    return result;
}
router.get('/reminders', (req, res) => {
  res.json(require('./reminders').list());
});
router.get('/:key/:month', async (req, res) => {
  const { key, month } = req.params;
  if (!validMonth(month)) return res.sendStatus(400);
  try {
    const result = key === 'local' ? source.month(month) : await remote(key, month);
    if (result?.month === month && Array.isArray(result.days)) return res.json(result);
    if (result?.offlineMissing)
      return res
        .status(404)
        .json({ error: '원본 PC가 오프라인이며 이 달에 저장된 근무표가 없습니다.' });
    if (key === 'local')
      return res.status(404).json({
        error: result.error === 'unavailable' ? '이 PC의 EP DB를 연결하세요.' : result.error,
      });
  } catch {}
  res
    .status(404)
    .json({ error: 'EP 자료를 조회할 수 없습니다. 원본 PC의 연결 상태와 공개 설정을 확인하세요.' });
});
module.exports = router;
