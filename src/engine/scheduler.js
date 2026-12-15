// Dependency engine.
//
// Concepts:
//   - Entities are polymorphic: type ∈ { 'schedule', 'category' } + id.
//   - Strong edges compare start/start, finish/start or finish/finish.
//     Dates are inclusive. FS starts the next day, before any extra lag.
//   - Weak edge A ↔ B (modeled as a single row): does NOT cascade. Used for slack display:
//       slack_days(X) = max(0, max(actual_end of weak siblings) − X.actual_end)
//   - Category as endpoint:
//       end(category)   = MAX(actual_end)   of its schedules
//       start(category) = MIN(actual_start) of its schedules
//       shifting a category = shifting every schedule in it by the same delta.

const db = require('../db');

const DAY_MS = 86400000;

function parseDate(s) {
  return s ? new Date(`${s}T00:00:00Z`) : null;
}
function toISO(d) {
  if (d.getUTCFullYear() < 0 || d.getUTCFullYear() > 9999) throw new Error('schedule_date_overflow');
  return d.toISOString().slice(0, 10);
}
function addDays(iso, days) {
  const d = parseDate(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return toISO(d);
}
function diffDays(fromIso, toIso) {
  return Math.round(
    (parseDate(toIso).getTime() - parseDate(fromIso).getTime()) / DAY_MS
  );
}

// ----- entity lookups -----
function getSchedule(id) {
  return db.prepare(`SELECT * FROM schedules WHERE id = ?`).get(id);
}
function getCategory(id) {
  return db.prepare(`SELECT * FROM categories WHERE id = ?`).get(id);
}
function entityExists(type, id) {
  if (type === 'schedule') return !!getSchedule(id);
  if (type === 'category') return !!getCategory(id);
  return false;
}
function entityLabel(type, id) {
  if (type === 'schedule') {
    const s = getSchedule(id);
    return s ? `[S] ${s.title}` : `[S#${id} (deleted)]`;
  }
  const c = getCategory(id);
  return c ? `[C] ${c.name}` : `[C#${id} (deleted)]`;
}

function entityEnd(type, id) {
  if (type === 'schedule') {
    const r = getSchedule(id);
    return r ? r.actual_end : null;
  }
  const r = db
    .prepare(`SELECT MAX(actual_end) AS v FROM schedules WHERE category_id = ?`)
    .get(id);
  return r?.v ?? null;
}
function entityStart(type, id) {
  if (type === 'schedule') {
    const r = getSchedule(id);
    return r ? r.actual_start : null;
  }
  const r = db
    .prepare(
      `SELECT MIN(actual_start) AS v FROM schedules WHERE category_id = ?`
    )
    .get(id);
  return r?.v ?? null;
}

// Resolve an entity reference to the set of schedule ids it covers.
function expandToScheduleIds(type, id) {
  if (type === 'schedule') return [id];
  return db
    .prepare(`SELECT id FROM schedules WHERE category_id = ?`)
    .all(id)
    .map((r) => r.id);
}

// ----- cycle detection (only over strong edges; weak edges are non-directional) -----
// excludeEdgeId: when editing an existing dependency, treat the row being edited as
//                already removed so we don't false-positive on its old endpoints.
function wouldCreateCycle(predType, predId, succType, succId, excludeEdgeId = null) {
  if (predType === succType && predId === succId) return true;
  // Walk forward from succ via outbound STRONG edges; if we reach pred, it's a cycle.
  const visited = new Set();
  const stack = [{ type: succType, id: succId }];
  while (stack.length) {
    const n = stack.pop();
    const key = `${n.type}:${n.id}`;
    if (visited.has(key)) continue;
    visited.add(key);
    if (n.type === predType && n.id === predId) return true;
    let sql =
      `SELECT succ_type, succ_id FROM dependencies
       WHERE pred_type = ? AND pred_id = ? AND link_type = 'strong'`;
    const params = [n.type, n.id];
    if (excludeEdgeId !== null) {
      sql += ' AND id != ?';
      params.push(excludeEdgeId);
    }
    const out = db.prepare(sql).all(...params);
    for (const e of out) stack.push({ type: e.succ_type, id: e.succ_id });
  }
  return false;
}

// ----- predecessors / successors lookup -----
function strongPredecessorsOf(type, id) {
  return db
    .prepare(
      `SELECT *
         FROM dependencies
        WHERE link_type = 'strong' AND succ_type = ? AND succ_id = ?`
    )
    .all(type, id);
}
// Shift a single schedule by N days (preserve duration).
function shiftScheduleBy(scheduleId, deltaDays) {
  const s = getSchedule(scheduleId);
  if (!s || !s.actual_start || !s.actual_end) return;
  const newStart = addDays(s.actual_start, deltaDays);
  const newEnd = addDays(s.actual_end, deltaDays);
  db.prepare(
    `UPDATE schedules
        SET actual_start = ?, actual_end = ?, updated_at = datetime('now')
      WHERE id = ?`
  ).run(newStart, newEnd, scheduleId);
}

// Express all three constraints as a minimum start date. FF accounts for
// the successor's duration, including the span of a category endpoint.
function requiredStart(edge, predStart, predEnd, succStart, succEnd) {
  const { relation, lag_days: lag } = edge;
  if (!predStart || !succStart) return null;
  if (relation === 'FS') return predEnd && addDays(predEnd, 1 + lag);
  if (relation === 'FF') {
    return predEnd && succEnd && addDays(predEnd, lag - diffDays(succStart, succEnd));
  }
  return addDays(predStart, lag);
}

function violation(e) {
  const current = entityStart(e.succ_type, e.succ_id);
  const required = requiredStart(e, entityStart(e.pred_type, e.pred_id),
    e.relation === 'SS' ? null : entityEnd(e.pred_type, e.pred_id), current,
    e.relation === 'FF' ? entityEnd(e.succ_type, e.succ_id) : null);
  return required && current < required ? { current, required } : null;
}

// Preserve the edited anchor by bringing its binding predecessors forward.
function backwardPass(initial, result, selected = new Set()) {
  const visited = new Set();
  const queue = [...initial];
  while (queue.length) {
    const node = queue.shift();
    const key = `${node.type}:${node.id}`;
    if (visited.has(key)) continue;
    visited.add(key);

    for (const p of strongPredecessorsOf(node.type, node.id)) {
      // A selected successor can have a plan earlier than its forecast.
      // Do not pull another selected job back to that plan during a group move.
      if (selected.size > 1 && expandToScheduleIds(p.pred_type, p.pred_id).some(id => selected.has(id))) continue;
      if (p.on_delay === 'auto_shift') {
        const v = violation(p);
        if (!v) continue;
        const delta = diffDays(v.required, v.current);
        const ids = expandToScheduleIds(p.pred_type, p.pred_id);
        for (const sid of ids) shiftScheduleBy(sid, delta);
        const newStart = entityStart(p.pred_type, p.pred_id);
        const newEnd = entityEnd(p.pred_type, p.pred_id);
        result.shifted.push({
          type: p.pred_type,
          id: p.pred_id,
          label: entityLabel(p.pred_type, p.pred_id),
          delta_days: delta,
          new_start: newStart,
          new_end: newEnd,
        });
        queue.push({ type: p.pred_type, id: p.pred_id });
        if (p.pred_type === 'schedule') {
          const ps = getSchedule(p.pred_id);
          if (ps) queue.push({ type: 'category', id: ps.category_id });
        }
      }
    }
  }
}

// Process prerequisites first even if users linked the chain in reverse.
// Legacy category endpoints can overlap their members, so retain the bounded
// convergence pass for mixed graphs and for cycles in imported data.
function orderedEdges(edges) {
  if (edges.some(e => e.pred_type !== 'schedule' || e.succ_type !== 'schedule')) return edges;
  const incoming = new Map(), outgoing = new Map();
  for (const edge of edges) {
    const {pred_id: from, succ_id: to} = edge;
    if (!outgoing.has(from)) outgoing.set(from, []);
    outgoing.get(from).push(edge);
    incoming.set(to, (incoming.get(to) || 0) + 1);
  }
  const ready = [...outgoing.keys()].filter(id => !incoming.has(id));
  const sorted = [];
  for (const id of ready) {
    for (const edge of outgoing.get(id) || []) {
      sorted.push(edge);
      const next = edge.succ_id;
      incoming.set(next, incoming.get(next) - 1);
      if (!incoming.get(next)) ready.push(next);
    }
  }
  return sorted.length === edges.length ? sorted : edges;
}

// A category shift also changes its members' outgoing constraints. Revisit
// every affected edge until stable, including branches not reached from the
// edited node. A warning never moves a schedule, even with mixed predecessors.
function settle(ids, result) {
  const scope = new Set(ids);
  const edges = orderedEdges(db.prepare(`SELECT * FROM dependencies
    WHERE link_type='strong' ORDER BY id`).all().filter(e =>
      expandToScheduleIds(e.pred_type, e.pred_id).some(id => scope.has(id))));
  // Overlapping category and schedule edges can imply impossible constraints.
  // Abort the transaction instead of committing a partially shifted result.
  for (let pass = 0; ; pass++) {
    let changed = false;
    for (const e of edges) {
      if (e.on_delay !== 'auto_shift') continue;
      const v = violation(e);
      if (!v) continue;
      if (pass >= ids.length + edges.length) throw new Error('schedule_constraints_unstable');
      const { succ_type: type, succ_id: id } = e;
      const delta = diffDays(v.current, v.required);
      for (const sid of expandToScheduleIds(type, id)) shiftScheduleBy(sid, delta);
      result.shifted.push({ type, id, label: entityLabel(type, id), delta_days: delta,
        new_start: entityStart(type, id), new_end: entityEnd(type, id) });
      changed = true;
    }
    if (!changed) break;
  }
  for (const e of edges) {
    const v = violation(e);
    if (!v) continue;
    const { succ_type: type, succ_id: id } = e;
    result.conflicts.push({ type, id, edge_id: e.id, relation: e.relation, lag_days: e.lag_days, label: entityLabel(type, id),
      current_start: v.current, required_min_start: v.required,
      predecessor_label: entityLabel(e.pred_type, e.pred_id) });
  }
  return result;
}

// Walk the strong-edge graph (both directions) from a starting schedule and
// collect every schedule id reachable. This is the "connected strong
// component" of the schedule. Category-endpoint edges are expanded into
// their member schedules so the component is purely schedule-centric.
function collectStrongComponentSchedules(startScheduleId) {
  const visited = new Set([startScheduleId]);
  const queue = [startScheduleId];
  while (queue.length) {
    const sid = queue.shift();
    const s = getSchedule(sid);
    if (!s) continue;
    // Out-edges where this schedule is pred (directly or via its category).
    const outEdges = db
      .prepare(
        `SELECT pred_type, succ_type, succ_id FROM dependencies
          WHERE link_type = 'strong'
            AND ((pred_type = 'schedule' AND pred_id = ?)
              OR (pred_type = 'category' AND pred_id = ?))`
      )
      .all(sid, s.category_id);
    // In-edges where this schedule is succ.
    const inEdges = db
      .prepare(
        `SELECT succ_type, pred_type, pred_id FROM dependencies
          WHERE link_type = 'strong'
            AND ((succ_type = 'schedule' AND succ_id = ?)
              OR (succ_type = 'category' AND succ_id = ?))`
      )
      .all(sid, s.category_id);
    // A category endpoint covers siblings even when the other endpoint is empty.
    const neighbors = outEdges.some(e => e.pred_type === 'category') ||
      inEdges.some(e => e.succ_type === 'category')
      ? expandToScheduleIds('category', s.category_id) : [];
    for (const e of outEdges) {
      for (const n of expandToScheduleIds(e.succ_type, e.succ_id)) {
        neighbors.push(n);
      }
    }
    for (const e of inEdges) {
      for (const n of expandToScheduleIds(e.pred_type, e.pred_id)) {
        neighbors.push(n);
      }
    }
    for (const n of neighbors) {
      if (!visited.has(n)) {
        visited.add(n);
        queue.push(n);
      }
    }
  }
  return [...visited];
}

// Reset the union once. A group move must not overwrite the effect of
// another anchor in the same component or depend on selection order.
function recomputeFromScheduleChanges(changed, {forwardOnly = false} = {}) {
  return db.scheduleTransaction('recompute', () => {
    const result = { shifted: [], conflicts: [] };
    const scope = new Set();
    const anchors = [];
    for (const id of [...new Set(changed)].sort((a, b) => a - b)) {
      const sched = getSchedule(id);
      if (!sched) continue;
      if (!scope.has(id)) {
        for (const member of collectStrongComponentSchedules(id)) scope.add(member);
      }
      anchors.push({ type: 'schedule', id }, { type: 'category', id: sched.category_id });
    }
    if (!scope.size) return result;
    const ids = [...scope];
    db.prepare(`UPDATE schedules SET actual_start = planned_start,
      actual_end = planned_end, updated_at = datetime('now')
      WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
    if (!forwardOnly) backwardPass(anchors, result, new Set(changed));
    return settle(ids, result);
  })();
}
function recomputeFromScheduleChange(id) {
  return recomputeFromScheduleChanges([id]);
}

// Slack for a given schedule via weak edges (schedule ↔ schedule only for now).
function slackDaysFor(scheduleId) {
  const me = getSchedule(scheduleId);
  if (!me || !me.actual_end) return 0;
  const row = db
    .prepare(
      `SELECT MAX(s2.actual_end) AS v
         FROM schedules s2
        WHERE s2.id IN (
          SELECT CASE WHEN d.pred_id = ? THEN d.succ_id ELSE d.pred_id END
            FROM dependencies d
           WHERE d.link_type = 'weak'
             AND d.pred_type = 'schedule' AND d.succ_type = 'schedule'
             AND (d.pred_id = ? OR d.succ_id = ?)
        )`
    )
    .get(scheduleId, scheduleId, scheduleId);
  if (!row?.v) return 0;
  if (row.v <= me.actual_end) return 0;
  return diffDays(me.actual_end, row.v);
}

// Full recompute (계획 갱신): snap all schedules' actual_* to planned_*, then
// re-apply every dependency. To honor user-planned dates as much as possible,
// we run BACKWARD across every schedule first (pull preds back so their
// successors can stay at planned), then FORWARD (push succs forward to fix any
// remaining unresolved conflicts, e.g. warn_only edges or chains we couldn't
// fully pull). This avoids the order-dependency where a forward push would
// pre-empt a later backward pull.
function recomputeAll() {
  const result = { shifted: [], conflicts: [] };

  return db.scheduleTransaction('recompute', () => {
    db.prepare(
      `UPDATE schedules
          SET actual_start = planned_start,
              actual_end   = planned_end,
              updated_at   = datetime('now')`
    ).run();

    const ids = db
      .prepare(`SELECT id FROM schedules ORDER BY planned_start ASC, id ASC`)
      .all()
      .map((r) => r.id);

    // Pass 1: all backward (pull binding preds for each schedule's planned position).
    for (const id of ids) {
      const sched = getSchedule(id);
      if (!sched) continue;
      backwardPass(
        [
          { type: 'schedule', id },
          { type: 'category', id: sched.category_id },
        ],
        result
      );
    }

    return settle(ids, result);
  })();
}

module.exports = {
  requiredStart, diffDays, recomputeFromScheduleChanges,
  recomputeFromScheduleChange,
  recomputeAll,
  slackDaysFor,
  wouldCreateCycle,
  entityExists,
  entityLabel,
};
