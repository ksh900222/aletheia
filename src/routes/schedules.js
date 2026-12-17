const express = require('express');
const db = require('../db');
const scheduler = require('../engine/scheduler');

const router = express.Router();
const home = require('../projects/home');
router.param('id',(req,res,next,value)=>{
  const id=Number(value);
  if (!Number.isSafeInteger(id) || (req.home && !req.home.schedule({id}))) return res.sendStatus(404);
  if (req.method!=='GET' && !home.writable(req,'schedule',id)) return res.sendStatus(423);
  next();
});
const tracking = require('../scheduleTracking');
const impact = require('../engine/impact');
const {computeVersion} = require('../team/exporter');
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
const getTracking = db.prepare(`SELECT baseline_start, baseline_end, baseline_source,
  performed_start, performed_end, COALESCE((SELECT MAX(id) FROM schedule_history
  WHERE schedule_id=t.schedule_id),0) AS history_version
  FROM schedule_tracking t WHERE schedule_id=?`);
const setDates = db.prepare('UPDATE schedule_tracking SET performed_start=?, performed_end=? WHERE schedule_id=?');
const history = db.prepare(`SELECT id, recorded_at, source, changes FROM schedule_history
  WHERE schedule_id=? AND id < ? ORDER BY id DESC LIMIT 21`);

router.get('/analysis/bottlenecks', (req, res) => res.json(impact.bottlenecks(req.home)));
for (const path of ['/preview','/apply']) {
  router.post(path, (req, res) => {
    const preview = path === '/preview';
    if (preview) res.locals.preview = true;
    if (Array.isArray(req.body?.moves) && req.body.moves.some(m=>Number.isInteger(m?.id) && !home.writable(req,'schedule',m.id))) return res.sendStatus(404);
    const result = impact.run(req.body, preview, req.isOwner, req.home);
    if (result.error) return res.status(result.status || 400).json({error:result.error});
    res.json(result);
  });
}

router.get('/:id/history', (req, res) => {
  const id = Number(req.params.id);
  if (!req.isOwner || !getTracking.get(id)) return res.status(404).json({error:'not_found'});
  const cursor = Number(req.query.before ?? Number.MAX_SAFE_INTEGER);
  if (!Number.isSafeInteger(cursor) || cursor <= 0) return res.status(400).json({error:'invalid_cursor'});
  const rows = history.all(id, cursor);
  const items = rows.slice(0,20).map(r => ({...r, changes: JSON.parse(r.changes)}));
  res.json({items, next: rows.length > 20 ? items[19].id : null});
});

const isIsoDate = require('../isoDate');
const STATUSES = new Set([
  'not_started',
  'in_progress',
  'pending',
  'blocked',
  'done',
]);

router.post('/batch-status',(req,res)=>{
  const {items,status}=req.body||{};
  if(!STATUSES.has(status)||!Array.isArray(items)||!items.length||items.some(m=>!Number.isInteger(m?.id)))return res.status(400).json({error:'invalid_status'});
  if (items.some(m=>!home.writable(req,'schedule',m.id))) return res.sendStatus(404);
  const change=db.prepare(`UPDATE schedules SET status=?,priority=CASE WHEN ?='done' THEN NULL ELSE priority END,updated_at=datetime('now') WHERE id=?`);
  const ok=db.scheduleTransaction('edit',()=>{
    if(items.some(m=>{
      const row=getTracking.get(m.id);
      return !row||(req.isOwner&&m.history_version!==undefined&&m.history_version!==row.history_version);
    }))return false;
    for(const m of items)change.run(status,status,m.id);
    return true;
  })();
  if(!ok)return res.status(409).json({error:'schedule_changed'});
  res.json({updated:items.length});
});
const listAllStmt = db.prepare(
  `SELECT * FROM schedules ORDER BY planned_start ASC, id ASC`
);
const listByCategoryStmt = db.prepare(
  `SELECT * FROM schedules WHERE category_id = ? ORDER BY planned_start ASC, id ASC`
);
const getStmt = db.prepare(`SELECT * FROM schedules WHERE id = ?`);
const categoryExistsStmt = db.prepare(
  `SELECT 1 FROM categories WHERE id = ?`
);
const insertStmt = db.prepare(
  `INSERT INTO schedules
     (category_id, title, description, planned_start, planned_end,
      actual_start, actual_end, status, priority)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
);
const updateStmt = db.prepare(
  `UPDATE schedules
     SET category_id = ?, title = ?, description = ?,
         planned_start = ?, planned_end = ?,
         actual_start = ?, actual_end = ?,
         status = ?, priority = ?, updated_at = datetime('now')
   WHERE id = ?`
);
// 우선순위 1~3 은 각각 프로젝트 안에서 한 스케줄만 가질 수 있다. 새로 지정하면
// 기존 보유 스케줄에서 회수(자동 이전). updated_at 도 갱신해 팀 스냅샷
// 버전 지문이 바뀌도록 한다.
const priorityHolder = `WHERE priority = ? AND id != ?
     AND (SELECT project FROM local_categories WHERE item=category_id) IS
         (SELECT project FROM local_categories WHERE item=?)`;
const clearPriorityStmt = db.prepare(
  `UPDATE schedules SET priority = NULL, updated_at = datetime('now') ${priorityHolder}`
);
const heldPriority = db.prepare(`SELECT 1 FROM schedules ${priorityHolder}`);
const deleteStmt = db.prepare(`DELETE FROM schedules WHERE id = ?`);
const deleteDepsBySchedule = db.prepare(
  `DELETE FROM dependencies
     WHERE (pred_type = 'schedule' AND pred_id = ?)
        OR (succ_type = 'schedule' AND succ_id = ?)`
);

function validateDates(start, end) {
  if (!isIsoDate(start)) return 'planned_start_invalid';
  if (!isIsoDate(end)) return 'planned_end_invalid';
  if (start > end) return 'end_before_start';
  return null;
}

// priority: null(없음) 또는 1~3. 그 외 값은 invalid.
function normalizePriority(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (n === 1 || n === 2 || n === 3) return n;
  return 'invalid';
}

function withSlack(row, owner) {
  if (!row) return row;
  return { ...row, ...(owner ? getTracking.get(row.id) : {}),
    forecast_start: row.actual_start, forecast_end: row.actual_end, slack_days: scheduler.slackDaysFor(row.id) };
}

router.get('/', (req, res) => {
  const { category_id } = req.query;
  let rows;
  if (category_id !== undefined) {
    const cid = Number(category_id);
    if (!Number.isInteger(cid)) {
      return res.status(400).json({ error: 'invalid_category_id' });
    }
    rows = listByCategoryStmt.all(cid);
  } else {
    rows = listAllStmt.all();
  }
  res.json((req.home ? rows.filter(req.home.schedule) : rows).map(row => withSlack(row, req.isOwner)));
});

router.get('/:id', (req, res) => {
  const row = getStmt.get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'not_found' });
  res.json(withSlack(row, req.isOwner));
});

router.post('/', (req, res) => {
  const {
    category_id,
    title,
    description = null,
    planned_start,
    planned_end,
    status = 'pending',
    priority = null,
  } = req.body || {};

  const cid = Number(category_id);
  if (!Number.isInteger(cid) || !categoryExistsStmt.get(cid)) {
    return res.status(400).json({ error: 'invalid_category_id' });
  }
  if (!home.writable(req,'category',cid)) return res.status(404).json({error:'선택한 프로젝트의 카테고리가 아닙니다.'});
  if (!title || typeof title !== 'string' || !title.trim()) {
    return res.status(400).json({ error: 'title_required' });
  }
  const dateErr = validateDates(planned_start, planned_end);
  if (dateErr) return res.status(400).json({ error: dateErr });
  if (!STATUSES.has(status)) {
    return res.status(400).json({ error: 'invalid_status' });
  }
  let prio = normalizePriority(priority);
  if (prio === 'invalid') {
    return res.status(400).json({ error: 'invalid_priority' });
  }
  if (status === 'done') prio = null; // done 은 우선순위를 가질 수 없음

  if (req.body.private_project)
    return res.status(409).json({ error: '일정별 비공개 설정이 없어졌습니다. 새로고침하세요.' });
  const performed = tracking.validate(req.body || {}, null, req.isOwner);
  if (performed.error) return res.status(performed.status || 400).json({ error: performed.error });

  const { newId, cascade } = db.scheduleTransaction('edit', () => {
    if (prio !== null) clearPriorityStmt.run(prio, -1,cid);
    const info = insertStmt.run(
      cid,
      title.trim(),
      description,
      planned_start,
      planned_end,
      planned_start,
      planned_end,
      status,
      prio
    );
    const newId = info.lastInsertRowid;
    const project = req.home || home.categoryScope(cid);
    if (project) project.addSchedule(newId);
    if (performed.dates) setDates.run(...performed.dates, newId);
    return { newId, cascade: scheduler.recomputeFromScheduleChange(newId) };
  })();
  res.status(201).json({
    schedule: withSlack(getStmt.get(newId), req.isOwner),
    cascade,
  });
});

router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = getStmt.get(id);
  if (!existing) return res.status(404).json({ error: 'not_found' });

  const body = req.body || {};
  if (body.preview_version !== undefined && body.preview_version !== computeVersion()) {
    return res.status(409).json({error:'preview_changed'});
  }
  const tracked = getTracking.get(id);
  if (req.isOwner && body.history_version !== undefined && body.history_version !== tracked.history_version) {
    return res.status(409).json({ error: 'schedule_changed' });
  }
  if (body.base !== undefined && (!body.base ||
      Object.keys(body.base).some(key => !['category_id', 'status', 'priority'].includes(key) ||
        existing[key] !== body.base[key]))) {
    return res.status(409).json({ error: 'schedule_changed' });
  }
  const performed = tracking.validate(body, tracked, req.isOwner);
  if (performed.error) return res.status(performed.status || 400).json({ error: performed.error });
  const newPlannedStart = body.planned_start ?? existing.planned_start;
  const newPlannedEnd = body.planned_end ?? existing.planned_end;
  const plannedChanged =
    newPlannedStart !== existing.planned_start ||
    newPlannedEnd !== existing.planned_end;

  // If planned dates changed and caller didn't override actuals, snap actuals to the new plan.
  // The recompute pass below will then re-apply any cascades downstream.
  const newActualStart =
    body.actual_start ?? (plannedChanged ? newPlannedStart : existing.actual_start);
  const newActualEnd =
    body.actual_end ?? (plannedChanged ? newPlannedEnd : existing.actual_end);

  const newCategoryId = body.category_id ?? existing.category_id;
  const newTitle = body.title ?? existing.title;
  const newDescription = body.description === undefined ? existing.description : body.description;
  const newStatus = body.status ?? existing.status;

  const cid = Number(newCategoryId);
  if (!Number.isInteger(cid) || !categoryExistsStmt.get(cid)) {
    return res.status(400).json({ error: 'invalid_category_id' });
  }
  if (home.projectOf('category',cid)!==home.projectOf('category',existing.category_id))
    return res.status(409).json({error:'다른 프로젝트의 카테고리로 이동할 수 없습니다.'});
  if (!newTitle || typeof newTitle !== 'string' || !newTitle.trim()) {
    return res.status(400).json({ error: 'title_required' });
  }
  const dateErr = validateDates(newPlannedStart, newPlannedEnd);
  if (dateErr) return res.status(400).json({ error: dateErr });
  if (!STATUSES.has(newStatus)) {
    return res.status(400).json({ error: 'invalid_status' });
  }
  let newPriority = normalizePriority(
    body.priority !== undefined ? body.priority : existing.priority
  );
  if (newPriority === 'invalid') {
    return res.status(400).json({ error: 'invalid_priority' });
  }
  if (newStatus === 'done') newPriority = null; // done 이 되면 우선순위 해제

  // Undoing completion must not silently take a reassigned priority.
  if (body.base?.priority !== undefined && newPriority !== null && heldPriority.get(newPriority, id, cid))
    return res.status(409).json({ error: 'priority_taken' });

  const cascade = db.scheduleTransaction('edit', () => {
    if (newPriority !== null) clearPriorityStmt.run(newPriority, id,cid);
    updateStmt.run(
      cid,
      newTitle.trim(),
      newDescription,
      newPlannedStart,
      newPlannedEnd,
      newActualStart,
      newActualEnd,
      newStatus,
      newPriority,
      id
    );
    if (performed.dates) setDates.run(...performed.dates, id);
    if (!plannedChanged && cid === existing.category_id &&
        newActualStart === existing.actual_start && newActualEnd === existing.actual_end) {
      return { shifted: [], conflicts: [] };
    }
    if (cid !== existing.category_id) {
      for (const neighbor of strongNeighborScheduleIds(existing)) {
        scheduler.recomputeFromScheduleChange(neighbor);
      }
    }
    return scheduler.recomputeFromScheduleChange(id);
  })();
  res.json({
    schedule: withSlack(getStmt.get(id), req.isOwner),
    cascade,
  });
});

// Collect strong-edge neighbors (other schedules) of a given schedule, both
// via direct schedule endpoints and via category endpoints that resolve to
// the schedule's category. Used pre-DELETE so we can re-cascade the
// surviving neighbors after the row + edges are gone — otherwise the freed
// neighbors keep any stale actual_* the deleted schedule had pulled them to.
function strongNeighborScheduleIds(schedule) {
  if (!schedule) return [];
  const rows = db
    .prepare(
      `SELECT pred_type, pred_id, succ_type, succ_id FROM dependencies
        WHERE link_type = 'strong'
          AND (
               (pred_type = 'schedule' AND pred_id = ?)
            OR (succ_type = 'schedule' AND succ_id = ?)
            OR (pred_type = 'category' AND pred_id = ?)
            OR (succ_type = 'category' AND succ_id = ?)
          )`
    )
    .all(schedule.id, schedule.id, schedule.category_id, schedule.category_id);
  const out = new Set();
  for (const r of rows) {
    if (r.pred_type === 'schedule' && r.pred_id !== schedule.id) {
      out.add(r.pred_id);
    } else if (r.pred_type === 'category') {
      const ids = db
        .prepare(`SELECT id FROM schedules WHERE category_id = ? AND id != ?`)
        .all(r.pred_id, schedule.id)
        .map((x) => x.id);
      for (const id of ids) out.add(id);
    }
    if (r.succ_type === 'schedule' && r.succ_id !== schedule.id) {
      out.add(r.succ_id);
    } else if (r.succ_type === 'category') {
      const ids = db
        .prepare(`SELECT id FROM schedules WHERE category_id = ? AND id != ?`)
        .all(r.succ_id, schedule.id)
        .map((x) => x.id);
      for (const id of ids) out.add(id);
    }
  }
  return [...out];
}

const trash = require('../work/trash');
router.get('/:id/impact', (req, res) => {
  if (!req.isOwner) return res.sendStatus(403);
  const id = Number(req.params.id);
  const row = getStmt.get(id);
  if (!row) return res.status(404).json({ error: 'not_found' });
  res.json({
    ...trash.impact('schedules', id), title: row.title,
    history_version: getTracking.get(id).history_version,
  });
});

router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = getStmt.get(id);
  if (!existing) return res.status(404).json({ error: 'not_found' });
  const neighborIds = strongNeighborScheduleIds(existing);

  // Atomic: edge cleanup, row delete, and neighbor recompute live in one
  // transaction. Otherwise a process kill between delete and recompute would
  // leave neighbors with stale actual_* tied to the deleted schedule.
  const deleted = db.scheduleTransaction('edit', () => {
    if (req.body?.token !== undefined && req.body.token !== trash.impact('schedules', id).token)
      return false;
    if (req.body?.undoCopy !== undefined && !trash.unchangedCopy(id, req.body.undoCopy, req.body.base))
      return false;
    trash.capture('schedules', id);
    deleteDepsBySchedule.run(id, id);
    deleteStmt.run(id);
    scheduler.recomputeFromScheduleChanges([...neighborIds], { forwardOnly: true });
    return true;
  })();
  if (!deleted) return res.status(409).json({ error: 'schedule_changed' });
  res.status(204).end();
});


module.exports = router;
