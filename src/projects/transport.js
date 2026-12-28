// This listener handles pairing, project reads and scoped comments. The planner
// and personal editing APIs are never mounted on this socket.
const http = require('node:http');
const crypto = require('node:crypto');
const { isIPv4 } = require('node:net');
const os = require('node:os');
const date = require('../isoDate');
const maxBytes = 8 * 1024 * 1024;
const hex = (n) => crypto.randomBytes(n).toString('hex');
const port = 3177;
function lan(ip) {
  return isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|127\.0\.0\.1$)/.test(ip);
}
function addresses() {
  return [
    ...new Set(
      Object.values(os.networkInterfaces())
        .flat()
        .filter((a) => a && !a.internal && lan(a.address))
        .map((a) => a.address)
    ),
  ];
}
function validate(data) {
  if (
    !data ||
    typeof data.source !== 'string' ||
    !/^([0-9a-f]{32})$/.test(data.source) ||
    typeof data.alias !== 'string' ||
    !data.alias.trim() ||
    data.alias.length > 50 ||
    !Array.isArray(data.rows) ||
    // Legacy imports can exceed the old manual picker limit. Packets are still capped at 8 MiB.
    data.rows.length > 20000
  )
    throw Error('공유 형식 오류');
  const ids = new Set();
  const rows = data.rows.map((r) => {
    if (
      !Number.isSafeInteger(r?.id) ||
      r.id <= 0 ||
      ids.has(r.id) ||
      typeof r.title !== 'string' ||
      !r.title.trim() ||
      [...r.title].length > 500 ||
      !['not_started', 'pending', 'in_progress', 'done', 'blocked'].includes(r.status) ||
      ![r.planned_start, r.planned_end, r.actual_start, r.actual_end].every(date) ||
      r.planned_end < r.planned_start ||
      r.actual_end < r.actual_start
    )
      throw Error('공유 일정 오류');
    ids.add(r.id);
    const { id, title, status, planned_start, planned_end, actual_start, actual_end } = r;
    return { id, title, status, planned_start, planned_end, actual_start, actual_end };
  });
  return { source: data.source, alias: data.alias, rows };
}
// Only authenticated encrypted device requests reach application handlers.
const validId = (id) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
function parse(code) {
  const m =
    typeof code === 'string' &&
    code.length < 200 &&
    /^(AL2|ALM1):([\d.]+):([a-f0-9]{32}):([\w-]{43}):([a-f0-9]{64})$/.exec(code.trim());
  if (!m || !lan(m[2])) throw Error('연결 관리에서 새로 발급한 AL2 또는 ALM1 코드를 입력하세요.');
  return { ip: m[2], id: m[3], public_key: m[4], token: m[5], personal: m[1] === 'ALM1' };
}
function identity(path) {
  const fs = require('node:fs');
  if (!fs.existsSync(path)) {
    fs.mkdirSync(require('node:path').dirname(path), { recursive: true, mode: 0o700 });
    const { privateKey } = crypto.generateKeyPairSync('x25519');
    fs.writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      mode: 0o600,
      flag: 'wx',
    });
  }
  const key = crypto.createPrivateKey(fs.readFileSync(path));
  const pub = crypto.createPublicKey(key).export({ format: 'jwk' }).x;
  function derive(id, other) {
    if (!validId(id) || typeof other !== 'string' || !/^[\w-]{43}$/.test(other))
      throw Error('기기 정보 오류');
    const publicKey = crypto.createPublicKey({
      key: { kty: 'OKP', crv: 'X25519', x: other },
      format: 'jwk',
    });
    const x = Buffer.from(other, 'base64url');
    if (other === pub || x[31] >= 128 || x.toString('base64url') !== other)
      throw Error('다른 기기의 코드를 사용하세요.');
    const shared = crypto.diffieHellman({ privateKey: key, publicKey });
    const context = ['aletheia-v2', ...[pub, other].sort()].join('/');
    return Buffer.from(crypto.hkdfSync('sha256', shared, id, context, 32));
  }
  return { pub, derive };
}
function seal(key, context, data) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}
function unseal(key, context, buf) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString()
  );
}
async function bytes(stream, limit) {
  const list = [];
  let n = 0;
  for await (const b of stream) {
    if ((n += b.length) > limit) throw Error('크기 초과');
    list.push(b);
  }
  return Buffer.concat(list);
}
function serve(keys, lookup, handle) {
  return http.createServer({ requestTimeout: 6000, headersTimeout: 5000 }, async (req, res) => {
    const ip = req.socket.remoteAddress?.replace(/^::ffff:/, '') || '';
    const match = /^\/device\/([a-f0-9]{32})\/([\w-]{43})\/([a-f0-9]{32})$/.exec(req.url);
    if (!lan(ip) || !match || req.method !== 'POST' || req.headers.origin)
      return res.writeHead(404).end();
    try {
      const [, id, other] = match;
      const packet = await bytes(req, 32 * 1024);
      if (!lookup(id, other)) throw Error();
      const key = keys.derive(id, other);
      const body = unseal(key, 'request' + req.url, packet);
      const localAddress = req.socket.localAddress?.replace(/^::ffff:/, '') || '';
      const data = await handle(id, other, ip, body, localAddress);
      const result = seal(key, 'response' + req.url, data);
      if (result.length > maxBytes) throw Error();
      res
        .writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' })
        .end(result);
    } catch {
      res.writeHead(403).end();
    }
  });
}
async function request(keys, device, data, listenPort = port) {
  const { id, ip, public_key } = device;
  if (!lan(ip)) throw Error('사설망 주소를 확인하세요.');
  const key = keys.derive(id, public_key);
  const path = '/device/' + id + '/' + keys.pub + '/' + hex(16);
  // Only the personal handshake needs the local interface. Read it directly
  // from the TCP connection, including when the other PC runs an older build.
  if (data.op === 'personal-join' || (data.op === 'personal' && data.part === 'info')) {
    const response = await new Promise((resolve, reject) => {
      const req = http.request(
        { host: ip, port: listenPort, path, method: 'POST', signal: AbortSignal.timeout(5000) },
        resolve
      );
      req.on('error', reject);
      req.end(seal(key, 'request' + path, data));
    });
    if (response.statusCode !== 200) {
      response.resume();
      throw Error('연결 요청 실패');
    }
    const localAddress = response.socket.localAddress?.replace(/^::ffff:/, '') || '';
    const result = unseal(key, 'response' + path, await bytes(response, maxBytes));
    return { ...result, localAddress };
  }
  const res = await fetch('http://' + ip + ':' + listenPort + path, {
    method: 'POST',
    body: seal(key, 'request' + path, data),
    redirect: 'error',
    signal: AbortSignal.timeout(data.op === 'company' && data.part === 'finish' ? 120000 : 5000),
  });
  if (!res.ok) throw Error('연결 요청 실패');
  return unseal(key, 'response' + path, await bytes(res.body, maxBytes));
}
module.exports = { hex, port, lan, addresses, parse, validate, validId, identity, serve, request };
