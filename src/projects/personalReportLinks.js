// A report deletion also removes related rows. Resolve the whole report
// before the ordinary per-row merge can apply just part of that deletion.
function members(entries) {
  const groups = new Map();
  const attachments = new Map();
  const comments = new Map();
  const nested = [];
  function add(id, entry) {
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(entry);
  }
  for (const entry of entries.values()) {
    const r = entry.row;
    if (!r) continue;
    switch (JSON.parse(entry.entity)[0]) {
      case 'local_reports':
        add(r.item, entry);
        break;
      case 'attachments':
        attachments.set(r.id, r.report_id);
        add(r.report_id, entry);
        break;
      case 'report_comments':
        comments.set(r.id, r.report_id);
        add(r.report_id, entry);
        break;
      case 'report_categories':
      case 'report_schedules':
        add(r.report_id, entry);
        break;
      case 'sprint_group_members':
        if (!r.report_owner) add(r.report_id, entry);
        break;
      case 'project_comment_auth':
      case 'project_originals':
        nested.push(entry);
        break;
    }
  }
  for (const entry of nested) {
    const { attachment, comment } = entry.row;
    const id = attachment ? attachments.get(attachment) : comments.get(comment);
    if (id) add(id, entry);
  }
  return groups;
}

module.exports = function reportDecisions(current, entries, dominates, select) {
  const decisions = new Map();
  let remote, localGroups, remoteGroups;
  for (const x of entries) {
    const local = current.get(x.entity);
    if (!local || !!local.row === !!x.row || JSON.parse(x.entity)[0] !== 'reports') continue;
    const alive = local.row ? local : x;
    const removed = local.row ? x : local;
    // An already confirmed restoration supersedes the deletion.
    if (dominates(alive.clock, removed.clock) && !dominates(removed.clock, alive.clock)) continue;
    remote ??= new Map(entries.map((e) => [e.entity, e]));
    const links = local.row
      ? (localGroups ??= members(current))
      : (remoteGroups ??= members(remote));
    const group = [alive, ...(links.get(alive.row.id) || [])];
    const deleted = local.row ? remote : current;
    // Also catch new comments and uploads that did not change the report body.
    if (
      group.every((item) => {
        const other = deleted.get(item.entity);
        return (
          other &&
          !other.row &&
          dominates(other.clock, item.clock) &&
          !dominates(item.clock, other.clock)
        );
      })
    )
      continue;

    const pairs = group.map(({ entity }) => [current.get(entity), remote.get(entity)]);
    const token = pairs.map((pair) => pair.map((e) => e && [e.entity, e.digest, e.clock]));
    const files = [],
      comments = [];
    for (const { entity, row } of group) {
      const kind = JSON.parse(entity)[0];
      if (kind === 'attachments') files.push(row.display_name);
      if (kind === 'report_comments') comments.push(row.author + ' · ' + row.body);
    }
    const decision = select(local, x, token, files, comments);
    if (!decision) continue;
    for (const [left, right] of pairs) {
      const entity = (left || right).entity;
      const selected = decision === 'local' ? left : right;
      decisions.set(entity, {
        entity,
        row: selected?.row ?? null,
        digest: selected?.digest ?? '-',
        localClock: left?.clock || {},
        remoteClock: right?.clock || {},
      });
    }
  }
  return decisions;
};
