'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const host = '127.0.0.1'; // browser URL and existing instance probes stay local
const { localHost, localClient } = require('./webAddress');

function openBrowser(url) {
  if (process.env.ALETHEIA_NO_BROWSER === '1') return Promise.resolve();
  const [command, ...args] =
    process.platform === 'win32'
      ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
      : process.platform === 'darwin'
        ? ['/usr/bin/open', url]
        : ['xdg-open', url];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', windowsHide: true });
    // A desktop opener may stay attached to the browser until its last window closes.
    child.unref();
    const timer = setTimeout(resolve, 1500);
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(Error('브라우저 열기 실패 · ' + url));
    });
  });
}

function probe(port, key, root) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host, port, path: '/api/desktop/status', agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode === 200 && res.headers['x-aletheia-instance'] === key);
    });
    const timer = setTimeout(() => {
      // A long SQLite restore can temporarily block the first app's event loop.
      // Never open that same data directory again on a different port.
      const file = path.join(root, '.desktop-port');
      if (fs.existsSync(file) && Number(fs.readFileSync(file, 'utf8')) === port) {
        reject(Error('기존 앱이 응답하지 않습니다. 복원 중이면 잠시 후 다시 열어주세요.'));
      }
      req.destroy();
    }, 10000);
    req.on('close', () => clearTimeout(timer));
    req.on('error', () => resolve(false));
  });
}

function bind(server, port, address = host) {
  return new Promise((resolve, reject) => {
    const failed = (err) => {
      server.off('listening', ready);
      if (err.code === 'EADDRINUSE' || err.code === 'EACCES') resolve(false);
      else reject(err);
    };
    const ready = () => {
      server.off('error', failed);
      resolve(true);
    };
    server.once('error', failed).once('listening', ready).listen(port, address);
  });
}

// On macOS a wildcard socket can coexist with a process already bound to
// loopback. Check that the address used by our own browser is free as well.
async function reserve(server, port) {
  const address = process.env.HOST || '0.0.0.0';
  if (address === '0.0.0.0' && port) {
    const guard = require('node:net').createServer((socket) => socket.destroy());
    if (!(await bind(guard, port))) return false;
    await new Promise((resolve) => guard.close(resolve));
  }
  return bind(server, port, address);
}
async function ready(root, url) {
  await openBrowser(url);
  const ack = process.env.ALETHEIA_ACK;
  if (/^\.launch-\d+$/.test(ack)) fs.writeFileSync(path.join(root, ack), url);
}

// Record only a packaged runtime that actually opened the database and started.
// A second click that merely reopened the previous version is not an upgrade.
function runtimeId(root) {
  const dir = path.dirname(__dirname);
  return path.dirname(dir) === path.join(fs.realpathSync(root), 'runtime') &&
    /^[a-f0-9]{20}$/.test(path.basename(dir))
    ? path.basename(dir)
    : null;
}

async function recover(root, error) {
  const marker = path.join(root, '.last-good');
  const current = runtimeId(root);
  if (!current || !error.previousRelease || process.env.ALETHEIA_RECOVERY || !fs.existsSync(marker))
    throw error;
  const id = fs.readFileSync(marker, 'utf8');
  if (!/^[a-f0-9]{20}$/.test(id) || id === current) throw error;
  const dir = path.join(root, 'runtime', id);
  if (
    !fs.existsSync(path.join(dir, '.ready')) ||
    JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version !== error.previousRelease
  )
    throw error;
  try {
    fs.writeFileSync(path.join(root, 'runtime', current, '.rejected'), String(Date.now()));
  } catch (err) {
    console.warn('[upgrade]', err.message);
  }
  console.error(error);
  console.warn('[upgrade] 이전 버전으로 복구합니다.', error.previousRelease);
  const child = spawn(path.join(dir, path.basename(process.execPath)), ['src/desktop.js'], {
    cwd: dir,
    windowsHide: true,
    stdio: 'inherit',
    env: { ...process.env, ALETHEIA_RECOVERY: '1' },
  });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(error)));
  });
}

async function launch({ ephemeral = false } = {}) {
  if (!process.env.ALETHEIA_HOME) throw Error('데스크톱 앱의 데이터 폴더를 지정해주세요.');
  const root = require('./storageRoot');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const key = createHash('sha256').update(fs.realpathSync(root)).digest('hex');
  const file = path.join(root, '.desktop-port');
  const previous = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : 0;
  // Integration tests reserve a real listener on an OS-assigned port. They
  // must never probe the synchronous updater's guard or unrelated services.
  const ports = ephemeral ? [0] : Array.from({ length: 32 }, (_, i) => 3000 + i);
  if (ephemeral ? previous > 0 : ports.includes(previous)) ports.unshift(previous);
  let app, port;
  const server = http.createServer((req, res) => {
    if (!localHost(req)) return res.writeHead(403).end();
    if (req.url.startsWith('/api/desktop/') && !localClient(req)) return res.writeHead(403).end();
    if (req.url === '/api/desktop/status' && req.method === 'GET') {
      return res
        .writeHead(200, { 'X-Aletheia-Instance': key, 'Cache-Control': 'no-store' })
        .end('ready');
    }
    if (req.url === '/api/desktop/quit') {
      if (
        req.method !== 'POST' ||
        req.headers.origin !== 'http://' + req.headers.host ||
        req.headers['x-aletheia'] !== 'quit'
      )
        return res.writeHead(403).end();
      res.once('finish', () => {
        server.close();
        process.emit('SIGTERM', 'SIGTERM');
      });
      return res.writeHead(204).end();
    }
    req.desktop = true;
    app(req, res);
  });
  for (port of new Set(ports)) {
    // Only the process that acquired the port may restore a backup or open the DB.
    if (!(await reserve(server, port))) {
      if (!(await probe(port, key, root))) continue;
      const url = 'http://' + host + ':' + port;
      console.log('REOPEN ' + url);
      await ready(root, url);
      return;
    }
    port = server.address().port;
    const url = 'http://' + host + ':' + port;
    fs.writeFileSync(file, String(port));
    process.env.HOST ||= '0.0.0.0';
    process.env.PORT = String(port);
    if (
      !process.env.TEAM_PEERS_DB &&
      !process.env.TEAM_SETTINGS_JSON &&
      process.env.ALETHEIA_TEST_MEMORY !== '1'
    )
      require('./work/vault')().apply();
    try {
      app = require('./server');
    } catch (error) {
      await new Promise((resolve) => server.close(resolve));
      return recover(root, error);
    }
    app.startServer(server);
    const id = runtimeId(root);
    if (id) {
      const marker = path.join(root, '.last-good');
      const tmp = marker + '.' + process.pid;
      fs.writeFileSync(tmp, id, { mode: 0o600 });
      fs.renameSync(tmp, marker);
    }
    console.log('READY ' + url);
    await ready(root, url);
    return;
  }
  throw Error('사용 가능한 로컬 포트가 없습니다.');
}
if (require.main === module)
  launch().catch((err) => {
    console.error(err);
    process.exit(1);
  });
module.exports = { bind, openBrowser, launch };
