const path = require('path');
const express = require('express');

if (require.main === module && process.env.ALETHEIA_TEST_MEMORY!=='1' &&
    !process.env.TEAM_PEERS_DB && !process.env.TEAM_SETTINGS_JSON) require('./work/vault')().apply();
const db = require('./db');

const categoriesRouter = require('./routes/categories');
const schedulesRouter = require('./routes/schedules');
const dependenciesRouter = require('./routes/dependencies');
const reportsRouter = require('./routes/reports');
const attachmentsRouter = require('./routes/attachments');
const tasksRouter = require('./routes/tasks');
const sprintGroupsRouter = require('./routes/sprint_groups');
const archiveRouter = require('./routes/archive');
const collabLinksRouter = require('./routes/collab_links');
const scheduler = require('./engine/scheduler');
const holidays = require('./holidays');
const teamSettings = require('./team/settings');
const peerWatcher = require('./team/peerWatcher');
const peerBroadcaster = require('./team/peerBroadcaster');
const teamRouter = require('./routes/team');
const exporter = require('./team/exporter');
const teamEvents = require('./team/events');
const backup = require('./backup');

const app = express();
// PORT — defaults to 3000. Override with PORT=4000 node src/server.js.
const PORT = Number(process.env.PORT) || 3000;
const {localHost,localClient}=require('./webAddress');
// Override with HOST=127.0.0.1 to keep localhost-only access.
const HOST = process.env.HOST || '0.0.0.0';
app.use((req,res,next)=>{
 if(!localHost(req))return res.sendStatus(403);
 next();
});

app.use(express.json({ limit: '1mb' }));

// DB 변경 이벤트 자동 emit — mutating 요청이 2xx 로 응답 마무리되는 시점에
// SSE 이벤트 'db_changed' 를 한 번 발사. 다른 탭/브라우저의 EventSource 가
// 즉시 받아 본인 데이터를 새로고침 (frontend 의 checkAndReloadIfChanged
// 트리거). 같은 요청을 보낸 탭도 함께 받지만 frontend 가 version 비교로
// no-op 처리하므로 무해.
app.use((req, res, next) => {
  const m = req.method;
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return next();
  res.on('finish', () => {
    if (!res.locals.preview && res.statusCode >= 200 && res.statusCode < 300) {
      try {
        teamEvents.record('db_changed', {
          method: m,
          path: req.path,
        });
      } catch (e) {
        console.warn('[events] db_changed emit 실패:', e && e.message);
      }
    }
  });
  next();
});

// Only the host owns the planner. Legacy web viewers may be granted
// read or comment access. Project codes never grant access to this API.
function addresses(name) {
  return new Set((process.env[name] || '').split(',').map(ip => ip.trim()).filter(Boolean));
}
const COMMENT_ALLOWLIST = addresses('COMMENT_ALLOWLIST');
const READ_ALLOWLIST = addresses('READ_ALLOWLIST');

function clientIp(req) {
  // No proxy is configured, so trust the direct peer address. Strip the
  // IPv4-mapped IPv6 prefix (`::ffff:1.2.3.4`) so v4 literals match.
  let ip = (req.socket && req.socket.remoteAddress) || '';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip;
}

function canWrite(req) {
  return req.isOwner;
}

// 코멘트 가능 권한: canWrite 또는 COMMENT_ALLOWLIST 에 등록된 IP.
function canComment(req) {
  if (canWrite(req)) return true;
  return COMMENT_ALLOWLIST.has(clientIp(req));
}

// 코멘트 작성자 이름. canWrite (호스트 운영자) 는 self.name 으로, 외부
// COMMENT_ALLOWLIST IP 는 "외부(<ip>)" 로 식별. 이 값이 author 컬럼에 들어가고,
// 본인 코멘트 매칭 (수정/삭제 권한, 「내 코멘트 N」 배지) 의 기준이 된다.
function commentAuthor(req) {
  if (canWrite(req)) {
    const self = teamSettings.get().self;
    return (self && self.name) || '';
  }
  return `외부(${clientIp(req)})`;
}

// 모든 요청에 권한 / IP / 작성자 식별을 부착. 하위 라우터 (team.js 등) 가
// canWrite/canComment 를 자기들 모듈에서 다시 계산할 필요 없이 req 만 보면 됨.
app.use((req, res, next) => {
  req.clientIp = clientIp(req);
  req.isOwner = localClient(req) && peerWatcher.getLocalIPs().has(req.clientIp);
  req.canWrite = canWrite(req);
  req.canComment = canComment(req);
  req.commentAuthor = commentAuthor(req);
  next();
});

require('./work/access').mount(app);
// Isolate the viewer from all personal, legacy and administrative routes.
app.use((req,res,next)=>{
 if (req.isOwner || (!req.desktop && process.env.ALETHEIA_LEGACY_TEAM==='1'))return next();
 return require('./projects/viewer')(req,res,()=>res.sendStatus(403));
});

// The user controls their local planner even when the optional legacy LAN
// server is in use. Legacy participants may read or comment, never edit.
app.use((req,res,next)=>{
  if (req.isOwner) return next();
  req.canWrite=false;
  if (process.env.ALETHEIA_LEGACY_TEAM !== '1') return res.status(403).json({error:'personal_workspace'});
  if (/^\/api\/team\/(version|snapshot|full-archive|peer-update|peer-remove-received|comment(?:-edit|-remove)?-in|task-request-in|task-response-in|task-statuses-for-sender)$/.test(req.path)) return next();
  if (/^\/api\/team\/merged\/?$/i.test(req.path)) return res.status(403).json({error:'owner_only'});
  if (!req.account && !canRead(req) && /^\/(api|uploads)(\/|$)/i.test(req.path))
    return res.status(403).json({error:'login_required'});
  next();
});

// 첨부 다운로드 권한: canWrite 또는 COMMENT_ALLOWLIST 또는 READ_ALLOWLIST
// 등록된 team peer 도 다운로드 가능.
function canRead(req) {
  if(req.account)return true;
  if (canComment(req)) return true;
  const ip = clientIp(req);
  if (READ_ALLOWLIST.has(ip)) return true;
  return peerWatcher.getPeers().some((p) => p.host === ip);
}

// Identity endpoint — the frontend calls this on boot to decide whether to
// surface write affordances. Defined before the write guard so it's always
// reachable (it's a GET, so the guard would let it through anyway, but being
// explicit avoids future mistakes).
app.get('/api/auth/me', (req, res) => {
  res.json({
    ip: clientIp(req),
    isOwner: req.isOwner,
    draftScope: req.isOwner ? db.prepare('SELECT epoch FROM sync_revision').pluck().get() : undefined,
    desktop: !!req.desktop && req.isOwner,
    version: req.isOwner ? require('../package.json').version : undefined,
    recovered: !!req.desktop && req.isOwner && process.env.ALETHEIA_RECOVERY === '1',
    legacyTeam: process.env.ALETHEIA_LEGACY_TEAM === '1' && !req.desktop,
    account: req.account?.name,
    canWrite: req.canWrite,
    canComment: req.canComment,
    commenterName: req.commentAuthor,
  });
});

// 본인 DB 변경 감지용 fingerprint endpoint. 프론트엔드가 탭 복귀·폴링 시
// 이 값과 lastSeenVersion 을 비교해 다를 때만 본인 데이터를 다시 fetch.
// 공유 테이블 변경 시 같은 트랜잭션에서 revision 이 증가한다.
// 공동작업 링크는 팀원에게 공유되지 않으므로 peer 용 /api/team/version 이 아닌
// 이 본인 탭 전용 fingerprint 에만 덧붙인다.
app.get('/api/version', (req, res) => {
  res.json({ version: `${exporter.computeVersion()}::cl${collabLinksRouter.computeVersion()}` });
});

// /api/team/comment-{out,edit-out,remove-out} 가드 — 본인 UI 가 코멘트를
// 작성·편집·삭제할 때 사용하는 라우트. 원래 team router 는 IP 가드 없이
// 마운트되지만, 이 세 엔드포인트는 외부에서 임의로 호출 못 하게 canComment
// 로 제한 (COMMENT_ALLOWLIST + 본인 LAN IP 또는 댓글 계정).
const COMMENT_OUT_PATHS = new Set([
  '/api/team/comment-out',
  '/api/team/comment-edit-out',
  '/api/team/comment-remove-out',
]);
app.use((req, res, next) => {
  if (req.method !== 'POST') return next();
  if (!COMMENT_OUT_PATHS.has(req.path.toLowerCase().replace(/\/$/,''))) return next();
  if (req.canComment) return next();
  return res.status(403).json({ error: 'forbidden_comment_from_ip', ip: clientIp(req) });
});

// Team router is mounted BEFORE the IP write-guard so cross-peer endpoints
// (peer-update, etc.) can be reached from any team-member IP. The router
// enforces shared-token auth on those endpoints internally.
app.use('/api/team', teamRouter);

app.use((req, res, next) => {
  const m = req.method;
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return next();
  if (req.canWrite) return next();
  res.status(403).json({ error: 'forbidden_write_from_ip', ip: clientIp(req) });
});

// Preserve the read-only flag of installations frozen before 0.2.4.
app.use((req, res, next) => {
  const m = req.method;
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return next();
  // Owners can always withdraw access, including after closing a project.
  if (req.isOwner && ['/api/work/projects/stop','/api/work/projects/disconnect','/api/work/projects/forget','/api/work/projects/cancel'].includes(req.path)) return next();
  if (teamSettings.isFrozen()) {
    return res.status(423).json({
      error: 'project_frozen',
      frozenAt: teamSettings.get().frozenAt,
    });
  }
  next();
});

// Old clients must never lock the whole installation.
app.post('/api/admin/freeze', require('./projects/records').freeze);
app.get('/api/admin/freeze-status', (req,res)=>{
  if(!req.isOwner) return res.sendStatus(403);
  const id=Number(req.query.project);
  const frozenAt=Number.isSafeInteger(id) && require('./projects/model').frozen(id);
  res.json({frozen:teamSettings.isFrozen() || !!frozenAt, frozenAt:frozenAt || teamSettings.get().frozenAt, legacy:teamSettings.isFrozen()});
});

app.use('/api/ep', require('./ep/routes'));
app.use('/api/work', require('./work/routes'));
app.use('/api', require('./projects/home').mount);
app.use('/api/categories', categoriesRouter);
app.use('/api/schedules', schedulesRouter);
app.use('/api/dependencies', dependenciesRouter);
app.use('/api/reports', reportsRouter);
app.use('/api', attachmentsRouter); // exposes /api/reports/:id/attachments/* and /api/attachments/:id
// 업무요청 (보낸·받은 내역 포함) 은 민감 정보 → canWrite 만 접근 가능.
// COMMENT/READ 등급 IP 와 일반 LAN 사용자는 GET 목록도 차단. team router 의
// task-request-in / task-response-in 은 별도 (token 인증으로 cross-peer 만).
app.use('/api/tasks', (req, res, next) => {
  if (req.isOwner) return next();
  return res.status(403).json({ error: 'forbidden_tasks_from_ip', ip: clientIp(req) });
}, tasksRouter);
app.use('/api/sprint-groups', sprintGroupsRouter);
app.use('/api/archive', (req,res,next)=>{
  if(!req.isOwner) return res.sendStatus(403);
  if(!/^\/peers(?:\/|$)/.test(req.path) && (req.desktop || process.env.ALETHEIA_LEGACY_TEAM !== '1'))
    return res.status(410).json({error:'데이터 보관에서 프로젝트를 선택하세요.'});
  next();
}, archiveRouter);
// 공동작업 링크 (Teams 채팅 링크 등) 도 개인 메모 성격 → canWrite 만 접근 (GET 포함).
app.use('/api/collab-links', (req, res, next) => {
  if (req.isOwner) return next();
  return res.status(403).json({ error: 'forbidden_collab_from_ip', ip: clientIp(req) });
}, collabLinksRouter);

app.post('/api/recompute', (req, res) => {
  res.json(scheduler.recomputeAll(req.home?.project));
});

app.get('/api/holidays', (req, res) => {
  res.json(holidays.getMerged());
});
app.post('/api/holidays/refresh', async (req, res) => {
  await holidays.refresh();
  res.json(holidays.getMerged());
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, ts: new Date().toISOString() });
});

// Serve uploaded attachments at /uploads/<filename>. Restricted to local
// machine + registered team peers (canRead) — non-program LAN hosts denied.
// Content-Disposition uses DB display_name so Save As matches the UI name.
app.use('/uploads', (req, res, next) => {
  if (!canRead(req)) {
    return res.status(403).json({ error: 'forbidden_read_from_ip', ip: clientIp(req) });
  }
  next();
}, attachmentsRouter.serveUploads);

// Bundled SQLite reader. Company files stay in a local browser worker.
for(const name of ['sql-wasm.js','sql-wasm.wasm'])app.get('/reader/'+name,(req,res)=>{
  if(!req.isOwner)return res.sendStatus(403);
  res.sendFile(path.join(path.dirname(require.resolve('sql.js')),name));
});
app.use(express.static(path.resolve(__dirname, '..', 'public')));

app.use((err, req, res, next) => {
  if (err.message === 'schedule_constraints_unstable' || err.message === 'schedule_date_overflow') {
    return res.status(409).json({ error: err.message });
  }
  console.error(err);
  res.status(500).json({ error: 'internal_error' });
});

// Importing the Express app for tests should not start peer discovery,
// announcements, backups or external holiday requests.
module.exports = app;
module.exports.startServer = startServer;
if (require.main === module) startServer();

function startServer(listener) {
  // Korean holiday cache: load from disk, then schedule daily refresh.
  holidays.load();
  if (process.env.ALETHEIA_OFFLINE !== '1') holidays.scheduleDaily();

  // Team peer config — peerWatcher delegates to peerStore (SQLite). Migration
  // from legacy CSV runs inside start() if the DB is empty. peerBroadcaster
  // hooks onChange AFTER start() so the migration's bulk-upsert isn't sent out.
  teamSettings.load();
  peerWatcher.start();
  require('./projects/routes').start();
  if (process.env.ALETHEIA_LEGACY_TEAM === '1' && !listener) {
    peerBroadcaster.init();
    // Auto-add the operator's own machine to the peer list (host = primary LAN
    // IP, port = self.port, name = self.name) and mark stale self-shaped rows
    // for cleanup. Runs AFTER broadcaster.init so any changes also propagate
    // outward (a rename here cascades to remote peer lists, fixing the recurring
    // origin_mismatch caused by stale names elsewhere).
    peerWatcher.ensureSelfPeer();
    // Boot-time announcement: push my current peer list to every peer once. This
    // catches peers that were offline when I made local changes, and bootstraps
    // new instances that don't yet know what I know. Fire-and-forget — failures
    // just mean those peers will catch up next time someone changes something.
    setImmediate(() => {
      peerBroadcaster.announceCurrentList()
        .catch((e) => console.warn('[team] boot announce 오류:', e.message));
    });
  }

  // 4시간 주기 자동 백업 (보관 72시간) — C-7 정책.
  backup.start();

  // Graceful shutdown — WAL checkpoint 후 DB close. WAL 파일 비워두면 다음 부팅 빠름.
  function shutdown(signal) {
    console.log(`[server] ${signal} 수신 — 정리 중...`);
    try { backup.stop(); } catch {}
    try {
      db.pragma('wal_checkpoint(TRUNCATE)');
      db.close();
      console.log('[server] WAL checkpoint + DB close 완료');
    } catch (e) {
      console.error('[server] shutdown 중 오류:', e.message);
    }
    process.exit(0);
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT',  () => shutdown('SIGINT'));

  // The desktop launcher has already reserved its port before opening SQLite.
  if (listener) return listener;
  return app.listen(PORT, HOST, () => {
    if (process.env.ALETHEIA_OPEN_BROWSER === '1' && ['127.0.0.1','0.0.0.0'].includes(HOST))
      require('./desktop').openBrowser('http://127.0.0.1:' + PORT).catch(err => console.warn(err.message));
    console.log(`project_planner listening on http://${HOST}:${PORT}`);
    if (HOST === '0.0.0.0') {
      console.log(`  (also reachable from other devices on this network)`);
    }
    const autoIps = Array.from(peerWatcher.getLocalIPs()).filter((s) => s !== 'localhost');
    console.log(`[server] write 자동 허용 (자기 PC IP): ${autoIps.join(', ')}`);
    if (COMMENT_ALLOWLIST.size > 0) {
      console.log(`[server] comment+다운로드 허용: ${Array.from(COMMENT_ALLOWLIST).join(', ')}`);
    }
    if (READ_ALLOWLIST.size > 0) {
      console.log(`[server] read-only 허용 (다운로드만): ${Array.from(READ_ALLOWLIST).join(', ')}`);
    }
  });
}
