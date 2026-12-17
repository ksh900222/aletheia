// Device-local SQLite row numbers are not identities. Translate both sides of
// every relationship; never change existing row numbers or device permissions.
const db = require('../db');
const { check } = require('./model');
const notes = require('./personalReports');
const hash = (data) => require('node:crypto').createHash('sha256').update(data).digest('hex');
const digest = (row) => (row ? hash(JSON.stringify(row)) : '-');
const kinds = [
  'projects',
  'categories',
  'schedules',
  'local_categories',
  'project_tasks',
  'local_schedules',
  'schedule_tracking',
  'schedule_history',
  'work_info',
  'dependencies',
  'reports',
  'local_reports',
  'report_categories',
  'report_schedules',
  'attachments',
  'report_comments',
  'project_comment_auth',
  'collab_links',
  'local_collab_links',
  'shared_collab_links',
  'task_requests',
  'task_request_attachments',
  'task_request_comments',
  'project_originals',
  'project_freezes',
  'project_freeze_files',
  'sprint_groups',
  'sprint_group_members',
  'work_docs',
];
const tables = new Map();
for (const t of kinds) {
  const cols = db
    .pragma('table_info(' + t + ')')
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const pk = cols
    .filter((c) => c.pk)
    .sort((a, b) => a.pk - b.pk)
    .map((c) => c.name);
  const names = cols.map((c) => c.name);
  const updates = cols
    .filter((c) => !c.pk && !(t === 'projects' && c.name === 'rev'))
    .map((c) => c.name + '=excluded.' + c.name);
  if (t === 'projects') updates.push('rev=projects.rev+1');
  const refs = new Map();
  if (names.includes('id')) refs.set('id', t);
  for (const fk of db.pragma('foreign_key_list(' + t + ')'))
    if (fk.to === 'id' || !fk.to) refs.set(fk.from, fk.table);
  if (t === 'shared_collab_links') {
    refs.set('item', 'collab_links');
    refs.set('project', 'projects');
  }
  if (t === 'project_freeze_files') refs.set('project', 'projects');
  if (t === 'task_requests') refs.set('schedule_id', 'schedules');
  const filter =
    t === 'sprint_groups'
      ? " WHERE creator=''"
      : t === 'sprint_group_members'
        ? " WHERE group_creator=''"
        : '';
  tables.set(t, {
    t,
    cols,
    pk,
    names,
    refs,
    read: db.prepare('SELECT ' + names + ' FROM ' + t + filter),
    del: db.prepare('DELETE FROM ' + t + ' WHERE ' + pk.map((k) => k + '=?').join(' AND ')),
    put: db.prepare(
      'INSERT INTO ' +
        t +
        '(' +
        names +
        ') VALUES(' +
        names.map(() => '?') +
        ') ON CONFLICT(' +
        pk +
        ') DO ' +
        (updates.length ? 'UPDATE SET ' + updates : 'NOTHING')
    ),
  });
}
function translate(table, input, convert, encode) {
  const row = { ...input };
  const ref = (k, t) => {
    if (row[k] != null) row[k] = convert(t, row[k]);
  };
  for (const [k, t] of table.refs) ref(k, t);
  if (table.t === 'dependencies')
    for (const key of ['pred', 'succ']) {
      if (row[key + '_id'] != null)
        ref(key + '_id', row[key + '_type'] === 'schedule' ? 'schedules' : 'categories');
    }
  if (table.t === 'sprint_group_members' && !row.report_owner) ref('report_id', 'reports');
  if (table.t === 'project_originals') {
    const neg = String(row.attachment).startsWith('-');
    const key = encode ? Math.abs(row.attachment) : String(row.attachment).replace(/^-/, '');
    const id = convert(neg ? 'task_request_attachments' : 'attachments', key);
    row.attachment = neg ? (encode ? '-' + id : -id) : id;
  }
  if (table.t === 'projects' && Object.hasOwn(row, 'rev')) row.rev = 0;
  if (row.content != null)
    row.content = encode ? row.content.toString('base64') : Buffer.from(row.content, 'base64');
  return row;
}
const keyOf = (table, row) => JSON.stringify([table.t, ...table.pk.map((k) => row[k])]);
const daily = db
  .prepare(
    'SELECT schedule_id FROM report_schedules WHERE report_id=? GROUP BY report_id HAVING COUNT(*)=1'
  )
  .pluck();
const saveRef = db.prepare('INSERT INTO personal_ids VALUES(?,?,?)');
function mapping(slot) {
  const local = new Map(),
    wire = new Map(),
    high = new Map();
  function bind(t, item, ref, save = true) {
    check(
      Number.isSafeInteger(item) &&
        item > 0 &&
        typeof ref === 'string' &&
        (/^\d+:\d+$/.test(ref) || (t === 'reports' && /^day:[a-f0-9]{64}$/.test(ref)))
    );
    if (save) saveRef.run(t, item, ref);
    local.set(t + '/' + item, ref);
    wire.set(t + '/' + ref, item);
    high.set(t, Math.max(high.get(t) || 0, item));
    return item;
  }
  for (const { kind, item, ref } of db.prepare('SELECT * FROM personal_ids').all())
    bind(kind, item, ref, false);
  const encode = (t, item) => {
    if (!local.has(t + '/' + item)) bind(t, item, slot + ':' + item);
    return local.get(t + '/' + item);
  };
  const decode = (t, ref) => wire.get(t + '/' + ref) || bind(t, (high.get(t) || 0) + 1, ref);
  // Two PCs can both create the first report for the same day while offline.
  // Existing additional reports keep their distinct identities.
  function identifyReport(row) {
    if (local.has('reports/' + row.id)) return;
    const schedule = daily.get(row.id);
    if (schedule) {
      const ref = 'day:' + hash(JSON.stringify([encode('schedules', schedule), row.report_date]));
      if (!wire.has('reports/' + ref)) bind('reports', row.id, ref);
    }
  }
  return { bind, encode, decode, identifyReport };
}
function scan(slot, ids = mapping(slot)) {
  const entries = new Map();
  for (const table of tables.values())
    for (const row of table.read.all()) {
      if (table.t === 'reports') ids.identifyReport(row);
      const data = translate(table, row, ids.encode, true);
      if (table.t === 'reports') data.parts = notes.partsOf(row, slot);
      entries.set(keyOf(table, data), data);
    }
  const result = new Map();
  for (const { entity, digest, clock } of db.prepare('SELECT * FROM personal_versions').all())
    result.set(entity, { entity, digest, clock: JSON.parse(clock), row: null });
  for (const [entity, row] of entries) {
    if (!result.has(entity)) result.set(entity, { entity, clock: {} });
    result.get(entity).row = row;
  }
  for (const x of result.values()) {
    const next = digest(x.row);
    if (next !== x.digest) {
      x.digest = next;
      x.clock[slot] = (x.clock[slot] || 0) + 1;
      save(x);
    }
  }
  return result;
}
const putVersion = db.prepare('INSERT OR REPLACE INTO personal_versions VALUES(?,?,?)');
function save(x) {
  putVersion.run(x.entity, x.digest, JSON.stringify(x.clock));
}
function validate(x) {
  const [t, ...values] = JSON.parse(x.entity);
  const table = tables.get(t);
  check(
    table &&
      table.pk.length === values.length &&
      values.every((v) => typeof v === 'string' || Number.isSafeInteger(v))
  );
  check(
    x.clock &&
      Object.keys(x.clock).length &&
      Object.entries(x.clock).every(([k, v]) => /^\d+$/.test(k) && Number.isSafeInteger(v) && v > 0)
  );
  if (x.row !== null) {
    if (t === 'reports') check(notes.valid(x.row.parts));
    check(
      table.names.length + (t === 'reports' ? 1 : 0) === Object.keys(x.row).length &&
        table.names.every(
          (k) =>
            Object.hasOwn(x.row, k) &&
            (x.row[k] === null || ['number', 'string'].includes(typeof x.row[k]))
        )
    );
    check(x.entity === keyOf(table, x.row));
    if (t === 'sprint_groups') check(x.row.creator === '');
    if (t === 'sprint_group_members') check(x.row.group_creator === '');
  }
  check(x.digest === digest(x.row));
  return table;
}
function apply(incoming, ids, p) {
  const batch = [];
  for (const x of incoming) {
    const [t, ...pk] = JSON.parse(x.entity);
    const table = tables.get(t);
    const data = x.row || Object.fromEntries(table.pk.map((k, i) => [k, pk[i]]));
    const row = translate(table, data, ids.decode, false);
    if (t === 'projects' && x.row) row.alias = p.name;
    batch.push({ table, row, del: !x.row });
    save(x);
  }
  db.pragma('defer_foreign_keys=ON');
  const byKind = (a, b) => kinds.indexOf(a.table.t) - kinds.indexOf(b.table.t);
  batch.sort(byKind);
  // Keep the local copy before the first child row is removed. Like a
  // manual deletion, this runs in the same transaction as the change.
  for (const { table, row, del } of batch)
    if (del && table.t === 'reports') require('../work/trash').capture('reports', row.id);
  for (const { table, row, del } of [...batch].reverse())
    if (del) table.del.run(...table.pk.map((k) => row[k]));
  for (const { table, row, del } of batch)
    if (!del) {
      table.put.run(...table.names.map((k) => row[k]));
      if (table.t === 'reports') notes.store(row.id, row.body, row.parts);
      if (table.t === 'projects')
        db.prepare('UPDATE device_shares SET title=? WHERE project=?').run(row.name, row.id);
    }
  // Reserve IDs allocated to tombstones too so an offline insert cannot reuse one.
  db.exec(`UPDATE sqlite_sequence SET seq=(SELECT max(item) FROM personal_ids WHERE kind=sqlite_sequence.name)
    WHERE seq<(SELECT max(item) FROM personal_ids WHERE kind=sqlite_sequence.name)`);
  check(!db.pragma('foreign_key_check').length, '연결된 자료가 누락되어 동기화를 보류했습니다.');
}
const read = (kind) => tables.get(kind).read.all();
module.exports = { hash, digest, scan, save, validate, mapping, apply, read };
