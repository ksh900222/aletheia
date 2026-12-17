const db = require('../db');
const model = require('./model');
const { scope, checkReportScope } = require('./home');
const fs = require('node:fs'),
  path = require('node:path');
const { createHash } = require('node:crypto');
const uploads =
  (db.memory && process.env.ALETHEIA_TEST_UPLOADS) || path.join(require('../storageRoot'), 'uploads');

function documents(home, reportIds) {
  const requests = db
    .prepare('SELECT * FROM task_requests WHERE schedule_id IS NOT NULL')
    .all()
    .filter((r) => home.schedule({ id: r.schedule_id }));
  const requestIds = new Set(requests.map((r) => r.id));
  const requestComments = db
    .prepare('SELECT * FROM task_request_comments')
    .all()
    .filter((r) => requestIds.has(r.task_request_id));
  const items = db
    .prepare('SELECT * FROM attachments')
    .all()
    .filter((a) => reportIds.has(a.report_id))
    .map((a) => ({ ...a, key: a.id }));
  for (const a of db
    .prepare(
      'SELECT a.*,t.direction FROM task_request_attachments a JOIN task_requests t ON t.id=a.task_request_id'
    )
    .all()) {
    if (requestIds.has(a.task_request_id)) items.push({ ...a, key: -a.id });
  }
  return { requests, requestComments, items };
}
function locate(a) {
  // A local_path or a legacy inbound file is only a reference. Never open a
  // peer-provided path. The owner can supply the original using the file picker.
  if (
    a.kind === 'upload' &&
    a.direction !== 'inbound' &&
    path.basename(a.path) === a.path &&
    !a.path.includes('\\')
  ) {
    const file = path.join(uploads, a.path);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isFile() && (a.size_bytes == null || stat.size === a.size_bytes))
      return { file, size: stat.size };
  }
  const row = db
    .prepare('SELECT length(content) AS size FROM project_originals WHERE attachment=?')
    .get(a.key);
  if (row) return { original: a.key, size: row.size };
}
function requirements(id) {
  const home = scope(model.editable(id).id);
  const ids = new Set(
    db
      .prepare('SELECT id FROM reports')
      .all()
      .filter(home.report)
      .map((r) => r.id)
  );
  return documents(home, ids)
    .items.filter((a) => !locate(a))
    .map((a) => ({
      key: a.key,
      name: a.display_name,
      report: a.report_id,
      task: a.task_request_id,
      size: a.size_bytes,
    }));
}
function filename(source, key, name) {
  const ext = path.extname(name);
  return (
    'uploads/' +
    (source ? 'p' + source + '-' : '') +
    (key < 0 ? 't' + -key : key) +
    (/^[.][a-z0-9]{1,12}$/i.test(ext) ? ext : '.bin')
  );
}
const checksum = (buf) => createHash('sha256').update(buf).digest('hex');
function readFile(src) {
  if (src.original)
    return db
      .prepare('SELECT content FROM project_originals WHERE attachment=?')
      .pluck()
      .get(src.original);
  if (src.read) return src.read();
  const fd = fs.openSync(src.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd);
    model.check(stat.isFile() && stat.size === src.size, '파일 크기가 변경되었습니다.');
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function entries(data) {
  return [
    { source: 0, record: data },
    ...data.members.filter((m) => m.record).map((m) => ({ source: m.id, record: m.record })),
  ];
}
function fileKey(source, key) {
  return source ? source + ':' + key : key;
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
  checkReportScope(current.id);
  const reports = all('reports').filter(home.report);
  const reportIds = new Set(reports.map((r) => r.id));
  const selected = (table) => all(table).filter((r) => reportIds.has(r.report_id));
  const { requests, requestComments, items } = documents(home, reportIds);
  const attachments = items.map((a) => {
    const source = locate(a);
    model.check(source, '첨부 원본을 등록하세요. ' + a.display_name);
    files.set(a.key, source);
    return {
      id: a.key,
      report_id: a.report_id,
      task_request_id: a.task_request_id,
      display_name: a.display_name,
      size: source.size,
      file: filename(0, a.key, a.display_name),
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
  for (const link of links)
    if (!home.category({ id: link.category_id })) link.category_id = null;
  const edges = db
    .prepare(
      'SELECT e.id,peer,p.uid remote_project,remote,local,relation,lag_days FROM project_edges e JOIN project_sources p ON p.id=e.peer WHERE p.project=?'
    )
    .all(id)
    .filter(
      (e) =>
        home.schedule({ id: e.local }) &&
        (!members.length ||
          members.some(
            (m) => m.id === e.peer && (m.record?.schedules || m.rows).some((r) => r.id === e.remote)
          ))
    );
  return {
    format: 'aletheia-project-v2',
    id,
    name,
    uid: model.project(id).uid,
    alias,
    captured: new Date().toISOString(),
    rows: model.own(id).rows,
    privateRows: model.own(id, true).rows,
    teamSize: new Set(current.sources.map((s) => s.code)).size,
    members: members.map(({ id, alias, rows, record }) => ({ id, alias, rows, record })),
    edges,
    categories,
    schedules,
    requests,
    requestComments,
    decisions: db
      .prepare("SELECT id,title,created,data FROM work_docs WHERE kind='decision'")
      .all()
      .map(({ id, title, created, data }) => ({ ...JSON.parse(data), id, title, created }))
      .filter((d) => home.schedule({ id: d.schedule_id })),
    history: all('schedule_history').filter((r) => home.schedule({ id: r.schedule_id })),
    dependencies: all('dependencies').filter(home.dependency),
    reports,
    comments: selected('report_comments').filter(home.comment),
    attachments,
    report_schedules: selected('report_schedules').filter((r) => home.schedule({ id: r.schedule_id })),
    report_categories: selected('report_categories').filter((r) => home.category({ id: r.category_id })),
    groups,
    links,
  };
}

module.exports = { locate, collect, requirements, readFile, entries, filename, checksum, fileKey };
