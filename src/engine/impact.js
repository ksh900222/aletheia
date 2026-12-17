const db = require('../db');
const scheduler = require('./scheduler');
const isDate = require('../isoDate');
const { computeVersion } = require('../team/exporter');

const read = db.prepare(`SELECT s.id, s.category_id, c.name AS category, s.title, s.status,
  s.planned_start, s.planned_end, s.actual_start AS start, s.actual_end AS end
  FROM schedules s JOIN categories c ON c.id=s.category_id ORDER BY s.id`);
const strong = db.prepare("SELECT * FROM dependencies WHERE link_type='strong' ORDER BY id");
const move = db.prepare(`UPDATE schedules SET planned_start=?, planned_end=? WHERE id=?`);
const revision = db.prepare('SELECT COALESCE(MAX(id),0) AS version FROM schedule_history WHERE schedule_id=?');

function graph(rows) {
  const byId = new Map(rows.map(r => [r.id, r]));
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.category_id)) groups.set(r.category_id, []);
    groups.get(r.category_id).push(r);
  }
  function endpoint(type, id) {
    if (type === 'schedule') return byId.has(id) ? [byId.get(id)] : [];
    return groups.get(id) || [];
  }
  const outgoing = new Map(), incoming = new Map(), tight = new Map();
  function connect(map, a, b) {
    if (!map.has(a)) map.set(a, new Set());
    map.get(a).add(b);
  }
  const conflicts = [];
  for (const edge of strong.all()) {
    const left = endpoint(edge.pred_type, edge.pred_id);
    const right = endpoint(edge.succ_type, edge.succ_id);
    if (!left.length || !right.length) continue;
    const min = list => list.reduce((d, r) => d < r.start ? d : r.start, list[0].start);
    const max = list => list.reduce((d, r) => d > r.end ? d : r.end, list[0].end);
    const required = scheduler.requiredStart(edge, min(left), max(left), min(right), max(right));
    const current = min(right);
    if (required && current && current < required) {
      conflicts.push({ id: edge.id, pred: scheduler.entityLabel(edge.pred_type, edge.pred_id),
        succ: scheduler.entityLabel(edge.succ_type, edge.succ_id), required, current,
        relation: edge.relation, lag_days: edge.lag_days });
    }
    for (const a of left) for (const b of right) {
      if (a.id === b.id) continue;
      connect(outgoing, a.id, b.id);
      connect(incoming, b.id, a.id);
      // Only automatic constraints with no slack propagate a one-day delay.
      // Category edges describe group bounds, not individual binding jobs.
      if (edge.on_delay === 'auto_shift' && edge.pred_type === 'schedule' &&
          edge.succ_type === 'schedule' && current && current === required) {
        connect(tight, a.id, b.id);
      }
    }
  }
  return { outgoing, incoming, tight, byId, conflicts };
}

// Breadth-first distances deduplicate diamonds, multiple roots and overlapping groups.
function distances(links, roots) {
  const queue = [...roots], depth = new Map(queue.map(id => [id,0]));
  for (const id of queue) {
    for (const target of links.get(id) || []) {
      if (depth.has(target)) continue;
      depth.set(target, depth.get(id)+1);
      queue.push(target);
    }
  }
  return depth;
}

function scopedRows(home) {
  const rows=read.all();
  return home ? rows.filter(home.schedule) : rows;
}
function bottlenecks(home) {
  const rows = scopedRows(home);
  const {outgoing, tight, byId, conflicts} = graph(rows);
  const active = rows.filter(r => r.status !== 'done');
  const unfinished = id => byId.get(id).status !== 'done';
  const ranking = [];
  for (const r of active) {
    if (!outgoing.has(r.id)) continue;
    const reachable = distances(outgoing, [r.id]);
    const bound = distances(tight, [r.id]);
    let direct = 0, indirect = 0, exposed = 0;
    const sample = [];
    for (const [id, depth] of reachable) {
      if (!depth || !unfinished(id)) continue;
      if (depth === 1) direct++; else indirect++;
      if (bound.has(id)) exposed++;
      if (sample.length < 5) sample.push(byId.get(id).title);
    }
    if (direct + indirect) ranking.push({id:r.id, title:r.title, category:r.category,
      status:r.status, direct, indirect, exposed, sample});
  }
  ranking.sort((a,b) => b.exposed-a.exposed || (b.direct+b.indirect)-(a.direct+a.indirect) || a.id-b.id);
  return {active:active.length, ranking, conflicts};
}

function compare(before, after, roots, cascade) {
  const {outgoing, incoming, byId} = graph(after);
  const forward = distances(outgoing, roots), reverse = distances(incoming, roots);
  const changes = [];
  const counts = {selected:0, direct:0, indirect:0, upstream:0, related:0};
  for (const old of before) {
    const row = byId.get(old.id);
    if (old.start === row.start && old.end === row.end &&
        old.planned_start === row.planned_start && old.planned_end === row.planned_end) continue;
    const distance = forward.get(old.id);
    const kind = distance === 0 ? 'selected' : distance === 1 ? 'direct' :
      distance > 1 ? 'indirect' : reverse.has(old.id) ? 'upstream' : 'related';
    counts[kind]++;
    changes.push({ id:old.id, title:old.title, category:old.category, kind,
      before:[old.start,old.end], after:[row.start,row.end],
      plan:[row.planned_start,row.planned_end],
      days:old.end && row.end ? scheduler.diffDays(old.end,row.end) : null });
  }
  const order = Object.keys(counts);
  changes.sort((a,b) => order.indexOf(a.kind)-order.indexOf(b.kind) || a.id-b.id);
  const last = rows => rows.reduce((date,r) => r.end > date ? r.end : date,'');
  const start = last(before), end = last(after);
  return {counts, changes, conflicts:cascade.conflicts,
    finish:{before:start, after:end, days:start && end ? scheduler.diffDays(start,end) : null}};
}

function run(body, preview, owner, home) {
  const moves = body?.moves;
  if (!Array.isArray(moves) || !moves.length) return {error:'invalid_moves'};
  const rollback = new Error('preview');
  let report;
  try {
    return db.transaction(() => {
      const version = computeVersion();
      if (!preview && version !== body.version) return {error:'preview_changed',status:409};
      const before = scopedRows(home), byId = new Map(before.map(r => [r.id,r]));
      const roots = new Set();
      for (const m of moves) {
        if (!m || !byId.has(m.id) || roots.has(m.id) || !isDate(m.planned_start) ||
            !isDate(m.planned_end) || m.planned_start > m.planned_end) return {error:'invalid_moves'};
        if (owner && m.history_version !== undefined && revision.get(m.id).version !== m.history_version) {
          return {error:'schedule_changed',status:409};
        }
        // Undo/redo must start from the dates left by the original operation.
        const current = byId.get(m.id);
        if (m.base !== undefined && (current.planned_start !== m.base?.planned_start ||
            current.planned_end !== m.base?.planned_end)) {
          return {error:'schedule_changed',status:409};
        }
        roots.add(m.id);
      }
      report = db.scheduleTransaction('edit', () => {
        for (const m of moves) move.run(m.planned_start,m.planned_end,m.id);
        const cascade = scheduler.recomputeFromScheduleChanges(roots);
        return {version, ...compare(before,scopedRows(home),roots,cascade)};
      })();
      // Unwind the outer transaction, including SQLite triggers, history and revision.
      if (preview) throw rollback;
      return report;
    }).immediate();
  } catch (e) {
    if (e !== rollback) throw e;
    return report;
  }
}
module.exports = {run, bottlenecks};
