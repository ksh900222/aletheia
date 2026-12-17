// Dependencies have polymorphic endpoints and therefore no SQLite foreign
// keys to schedules. Validate the combined graph before writing either side.
const { check } = require('./model');

function reconcileLinks(current, incoming, slot, choose) {
  const edges = new Map();
  for (const x of current.values()) {
    const r = x.row;
    if (!r || !r.pred_type || JSON.parse(x.entity)[0] !== 'dependencies') continue;
    const key = JSON.stringify([r.pred_type, r.pred_id, r.succ_type, r.succ_id, r.link_type]);
    const existing = edges.get(key);
    if (!existing) {
      edges.set(key, x);
      continue;
    }
    // Two separate creations have distinct sync identities but the same
    // SQLite unique key. Keep a stable original, tombstone the other identity.
    const [local, remote] = incoming.has(x.entity) ? [existing, x] : [x, existing];
    const a = local.row,
      b = remote.row;
    let keep;
    if (a.on_delay === b.on_delay && a.relation === b.relation && a.lag_days === b.lag_days)
      keep =
        a.created_at < b.created_at || (a.created_at === b.created_at && a.id < b.id)
          ? local
          : remote;
    else {
      const decision = choose(local, remote);
      if (!decision) continue;
      keep = decision === 'local' ? local : remote;
    }
    edges.set(key, keep);
    const other = keep === local ? remote : local;
    const clock = { ...other.clock, [slot]: (other.clock[slot] || 0) + 1 };
    const removed = { entity: other.entity, row: null, digest: '-', clock };
    current.set(other.entity, removed);
    incoming.set(other.entity, removed);
  }
  return edges.values();
}

function validate(current, edges) {
  const find = (kind, id) => current.get(JSON.stringify([kind, id]))?.row;
  const categoryOwner = new Map(),
    taskOwner = new Map(),
    tasks = [];
  for (const { entity, row } of current.values()) {
    if (!row) continue;
    const kind = JSON.parse(entity)[0];
    if (kind === 'schedules') tasks.push(row);
    if (!['local_categories', 'local_schedules', 'project_tasks'].includes(kind)) continue;
    const owners = kind === 'local_categories' ? categoryOwner : taskOwner;
    const id = row.item ?? row.schedule;
    check(
      !owners.has(id) || owners.get(id) === row.project,
      '두 PC에서 같은 항목을 다른 프로젝트에 배정했습니다. 프로젝트 소속을 확인하세요.'
    );
    owners.set(id, row.project);
  }
  for (const task of tasks) {
    check(
      categoryOwner.get(task.category_id) === taskOwner.get(task.id),
      '일정과 카테고리의 프로젝트가 다릅니다. 두 PC의 프로젝트 소속을 확인하세요. · ' + task.title
    );
  }
  const graph = new Map();
  function endpoint(type, id) {
    const key = type + '/' + id;
    if (!graph.has(key)) {
      const schedule = type === 'schedule';
      const item = find(schedule ? 'schedules' : 'categories', id);
      check(
        item,
        '한 PC에서 삭제한 항목에 다른 PC가 연결을 추가했습니다. 삭제한 항목을 복원하거나 새 연결을 해제하세요.'
      );
      graph.set(key, {
        name: item.title || item.name,
        project: categoryOwner.get(schedule ? item.category_id : id),
        count: 0,
        next: [],
      });
    }
    return graph.get(key);
  }
  for (const { row } of edges) {
    const from = endpoint(row.pred_type, row.pred_id);
    const to = endpoint(row.succ_type, row.succ_id);
    check(
      from.project === to.project,
      '다른 프로젝트의 일정이 연결되었습니다. ' + from.name + ' → ' + to.name
    );
    if (row.link_type !== 'strong') continue;
    from.next.push(to);
    to.count++;
  }
  // Kahn's algorithm avoids recursion on long chains. A remaining cycle
  // can be created by two individually valid offline edits.
  const queue = [...graph.values()].filter((n) => !n.count);
  for (const node of queue) {
    for (const next of node.next) {
      next.count--;
      if (!next.count) queue.push(next);
    }
  }
  if (queue.length !== graph.size) {
    const names = [...graph.values()]
      .filter((n) => n.count)
      .slice(0, 4)
      .map((n) => n.name);
    throw Error(
      '선후행 관계가 순환합니다. 한쪽 PC에서 연결을 수정하세요. 관련 항목 · ' + names.join(', ')
    );
  }
}

module.exports = { reconcileLinks, validate };
