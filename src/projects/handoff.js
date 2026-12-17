const attachmentLimit = require('../../public/attachment-limit');
// Company records have a separate, short-lived approval per device and source
// project. Normal polling and the public schedule projection never include them.
const fs = require('node:fs'),
  path = require('node:path');
const db = require('../db');
const model = require('./model');
const { check } = model;
const { collect, readFile, checksum, filename, fileKey } = require('./capture');
const net = require('./transport');
const chunk = 1024 * 1024;
const approvals = new Map();
const grant = (id) =>
  db
    .prepare(
      "SELECT g.id,g.device,p.id project,p.uid,p.name,p.alias,d.label FROM device_shares g JOIN projects p ON p.id=g.project JOIN devices d ON d.id=g.device WHERE g.id=? AND d.state='approved'"
    )
    .get(id);
function revoke(id) {
  const a = approvals.get(id);
  if (a) clearTimeout(a.timer);
  approvals.delete(id);
}
function valid(id) {
  const a = approvals.get(id);
  if (a && a.expires > Date.now() && grant(id) && require('./team').permitted(id)) return a;
  revoke(id);
}
const expiry = (id) => valid(id)?.expires;
function own(g) {
  const files = new Map();
  const saved = model.snapshot(g.project);
  check(
    !saved || saved.format === 'aletheia-project-v2',
    '구버전 동결본에는 회사 DB용 원본이 없습니다.'
  );
  const data = saved || collect({ id: g.project, name: g.name, alias: g.alias, sources: [] }, [], files);
  // No onward transfer of another device's contribution.
  data.members = [];
  data.teamSize = 0;
  data.uid = g.uid;
  for (const a of data.attachments) {
    if (saved)
      files.set(a.id, {
        read: () =>
          db
            .prepare('SELECT content FROM project_freeze_files WHERE project=? AND attachment=?')
            .pluck()
            .get(g.project, a.id),
      });
    const bytes = readFile(files.get(a.id));
    check(bytes.length === a.size, '첨부 원본이 변경되었습니다.');
    a.sha256 = checksum(bytes);
  }
  const fingerprint = checksum(
    Buffer.from(JSON.stringify([g.id, g.device, g.label, { ...data, captured: null }]))
  );
  return { data, files, fingerprint };
}
function approve({ id, action, proof }) {
  const g = grant(id);
  check(g && (action === 'revoke' || require('./team').permitted(id)), '공유 중인 기기를 선택하세요.');
  if (action === 'revoke') {
    revoke(id);
    return { ok: true };
  }
  const { data, files, fingerprint } = own(g);
  if (action === 'review')
    return {
      proof: fingerprint,
      device: g.label + ' (' + g.device.slice(0, 8) + ')',
      project: g.name,
      schedules: data.schedules.length,
      reports: data.reports.length,
      attachments: data.attachments.length,
      links: data.links.length,
      privateCount: data.privateRows.length,
    };
  check(action === 'approve' && proof === fingerprint, '기록이 변경되었습니다. 다시 확인하세요.');
  const manifest = Buffer.from(JSON.stringify(data));
  const info = {
    version: 2,
    uid: g.uid,
    project: g.name,
    revision: checksum(manifest),
    alias: data.alias,
    size: manifest.length,
    schedules: data.schedules.length,
    reports: data.reports.length,
    attachments: data.attachments.length,
  };
  revoke(id);
  const expires = Date.now() + 30 * 60000;
  const timer = setTimeout(() => revoke(id), 30 * 60000);
  timer.unref();
  approvals.set(id, {
    manifest,
    info,
    files,
    expires,
    timer,
    fingerprint,
    hashes: new Map(data.attachments.map((a) => [a.id, a.sha256])),
  });
  return { expires };
}
function handle(device, body) {
  check(net.validId(body.uid));
  const id = db
    .prepare(
      'SELECT g.id FROM device_shares g JOIN projects p ON p.id=g.project WHERE g.device=? AND p.uid=?'
    )
    .pluck()
    .get(device, body.uid);
  if (!id) return { error: 'withdrawn' };
  const a = valid(id);
  if (!a) return { error: 'consent' };
  if (body.part === 'info') return a.info;
  check(a.info.revision === body.revision);
  if (body.part === 'finish') {
    if (own(grant(id)).fingerprint !== a.fingerprint) {
      revoke(id);
      return { error: 'changed' };
    }
    return a.info;
  }
  const { offset, key } = body;
  check(body.part === 'chunk' && Number.isSafeInteger(offset) && offset >= 0 && offset % chunk === 0);
  let buf = a.manifest;
  if (key !== 0) {
    check(Number.isSafeInteger(key) && a.files.has(key));
    // Each segment must still match the exact file approved by the owner.
    const src = a.files.get(key);
    if (!src.chunks) {
      const bytes = readFile(src);
      check(checksum(bytes) === a.hashes.get(key));
      src.chunks = [];
      for (let pos = 0; pos < bytes.length; pos += chunk)
        src.chunks.push(checksum(bytes.subarray(pos, pos + chunk)));
    }
    check(offset / chunk < src.chunks.length);
    if (src.file) {
      const fd = fs.openSync(src.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      try {
        const part = Buffer.alloc(chunk);
        buf = part.subarray(0, fs.readSync(fd, part, 0, chunk, offset));
      } finally {
        fs.closeSync(fd);
      }
    } else buf = readFile(src).subarray(offset, offset + chunk);
    check(checksum(buf) === src.chunks[offset / chunk]);
  } else {
    check(offset < buf.length);
    buf = buf.subarray(offset, offset + chunk);
  }
  return { bytes: buf.toString('base64') };
}

async function receive(source, info, folder, files) {
  const request = (part, key, offset) =>
    require('./devices').company(source.code, source.uid, {
      part,
      key,
      offset,
      revision: info.revision,
    });
  async function fetchParts(key, size, write) {
    const hash = require('node:crypto').createHash('sha256');
    for (let offset = 0; offset < size; offset += chunk) {
      const result = await request('chunk', key, offset);
      const buf = Buffer.from(result.bytes, 'base64');
      check(buf.length === Math.min(size - offset, chunk), '전송이 완료되지 않았습니다.');
      hash.update(buf);
      write(buf);
    }
    return hash.digest('hex');
  }
  check(
    Number.isSafeInteger(info.size) && info.size > 0 && info.size <= 256 * 1024 * 1024,
    '프로젝트 기록 크기를 확인하세요.'
  );
  const parts = [];
  check((await fetchParts(0, info.size, (b) => parts.push(b))) === info.revision, '기록 검증 실패');
  const record = JSON.parse(Buffer.concat(parts).toString());
  check(
    record.uid === source.uid &&
      record.alias === info.alias &&
      record.format === 'aletheia-project-v2' &&
      record.members?.length === 0,
    '프로젝트 정보가 일치하지 않습니다.'
  );
  for (const field of [
    'categories',
    'schedules',
    'requests',
    'requestComments',
    'history',
    'decisions',
    'reports',
    'comments',
    'groups',
    'links',
    'report_schedules',
    'report_categories',
    'attachments',
    'dependencies',
    'rows',
    'privateRows',
    'members',
    'edges',
  ])
    check(Array.isArray(record[field]), '참여자 기록 형식 오류');
  check(
    record.schedules.length === info.schedules &&
      record.reports.length === info.reports &&
      record.attachments.length === info.attachments
  );
  const reportIds = new Set(record.reports.map((r) => r.id)),
    taskIds = new Set(record.requests.map((r) => r.id));
  for (const a of record.attachments) {
    const key = fileKey(source.id, a.id);
    check(
      Number.isSafeInteger(a.id) &&
        a.id !== 0 &&
        !files.has(key) &&
        Number.isSafeInteger(a.size) &&
        a.size >= 0 &&
        a.size <= attachmentLimit.bytes &&
        typeof a.display_name === 'string' &&
        (a.id > 0 ? reportIds.has(a.report_id) : taskIds.has(a.task_request_id)),
      '첨부 정보 오류'
    );
    a.file = filename(source.id, a.id, a.display_name);
    const file = path.join(folder, net.hex(16));
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
      const sum = await fetchParts(a.id, a.size, (buf) => fs.writeFileSync(fd, buf));
      check(sum === a.sha256, '첨부 원본 검증 실패');
    } finally {
      fs.closeSync(fd);
    }
    files.set(key, { file, size: a.size });
  }
  return record;
}
module.exports = { approve, revoke, expiry, handle, receive };
