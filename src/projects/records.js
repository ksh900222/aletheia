const db = require('../db');
const model = require('./model');
const devices = require('./devices');
const { collect, entries, readFile, requirements, fileKey, checksum } = require('./capture');
const company = require('./company');
const transfer = require('./handoff');
const os = require('node:os');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const router = require('express').Router();
function roster(id) {
  const { uid, name, alias, rev } = model.project(id);
  // Do not silently count a disconnected, retired or outgoing-only participant as absent.
  const sources = db
    .prepare('SELECT id,uid,code,alias,person FROM project_sources WHERE project=? ORDER BY id')
    .all(id);
  const people = model.roster(id);
  const grants = db
    .prepare(
      'SELECT device,label FROM device_shares g JOIN devices d ON d.id=g.device WHERE project=? ORDER BY device'
    )
    .all(id);
  return { id, uid, name, alias, rev, sources, grants, people };
}
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const changed = '프로젝트 또는 구성원이 변경되었습니다. 다시 확인하세요.';
async function inspect(id, mode) {
  model.check(['freeze', 'archive'].includes(mode));
  const current = roster(id);
  const saved = model.snapshot(id);
  if (saved) {
    if (mode === 'freeze') model.editable(id);
    return {
      saved,
      preview: {
        id,
        name: saved.name,
        frozenAt: saved.captured,
        teamSize: saved.teamSize,
        ready: true,
        legacy: saved.format !== 'aletheia-project-v2',
        members: saved.members.map(({ alias, id }) => ({ id, alias, state: 'frozen' })),
        token: digest([mode, id, saved.captured]),
      },
    };
  }
  const members = await Promise.all(
    current.sources.map(async (s) => {
      const member = { id: s.id, alias: s.alias };
      if (!s.code) return { ...member, state: 'disconnected' };
      try {
        // Bypass polling and cached online flags on both preview and commit.
        const fresh = await devices.read(s.code, s.uid);
        const info = await devices.company(s.code, s.uid, { part: 'info' });
        model.check(
          info.version === 2 &&
            info.uid === s.uid &&
            typeof info.revision === 'string' &&
            info.alias === fresh.alias,
          'changed'
        );
        return { ...member, alias: fresh.alias, state: 'online', rows: fresh.rows, info };
      } catch (e) {
        return {
          ...member,
          state: ['withdrawn', 'consent', 'changed', 'disconnected'].includes(e.message)
            ? e.message
            : 'offline',
        };
      }
    })
  );
  for (const person of current.people) {
    if (
      !current.sources.some((s) => s.person === person.id || (person.device && s.code === person.device))
    )
      members.push({ alias: person.label, state: person.device ? 'missing' : 'disconnected' });
  }
  for (const g of current.grants) {
    if (current.people.some((p) => p.device === g.device)) continue;
    if (!current.sources.some((s) => s.code === g.device))
      members.push({ alias: g.label, state: 'missing' });
  }
  model.check(!model.frozen(id) && digest(current) === digest(roster(id)), changed);
  // A single approved device can contribute several feeds. Count it once
  // and require a fresh response on every one of its feeds.
  const checks = new Map();
  for (const [index, member] of members.entries()) {
    const source = current.sources[index];
    const key = source?.code || (source?.person ? 'retired-' + source.person : 'unavailable-' + index);
    checks.set(key, checks.get(key) !== false && member.state === 'online');
  }
  const connected = Array.from(checks.values()).filter(Boolean).length;
  const missing = requirements(id);
  const ready = connected === checks.size && !missing.length;
  const people = members.map(({ id, alias, state, info }) => ({
    id,
    alias,
    state,
    project: info?.project,
    schedules: info?.schedules,
    reports: info?.reports,
    attachments: info?.attachments,
  }));
  return {
    current,
    members,
    preview: {
      id,
      name: current.name,
      teamSize: checks.size,
      connected,
      ready,
      missing,
      members: people,
      token: ready ? digest([mode, current, people, members.map((m) => m.info?.revision)]) : null,
    },
  };
}

const store = db.transaction((data, files) => {
  const { captured, alias, rows, privateRows, members, teamSize } = data;
  db.prepare('INSERT INTO project_freezes(project,captured,snapshot,overview) VALUES(?,?,?,?)').run(
    data.id,
    captured,
    JSON.stringify(data),
    JSON.stringify({
      captured,
      alias,
      rows,
      privateRows,
      members: members.map(({ id, alias, rows }) => ({ id, alias, rows })),
      teamSize,
    })
  );
  const put = db.prepare('INSERT INTO project_freeze_files VALUES(?,?,?)');
  for (const { source, record } of entries(data))
    for (const a of record.attachments) {
      const key = fileKey(source, a.id);
      const bytes = readFile(files.get(key));
      model.check(checksum(bytes) === a.sha256, '첨부가 변경되어 동결을 취소했습니다.');
      put.run(data.id, key, bytes);
    }
  db.prepare('UPDATE projects SET rev=rev+1 WHERE id=?').run(data.id);
});
const content = (project, id) =>
  db
    .prepare('SELECT content FROM project_freeze_files WHERE project=? AND attachment=?')
    .pluck()
    .get(project, id);

function download(res, data, files) {
  const zip = require('archiver')('zip', { zlib: { level: 5 } });
  zip.on('error', (error) => res.destroy(error));
  res.attachment('Aletheia-project-' + data.id + '-' + data.captured.slice(0, 10) + '.zip');
  zip.pipe(res);
  zip.append(JSON.stringify(data, null, 2), { name: 'project.json' });
  zip.append(require('./record-page')(data), { name: 'index.html' });
  for (const { source, record } of entries(data))
    for (const a of record.attachments) {
      const key = fileKey(source, a.id);
      const stream = Readable.from(
        (function* () {
          const bytes = files.has(key) ? readFile(files.get(key)) : content(data.id, key);
          if (a.sha256) model.check(checksum(bytes) === a.sha256, '첨부 검증 실패');
          yield bytes;
        })()
      );
      stream.on('error', (error) => zip.destroy(error));
      zip.append(stream, { name: a.file });
    }
  return zip.finalize();
}
function action(kind) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!req.isOwner) return res.sendStatus(403);
    const { id, mode, token, format } = req.body || {};
    let folder;
    try {
      const previewOnly = kind === 'check';
      if (!previewOnly)
        model.check(
          typeof token === 'string' && token.length === 64,
          '프로젝트를 먼저 선택하고 연결 상태를 확인하세요.'
        );
      const result = await inspect(id, previewOnly ? mode : kind);
      const { preview, saved, current, members } = result;
      if (previewOnly) return res.json(preview);
      if (!preview.ready)
        return res.status(409).json({
          error: preview.missing?.length
            ? '누락된 첨부 원본을 먼저 등록하세요.'
            : '모든 팀원의 연결과 회사 보관 승인을 확인하세요.',
          members: preview.members,
        });
      model.check(token === preview.token, changed);
      folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-company-'));
      const files = new Map();
      if (!saved) {
        for (const [n, source] of current.sources.entries()) {
          const member = members[n];
          member.record = await transfer.receive(source, member.info, folder, files);
        }
        // Confirm every permission once more after the slowest transfer.
        await Promise.all(
          current.sources.map(async (s, n) => {
            const { revision } = members[n].info;
            const done = await devices.company(s.code, s.uid, { part: 'finish', revision });
            model.check(done.revision === revision, changed);
          })
        );
        model.check(
          !res.destroyed && !model.frozen(id) && digest(current) === digest(roster(id)),
          changed
        );
      }
      const data = saved || collect(current, members, files);
      if (kind === 'archive' && format !== 'db') {
        await download(res, data, files);
        return;
      }
      const file = path.join(folder, 'project.db');
      company.build(file, data, (key) => (saved ? content(id, key) : readFile(files.get(key))));
      if (kind === 'freeze') {
        store.immediate(data, files);
        if (format !== 'db')
          return res.json({ id, name: data.name, frozen: true, frozenAt: data.captured });
      }
      await new Promise((resolve, reject) =>
        res.download(file, 'Aletheia-' + id + '.db', (err) => (err ? reject(err) : resolve()))
      );
    } catch (e) {
      if (res.headersSent) return res.destroy(e);
      res.status(e.status || 400).json({
        error: e.code
          ? '기록을 저장하지 못했습니다. 파일과 디스크 공간을 확인하세요.'
          : ['changed', 'withdrawn', 'consent'].includes(e.message)
            ? '승인된 참여자 자료 또는 공유 권한이 변경되었습니다. 다시 승인해 주세요.'
            : e.message,
      });
    } finally {
      if (folder) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
    }
  };
}
const freeze = action('freeze');
router.get('/:id/originals', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || !db.prepare('SELECT 1 FROM projects WHERE id=?').get(id))
    return res.sendStatus(404);
  res.json(model.frozen(id) ? [] : requirements(id));
});
const upload = require('multer')({
  storage: require('multer').memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024, files: 1 },
});
router.post('/:id/originals/:key', upload.single('file'), (req, res) => {
  try {
    const item = requirements(Number(req.params.id)).find((a) => a.key === Number(req.params.key));
    model.check(
      item && req.file && (!item.size || item.size === req.file.size),
      '첨부 항목이나 파일 크기를 확인하세요.'
    );
    db.prepare('INSERT INTO project_originals VALUES(?,?)').run(item.key, req.file.buffer);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
router.post('/check-record', action('check'));
router.post('/archive', action('archive'));
router.get('/:id/record/', (req, res) => {
  const saved = model.snapshot(Number(req.params.id));
  if (!saved) return res.sendStatus(404);
  res.set(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'"
  );
  res.type('html').send(require('./record-page')(saved));
});
router.get('/:id/record/uploads/:file', (req, res) => {
  const id = Number(req.params.id);
  const data = model.snapshot(id);
  if (data)
    for (const { source, record } of entries(data)) {
      const a = record.attachments.find((a) => a.file === 'uploads/' + req.params.file);
      if (a)
        return res
          .attachment(a.display_name)
          .type('application/octet-stream')
          .send(content(id, fileKey(source, a.id)));
    }
  return res.sendStatus(404);
});
module.exports = { router, freeze };
