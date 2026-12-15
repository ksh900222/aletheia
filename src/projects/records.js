const db = require('../db');
const model = require('./model');
const devices = require('./devices');
const { scope } = require('./home');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const router = require('express').Router();
const uploads =
  (db.memory && process.env.ALETHEIA_TEST_UPLOADS) || path.join(require('../storageRoot'), 'uploads');

function roster(id) {
  const { uid, name, alias, rev } = model.project(id);
  // Do not silently count a disconnected, retired or outgoing-only participant as absent.
  const sources = db
    .prepare('SELECT id,uid,code,alias FROM project_sources WHERE project=? ORDER BY id')
    .all(id);
  const grants = db
    .prepare(
      'SELECT device,label FROM device_shares g JOIN devices d ON d.id=g.device WHERE project=? ORDER BY device'
    )
    .all(id);
  return { id, uid, name, alias, rev, sources, grants };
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
        return { ...member, alias: fresh.alias, state: 'online', rows: fresh.rows };
      } catch (e) {
        return { ...member, state: e.message === 'withdrawn' ? 'withdrawn' : 'offline' };
      }
    })
  );
  for (const g of current.grants) {
    if (!current.sources.some((s) => s.code === g.device))
      members.push({ alias: g.label, state: 'missing' });
  }
  model.check(!model.frozen(id) && digest(current) === digest(roster(id)), changed);
  // A single approved device can contribute several feeds. Count it once
  // and require a fresh response on every one of its feeds.
  const checks = new Map();
  for (const [index, member] of members.entries()) {
    const key = current.sources[index]?.code || 'unavailable-' + index;
    checks.set(key, checks.get(key) !== false && member.state === 'online');
  }
  const connected = Array.from(checks.values()).filter(Boolean).length;
  const ready = connected === checks.size;
  const people = members.map(({ id, alias, state }) => ({ id, alias, state }));
  return {
    current,
    members,
    preview: {
      id,
      name: current.name,
      teamSize: checks.size,
      connected,
      ready,
      members: people,
      token: ready ? digest([mode, current, people]) : null,
    },
  };
}

function collect(current, members, files) {
  const { id, name, alias } = current;
  const home = scope(id);
  const all = (table) => db.prepare('SELECT * FROM ' + table).all();
  const schedules = db
    .prepare(
      `SELECT s.*,t.baseline_start,t.baseline_end,t.performed_start,t.performed_end,
    w.person,w.hours,w.target,w.milestone FROM schedules s LEFT JOIN schedule_tracking t ON s.id=t.schedule_id
    LEFT JOIN work_info w ON s.id=w.schedule_id`
    )
    .all()
    .filter(home.schedule);
  const categories = all('categories').filter(home.category);
  const reports = all('reports').filter(home.report);
  const reportIds = new Set(reports.map((r) => r.id));
  const selected = (table) => all(table).filter((r) => reportIds.has(r.report_id));
  const attachments = selected('attachments')
    .filter((a) => a.kind === 'upload')
    .map((a) => {
      const filename = path.join(uploads, a.path);
      const stat = fs.lstatSync(filename, { throwIfNoEntry: false });
      model.check(
        path.basename(a.path) === a.path &&
          !a.path.includes('\\') &&
          stat?.isFile() &&
          (a.size_bytes == null || a.size_bytes === stat.size),
        '프로젝트 첨부 파일이 없거나 변경되었습니다. 파일을 확인하세요.'
      );
      files.set(a.id, filename);
      const ext = path.extname(a.display_name);
      return {
        id: a.id,
        report_id: a.report_id,
        display_name: a.display_name,
        size: stat.size,
        file: 'uploads/' + a.id + (/^[.][a-z0-9]{1,12}$/i.test(ext) ? ext : '.bin'),
      };
    });
  const groups = home.groups(
    db
      .prepare("SELECT * FROM sprint_groups WHERE creator=''")
      .all()
      .map((g) => ({
        ...g,
        members: db
          .prepare("SELECT * FROM sprint_group_members WHERE group_creator='' AND group_id=?")
          .all(g.id),
      }))
  );
  const links = all('collab_links').filter(home.link);
  const edges = db
    .prepare(
      'SELECT e.id,peer,remote,local,relation,lag_days FROM project_edges e JOIN project_sources p ON p.id=e.peer WHERE p.project=?'
    )
    .all(id)
    .filter(
      (e) =>
        home.schedule({ id: e.local }) &&
        members.some((m) => m.id === e.peer && m.rows.some((r) => r.id === e.remote))
    );
  return {
    format: 'aletheia-project-v1',
    id,
    name,
    alias,
    captured: new Date().toISOString(),
    rows: model.own(id).rows,
    privateRows: model.own(id, true).rows,
    teamSize: new Set(current.sources.map((s) => s.code)).size,
    members: members.map(({ id, alias, rows }) => ({ id, alias, rows })),
    edges,
    categories,
    schedules,
    dependencies: all('dependencies').filter(home.dependency),
    reports,
    comments: selected('report_comments'),
    attachments,
    report_schedules: selected('report_schedules').filter((r) => home.schedule({ id: r.schedule_id })),
    report_categories: selected('report_categories').filter((r) => home.category({ id: r.category_id })),
    groups,
    links,
  };
}

const store = db.transaction((data, files) => {
  const { captured, alias, rows, privateRows, members, teamSize } = data;
  db.prepare('INSERT INTO project_freezes(project,captured,snapshot,overview) VALUES(?,?,?,?)').run(
    data.id,
    captured,
    JSON.stringify(data),
    JSON.stringify({ captured, alias, rows, privateRows, members, teamSize })
  );
  const put = db.prepare('INSERT INTO project_freeze_files VALUES(?,?,?)');
  for (const [id, filename] of files) put.run(data.id, id, fs.readFileSync(filename));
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
  for (const a of data.attachments) {
    // Open only the file currently being compressed.
    const stream = Readable.from(
      (async function* () {
        if (files.has(a.id))
          yield* fs.createReadStream(files.get(a.id), {
            flags: fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
          });
        else yield content(data.id, a.id);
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
    const { id, mode, token } = req.body || {};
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
          error: '모든 팀원의 공유 일정을 다시 확인할 수 없습니다. 연결 상태를 확인하세요.',
          members: preview.members,
        });
      model.check(token === preview.token, changed);
      // No await between final roster validation and committing the immutable record.
      const files = new Map();
      const data = saved || collect(current, members, files);
      if (kind === 'freeze') {
        store.immediate(data, files);
        return res.json({ id, name: data.name, frozen: true, frozenAt: data.captured });
      }
      await download(res, data, files);
    } catch (e) {
      if (res.headersSent) return res.destroy(e);
      res.status(e.status || 400).json({
        error: e.code ? '기록을 저장하지 못했습니다. 파일과 디스크 공간을 확인하세요.' : e.message,
      });
    }
  };
}
const freeze = action('freeze');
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
  const a = model.snapshot(id)?.attachments.find((a) => a.file === 'uploads/' + req.params.file);
  if (!a) return res.sendStatus(404);
  res.attachment(a.display_name).type('application/octet-stream').send(content(id, a.id));
});
module.exports = { router, freeze };
