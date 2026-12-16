const db = require('../db');
const crypto = require('node:crypto');
const scrypt = require('node:util').promisify(crypto.scrypt);
const sessions = new Map(),
  attempts = new Map();
const get = db.prepare('SELECT * FROM work_users WHERE name=?');
const cookie = (req) => req.headers.cookie?.match(/(?:^|;\s*)aletheia=([a-f0-9]{64})(?:;|$)/)?.[1];
const lifetime = 8 * 3600 * 1000;
function prune() {
  const now = Date.now();
  for (const map of [attempts, sessions])
    for (const [key, v] of map) if (v.until <= now) map.delete(key);
}
async function upsert(name, password, role, projects = []) {
  if (
    typeof name !== 'string' ||
    !/^[\p{L}\p{N}._@-]{1,64}$/u.test(name) ||
    !['read', 'comment'].includes(role) ||
    typeof password !== 'string' ||
    password.length < 12 ||
    password.length > 200
  )
    throw Error('계정명과 12~200자 비밀번호를 확인하세요.');
  if (!Array.isArray(projects) || !projects.every(Number.isSafeInteger))
    throw Error('프로젝트를 선택하세요.');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await scrypt(password, salt, 64)).toString('hex');
  db.transaction(() => {
    db.prepare('INSERT OR REPLACE INTO work_users(name,role,salt,hash) VALUES(?,?,?,?)').run(
      name,
      role,
      salt,
      hash
    );
    db.prepare("INSERT OR IGNORE INTO schema_migrations(name) VALUES ('require_remote_login')").run();
    db.prepare('DELETE FROM viewer_projects WHERE account=?').run(name);
    for (const id of new Set(projects))
      db.prepare('INSERT INTO viewer_projects VALUES(?,?)').run(name, id);
  })();
  invalidate(name);
}
function invalidate(name) {
  for (const [key, s] of sessions) if (s.name === name) sessions.delete(key);
}
function mount(app) {
  app.use((req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin) {
      try {
        if (new URL(req.headers.origin).host !== req.headers.host) throw Error();
      } catch {
        return res.status(403).json({ error: 'origin_mismatch' });
      }
    }
    prune();
    const active = sessions.get(cookie(req));
    if (active && active.ip === req.clientIp) req.account = get.get(active.name);
    next();
  });
  app.post('/session/login', async (req, res, next) => {
    const { name, password } = req.body || {};
    const a = attempts.get(req.clientIp) || { n: 0, until: Date.now() + 60000 };
    attempts.set(req.clientIp, a);
    if (++a.n > 8) return res.sendStatus(429);
    if (typeof name !== 'string' || typeof password !== 'string' || password.length > 200)
      return res.sendStatus(400);
    const user = get.get(name);
    try {
      const digest = await scrypt(password, user?.salt || 'no-user', 64);
      if (
        !user ||
        !crypto.timingSafeEqual(digest, Buffer.from(user.hash, 'hex')) ||
        get.get(name)?.hash !== user.hash
      )
        return res.sendStatus(401);
      const token = crypto.randomBytes(32).toString('hex');
      sessions.set(token, { name, ip: req.clientIp, until: Date.now() + lifetime });
      attempts.delete(req.clientIp);
      res
        .cookie('aletheia', token, {
          httpOnly: true,
          sameSite: 'strict',
          secure: req.secure,
          maxAge: lifetime,
        })
        .sendStatus(204);
    } catch (e) {
      next(e);
    }
  });
  app.post('/session/logout', (req, res) => {
    sessions.delete(cookie(req));
    res.clearCookie('aletheia').sendStatus(204);
  });
  app.use((req, res, next) => {
    if (req.isOwner) return next();
    // These handlers validate the team token independently of browser accounts.
    if (
      /^\/api\/team\/(version|snapshot|full-archive|peer-update|peer-remove-received|comment(?:-edit|-remove)?-in|task-request-in|task-response-in|task-statuses-for-sender)$/.test(
        req.path
      )
    )
      return next();
    const required =
      process.env.ALETHEIA_REQUIRE_LOGIN === '1' ||
      db.prepare("SELECT 1 FROM schema_migrations WHERE name='require_remote_login'").get();
    if (required && !req.account) {
      if (req.path === '/' || req.path === '/index.html') return res.redirect('/login.html');
      if (/^\/(api|uploads)(\/|$)/i.test(req.path))
        return res.status(401).json({ error: 'login_required' });
    }
    if (req.account) {
      req.canWrite = false;
      req.canComment = ['edit', 'comment'].includes(req.account.role);
      req.commentAuthor = req.account.name;
      if (/^\/api\/(admin|archive|tasks|collab-links)(\/|$)/i.test(req.path))
        return res.status(403).json({ error: 'owner_only' });
    }
    next();
  });
}
module.exports = { mount, upsert, invalidate };
