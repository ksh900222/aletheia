// Before 0.2.22, disconnecting the last PC erased the correspondence between
// local SQLite IDs and sync references. The local IDs can differ even when
// the two databases are copies. Rebuild the correspondence, not the rows.
const { hash, read } = require('./personalRows');

function groupBy(items, key) {
  const groups = new Map();
  for (const item of items) {
    const k = key(item);
    if (k === undefined) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(item);
  }
  return groups;
}

function memberships(read) {
  const links = new Map();
  function add(kind, id, target, value) {
    const key = kind + '/' + id;
    if (!links.has(key)) links.set(key, new Map());
    const group = links.get(key);
    if (!group.has(target)) group.set(target, new Set());
    group.get(target).add(value);
  }
  for (const kind of ['categories', 'schedules', 'reports', 'collab_links'])
    for (const row of read('local_' + kind)) add(kind, row.item, 'projects', row.project);
  for (const row of read('project_tasks')) add('schedules', row.schedule, 'projects', row.project);
  for (const row of read('schedules'))
    for (const project of links.get('schedules/' + row.id)?.get('projects') || [])
      add('categories', row.category_id, 'projects', project);
  for (const row of read('report_schedules'))
    add('reports', row.report_id, 'schedules', row.schedule_id);
  for (const row of read('report_categories'))
    add('reports', row.report_id, 'categories', row.category_id);
  return links;
}

// Timestamps in older DBs have only second precision. If multiple rows
// otherwise look equal, use the relationships rather than SQLite row order.
function related(read) {
  const result = new Map();
  function add(kind, id, ...detail) {
    if (id == null) return;
    const key = kind + '/' + id;
    if (!result.has(key)) result.set(key, []);
    result.get(key).push(hash(JSON.stringify(detail)));
  }
  const reports = new Map(
    read('reports').map((r) => [r.id, hash(JSON.stringify([r.created_at, r.report_date, r.body]))])
  );
  for (const r of read('report_schedules'))
    add('schedules', r.schedule_id, 'report', reports.get(r.report_id));
  for (const r of read('report_categories'))
    add('categories', r.category_id, 'report', reports.get(r.report_id));
  for (const r of read('schedules'))
    add('categories', r.category_id, 'schedule', r.title, r.created_at);
  for (const r of read('dependencies'))
    for (const end of ['pred', 'succ'])
      add(
        r[end + '_type'] === 'schedule' ? 'schedules' : 'categories',
        r[end + '_id'],
        end,
        r.link_type,
        r.created_at
      );
  for (const r of read('attachments'))
    add('reports', r.report_id, 'file', r.kind, r.path, r.created_at);
  for (const r of read('report_comments'))
    add('reports', r.report_id, 'comment', r.author, r.body, r.created_at);
  for (const r of read('schedule_history'))
    add('schedules', r.schedule_id, 'history', r.recorded_at, r.source, r.changes);
  for (const r of read('schedule_tracking'))
    add(
      'schedules',
      r.schedule_id,
      'baseline',
      r.baseline_start,
      r.baseline_end,
      r.baseline_source,
      r.performed_start,
      r.performed_end
    );
  for (const r of read('work_info'))
    add('schedules', r.schedule_id, 'work', r.person, r.hours, r.target, r.milestone);
  return result;
}

function dataset(read) {
  const relations = related(read);
  // Identical repeated records without distinguishing links can be
  // paired one-to-one when both copies contain exactly the same number.
  const referenced = new Set();
  for (const r of read('report_schedules')) referenced.add('schedules/' + r.schedule_id);
  for (const r of read('dependencies'))
    for (const end of ['pred', 'succ'])
      if (r[end + '_type'] === 'schedule') referenced.add('schedules/' + r[end + '_id']);
  for (const r of read('task_requests')) referenced.add('schedules/' + r.schedule_id);
  for (const r of read('sprint_group_members'))
    if (!r.report_owner) referenced.add('reports/' + r.report_id);
  for (const r of read('project_comment_auth')) referenced.add('report_comments/' + r.comment);
  return { read, links: memberships(read), related: relations, referenced };
}

// Parent references are translated before either key is built. A missing
// match is distinct from a null parent: never guess across project boundaries.
function signatures(kind, data, resolve) {
  const result = [];
  for (const row of data.read(kind)) {
    let unknown = false;
    function ref(table, id) {
      if (id == null) return null;
      const value = resolve(table, id);
      if (value === undefined) unknown = true;
      return value;
    }
    const links = data.links.get(kind + '/' + row.id);
    const scope = ['projects', 'categories', 'schedules'].map((t) =>
      [...(links?.get(t) || [])].map((id) => ref(t, id)).sort()
    );
    const fields = { ...row };
    delete fields.id;
    delete fields.updated_at;
    delete fields.parts;
    for (const [column, parent] of [
      ['category_id', 'categories'],
      ['schedule_id', 'schedules'],
      ['report_id', 'reports'],
      ['task_request_id', 'task_requests'],
    ])
      if (Object.hasOwn(fields, column)) fields[column] = ref(parent, fields[column]);
    if (kind === 'dependencies')
      for (const end of ['pred', 'succ'])
        fields[end + '_id'] = ref(
          fields[end + '_type'] === 'schedule' ? 'schedules' : 'categories',
          fields[end + '_id']
        );
    if (unknown) continue;
    const exact = hash(
      JSON.stringify([
        scope,
        Object.keys(fields)
          .sort()
          .map((k) => [k, fields[k]]),
      ])
    );
    // Allow a unique, previously shared record to differ in editable fields.
    // The regular merge will ask for a decision on the actual differences.
    const anchor = anchors[kind];
    const stable =
      anchor && JSON.stringify([scope, fields.created_at, ...anchor.map((k) => fields[k])]);
    const details = data.related.get(kind + '/' + row.id);
    const linked = hash(JSON.stringify([exact, details?.sort()]));
    const interchangeable =
      !data.referenced.has(kind + '/' + row.id) &&
      (kind === 'schedules' ||
        (kind === 'reports' && !details) ||
        ['schedule_history', 'work_docs', 'task_request_comments', 'report_comments'].includes(
          kind
        ));
    result.push({ id: row.id, linked, exact, stable, interchangeable });
  }
  return result;
}
const anchors = {
  categories: ['name'],
  schedules: ['category_id', 'title'],
  reports: ['report_date'],
  attachments: ['report_id', 'kind', 'path'],
  report_comments: ['report_id', 'author'],
  dependencies: ['pred_type', 'pred_id', 'succ_type', 'succ_id', 'link_type'],
  collab_links: ['category_id', 'url'],
};
function recover(entries, ids, sharedProjects) {
  const incoming = groupBy(
    entries.filter((x) => x.row),
    (x) => JSON.parse(x.entity)[0]
  );
  const remote = dataset((kind) => (incoming.get(kind) || []).map((x) => x.row));
  const local = dataset(read);
  const bound = new Map([['projects', sharedProjects]]);
  const resolve = (kind, id) => bound.get(kind)?.get(id);
  for (const kind of [
    'categories',
    'schedules',
    'reports',
    'attachments',
    'report_comments',
    'dependencies',
    'schedule_history',
    'collab_links',
    'task_requests',
    'task_request_attachments',
    'task_request_comments',
    'work_docs',
  ]) {
    const matched = new Map();
    bound.set(kind, matched);
    const left = signatures(kind, local, resolve);
    const right = signatures(kind, remote, (_, id) => id);
    const used = new Set();
    function pair(a, b) {
      ids.bind(kind, a.id, b.id);
      matched.set(a.id, b.id);
      used.add(b.id);
    }
    for (const key of ['linked', 'exact', 'stable']) {
      const a = groupBy(
        left.filter((x) => !matched.has(x.id)),
        (x) => x[key]
      );
      const b = groupBy(
        right.filter((x) => !used.has(x.id)),
        (x) => x[key]
      );
      for (const [value, locals] of a) {
        const peers = b.get(value);
        if (!peers) continue;
        if (locals.length === 1 && peers.length === 1) pair(locals[0], peers[0]);
        else if (
          key === 'linked' &&
          locals.length === peers.length &&
          locals.every((x) => x.interchangeable) &&
          peers.every((x) => x.interchangeable)
        )
          locals.forEach((item, i) => pair(item, peers[i]));
      }
    }
  }
}
module.exports = recover;
