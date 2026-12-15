// This listener serves only read-only projections. The planner, DB and peer
// administration endpoints are never mounted on this socket.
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
function parse(code) {
  if (typeof code !== 'string' || code.length > 160) throw Error('연결 코드를 확인하세요.');
  const m = /^AL1:(\d+\.\d+\.\d+\.\d+):([a-f0-9]{32}):([a-f0-9]{64})$/.exec(code.trim());
  if (!m || !lan(m[1])) throw Error('사설망 연결 코드를 확인하세요.');
  return { ip: m[1], id: m[2], secret: m[3] };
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
    data.rows.length > 2000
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
function serve(find) {
  return http.createServer({ requestTimeout: 6000, headersTimeout: 5000 }, (req, res) => {
    const match = /^\/project\/([a-f0-9]{32})\/([a-f0-9]{32})$/.exec(req.url);
    if (!lan(req.socket.remoteAddress?.replace(/^::ffff:/, '') || '') || req.method !== 'GET' || !match)
      return res.writeHead(404).end();
    try {
      const grant = find(match[1]);
      if (!grant) return res.writeHead(410).end();
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(grant.secret, 'hex'), iv);
      cipher.setAAD(Buffer.from(req.url));
      const data = Buffer.concat([cipher.update(JSON.stringify(validate(grant.data))), cipher.final()]);
      const packet = Buffer.concat([iv, cipher.getAuthTag(), data]);
      if (packet.length > maxBytes) return res.writeHead(413).end();
      res
        .writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' })
        .end(packet);
    } catch {
      res.writeHead(422).end();
    }
  });
}
async function read(code, listenPort = port) {
  const { ip, id, secret } = parse(code);
  const path = '/project/' + id + '/' + hex(16);
  const res = await fetch('http://' + ip + ':' + listenPort + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (res.status === 410) throw Error('withdrawn');
  if (!res.ok) throw Error('offline');
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > maxBytes) throw Error('size');
    chunks.push(chunk);
  }
  const packet = Buffer.concat(chunks);
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    Buffer.from(secret, 'hex'),
    packet.subarray(0, 12)
  );
  decipher.setAuthTag(packet.subarray(12, 28));
  decipher.setAAD(Buffer.from(path));
  const bytes = Buffer.concat([decipher.update(packet.subarray(28)), decipher.final()]);
  return validate(JSON.parse(bytes.toString()));
}
module.exports = { hex, port, serve, read, addresses, parse };
