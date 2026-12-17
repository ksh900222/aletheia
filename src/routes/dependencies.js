const express = require('express');
const db = require('../db');
const scheduler = require('../engine/scheduler');
const { wouldCreateCycle, entityExists, entityLabel } = scheduler;

const router = express.Router();

// Editing links is not a request to move an intermediate job back to its
// planned start. Settle affected components from their predecessors forward.
function recomputeForEndpoints(endpoints) {
  const ids = [];
  for (const {type, id} of endpoints) {
    const sid = type === 'schedule' ? id :
      db.prepare('SELECT MIN(id) id FROM schedules WHERE category_id=?').get(id).id;
    if (sid) ids.push(sid);
  }
  scheduler.recomputeFromScheduleChanges(ids, {forwardOnly:true});
}

// H-12: 카테고리 의존성 disable (사용자 결정). 신규 생성/편집은 schedule
// 끼리만 허용. 기존 DB 의 category 타입 row 는 GET 으로는 조회 가능하지만
// 변경/추가 경로에서는 거부됨. 재활성화 시 'category' 추가만 하면 됨.
const ENTITY_TYPES = new Set(['schedule' /*, 'category'*/]);
// 'copy' 는 원본↔사본 관계 표시용. 스케줄러는 strong/weak 만 보므로 일정
// 계산에는 영향이 없고, 간트에서 전용 스타일의 선으로만 그려진다.
const LINK_TYPES = new Set(['strong', 'weak', 'copy']);
const ON_DELAY = new Set(['auto_shift', 'warn_only']);

const listStmt = db.prepare(`SELECT * FROM dependencies ORDER BY id ASC`);
const getStmt = db.prepare(`SELECT * FROM dependencies WHERE id = ?`);
const insertStmt = db.prepare(
  `INSERT INTO dependencies
     (pred_type, pred_id, succ_type, succ_id, link_type, on_delay, relation, lag_days)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
);
const updateStmt = db.prepare(
  `UPDATE dependencies
     SET pred_type = ?, pred_id = ?, succ_type = ?, succ_id = ?,
         link_type = ?, on_delay = ?, relation = ?, lag_days = ?
   WHERE id = ?`
);
const deleteStmt = db.prepare(`DELETE FROM dependencies WHERE id = ?`);

const home = require('../projects/home');
router.param('id',(req,res,next,value)=>{
  const row=getStmt.get(Number(value));
  if (!row || (req.home && !req.home.dependency(row))) return res.sendStatus(404);
  if (req.method!=='GET' && !home.writable(req,row.pred_type,row.pred_id)) return res.sendStatus(423);
  // Compare the actual link, not labels (titles may change independently).
  const base = req.body?.base;
  if (['DELETE', 'PUT'].includes(req.method) && base !== undefined &&
      ['pred_type', 'pred_id', 'succ_type', 'succ_id', 'link_type', 'on_delay', 'relation', 'lag_days']
        .some(key => row[key] !== base?.[key])) {
    return res.status(409).json({ error: 'dependency_changed' });
  }
  next();
});
function validateDependencyPayload(req,payload, edgeIdForCycleExclude = null) {
  const {
    pred_type,
    pred_id,
    succ_type,
    succ_id,
    link_type,
    on_delay,
  } = payload;

  if (!ENTITY_TYPES.has(pred_type) || !ENTITY_TYPES.has(succ_type)) {
    return { error: 'invalid_entity_type' };
  }
  if (!LINK_TYPES.has(link_type)) {
    return { error: 'invalid_link_type' };
  }
  if (!ON_DELAY.has(on_delay)) {
    return { error: 'invalid_on_delay' };
  }
  if (!['SS','FS','FF'].includes(payload.relation)) return { error: 'invalid_relation' };
  if (!Number.isInteger(payload.lag_days) || payload.lag_days < 0 || payload.lag_days > 3650) {
    return { error: 'invalid_lag' };
  }
  const pid = Number(pred_id);
  const sid = Number(succ_id);
  if (!Number.isInteger(pid) || !Number.isInteger(sid)) {
    return { error: 'invalid_id' };
  }
  if (!entityExists(pred_type, pid)) {
    return { error: 'pred_not_found' };
  }
  if (!entityExists(succ_type, sid)) {
    return { error: 'succ_not_found' };
  }
  if (!home.writable(req,pred_type,pid) || home.projectOf(pred_type,pid)!==home.projectOf(succ_type,sid))
    return { error: '같은 프로젝트 안에서만 일정을 연결할 수 있습니다.' };
  if (pred_type === succ_type && pid === sid) {
    return { error: 'self_loop' };
  }
  if (pred_type === 'schedule' && succ_type === 'category') {
    const s = db
      .prepare(`SELECT category_id FROM schedules WHERE id = ?`)
      .get(pid);
    if (s && s.category_id === sid) {
      return { error: 'container_cycle' };
    }
  }
  if (pred_type === 'category' && succ_type === 'schedule') {
    const s = db
      .prepare(`SELECT category_id FROM schedules WHERE id = ?`)
      .get(sid);
    if (s && s.category_id === pid) {
      return { error: 'container_cycle' };
    }
  }
  if (link_type === 'strong' && wouldCreateCycle(pred_type, pid, succ_type, sid, edgeIdForCycleExclude)) {
    return { error: 'cycle_detected' };
  }
  return { ok: true, pid, sid };
}

// Decorate a dependency row with human-readable labels.
function decorate(row) {
  return {
    ...row,
    pred_label: entityLabel(row.pred_type, row.pred_id),
    succ_label: entityLabel(row.succ_type, row.succ_id),
  };
}

router.get('/', (req, res) => {
  const rows = listStmt.all().map(decorate);
  res.json(req.home ? rows.filter(req.home.dependency) : rows);
});

router.get('/:id', (req, res) => {
  const row = getStmt.get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'not_found' });
  res.json(decorate(row));
});

router.post('/', (req, res) => {
  const body = req.body || {};
  const payload = {
    pred_type: body.pred_type,
    pred_id: body.pred_id,
    succ_type: body.succ_type,
    succ_id: body.succ_id,
    link_type: body.link_type,
    on_delay: body.on_delay ?? 'auto_shift',
    relation: body.relation ?? 'SS', lag_days: body.lag_days ?? 0,
  };
  const v = validateDependencyPayload(req,payload);
  if (v.error) return res.status(400).json({ error: v.error });

  try {
    // Wrap insert + cascade in one transaction so a mid-flight failure
    // never leaves the edge persisted with stale actual_* downstream.
    // Nested transactions inside recompute use SAVEPOINTs automatically.
    const newId = db.scheduleTransaction('dependency', () => {
      const info = insertStmt.run(
        payload.pred_type,
        v.pid,
        payload.succ_type,
        v.sid,
        payload.link_type,
        payload.on_delay, payload.relation, payload.lag_days
      );
      if (payload.link_type === 'strong') recomputeForEndpoints([
        { type: payload.pred_type, id: v.pid },
        { type: payload.succ_type, id: v.sid },
      ]);
      return info.lastInsertRowid;
    })();
    res.status(201).json(decorate(getStmt.get(newId)));
  } catch (e) {
    if (e.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: 'duplicate' });
    }
    throw e;
  }
});

// "현재"를 앵커로 한 폼이 보내는 1~2개 엣지를 한 트랜잭션으로 처리.
//   POST /api/dependencies/triple
//   {
//     current: { type, id },
//     pred:    { type, id } | null,    // 있으면 pred → current 생성
//     succ:    { type, id } | null,    // 있으면 current → succ 생성
//     link_type, on_delay              // 두 엣지에 공통 적용 (v1)
//   }
// 둘 중 하나라도 검증 실패 / DB 제약 위반이면 둘 다 롤백.
router.post('/triple', (req, res) => {
  const body = req.body || {};
  const cur = body.current || {};
  const pred = body.pred || null;
  const succ = body.succ || null;
  const link_type = body.link_type;
  const on_delay = body.on_delay ?? 'auto_shift';

  if (!ENTITY_TYPES.has(cur.type) || !Number.isInteger(Number(cur.id))) {
    return res.status(400).json({ error: 'invalid_current' });
  }
  if (!entityExists(cur.type, Number(cur.id))) {
    return res.status(400).json({ error: 'current_not_found' });
  }
  const hasPred =
    pred && ENTITY_TYPES.has(pred.type) && Number.isInteger(Number(pred.id));
  const hasSucc =
    succ && ENTITY_TYPES.has(succ.type) && Number.isInteger(Number(succ.id));
  if (!hasPred && !hasSucc) {
    return res.status(400).json({ error: 'no_edge' });
  }
  if (!LINK_TYPES.has(link_type)) {
    return res.status(400).json({ error: 'invalid_link_type' });
  }
  if (!ON_DELAY.has(on_delay)) {
    return res.status(400).json({ error: 'invalid_on_delay' });
  }

  const payloads = [];
  if (hasPred) {
    payloads.push({
      side: 'pred',
      pred_type: pred.type,
      pred_id: Number(pred.id),
      succ_type: cur.type,
      succ_id: Number(cur.id),
      link_type,
      on_delay,
      relation: body.relation ?? 'SS', lag_days: body.lag_days ?? 0,
    });
  }
  if (hasSucc) {
    payloads.push({
      side: 'succ',
      pred_type: cur.type,
      pred_id: Number(cur.id),
      succ_type: succ.type,
      succ_id: Number(succ.id),
      link_type,
      on_delay,
      relation: body.relation ?? 'SS', lag_days: body.lag_days ?? 0,
    });
  }

  try {
    const created = db.scheduleTransaction('dependency', () => {
      const out = [];
      for (const p of payloads) {
        // Validate against current DB state (which already includes any rows
        // inserted earlier in THIS transaction — so the second edge's cycle
        // check sees the first edge's effect).
        const v = validateDependencyPayload(req,p);
        if (v.error) {
          const err = new Error('validation');
          err.errorCode = v.error;
          err.side = p.side;
          throw err;
        }
        const info = insertStmt.run(
          p.pred_type,
          v.pid,
          p.succ_type,
          v.sid,
          p.link_type,
          p.on_delay, p.relation, p.lag_days
        );
        out.push(decorate(getStmt.get(info.lastInsertRowid)));
      }
      // Cascade inside the same transaction so a partial recompute leaves
      // nothing committed.
      const endpoints = [];
      for (const c of out) {
        endpoints.push({ type: c.pred_type, id: c.pred_id });
        endpoints.push({ type: c.succ_type, id: c.succ_id });
      }
      if (link_type === 'strong') recomputeForEndpoints(endpoints);
      return out;
    })();
    res.status(201).json({ created });
  } catch (e) {
    if (e.errorCode) {
      return res.status(400).json({ error: e.errorCode, side: e.side });
    }
    if (e.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: 'duplicate' });
    }
    throw e;
  }
});

router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = getStmt.get(id);
  if (!existing) return res.status(404).json({ error: 'not_found' });

  const body = req.body || {};
  const payload = {
    pred_type: body.pred_type ?? existing.pred_type,
    pred_id: body.pred_id ?? existing.pred_id,
    succ_type: body.succ_type ?? existing.succ_type,
    succ_id: body.succ_id ?? existing.succ_id,
    link_type: body.link_type ?? existing.link_type,
    on_delay: body.on_delay ?? existing.on_delay,
    relation: body.relation ?? existing.relation, lag_days: body.lag_days ?? existing.lag_days,
  };
  const v = validateDependencyPayload(req,payload, id);
  if (v.error) return res.status(400).json({ error: v.error });

  try {
    db.scheduleTransaction('dependency', () => {
      updateStmt.run(
        payload.pred_type,
        v.pid,
        payload.succ_type,
        v.sid,
        payload.link_type,
        payload.on_delay, payload.relation, payload.lag_days,
        id
      );
      // Recompute components on both sides of BOTH the old and new edges so
      // any state we cleared by re-pointing/re-typing the edge gets settled.
      if (existing.link_type === 'strong' || payload.link_type === 'strong') recomputeForEndpoints([
        { type: payload.pred_type, id: v.pid },
        { type: payload.succ_type, id: v.sid },
        { type: existing.pred_type, id: existing.pred_id },
        { type: existing.succ_type, id: existing.succ_id },
      ]);
    })();
    res.json(decorate(getStmt.get(id)));
  } catch (e) {
    if (e.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: 'duplicate' });
    }
    throw e;
  }
});

router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = getStmt.get(id);
  if (!existing) return res.status(404).json({ error: 'not_found' });
  // Atomically: delete the edge, then recompute both endpoints. After deletion
  // the two endpoints may now be in separate components — recompute each.
  const changes = db.scheduleTransaction('dependency', () => {
    const info = deleteStmt.run(id);
    if (info.changes === 0) return 0;
    if (existing.link_type === 'strong') recomputeForEndpoints([
      { type: existing.pred_type, id: existing.pred_id },
      { type: existing.succ_type, id: existing.succ_id },
    ]);
    return info.changes;
  })();
  if (changes === 0) return res.status(404).json({ error: 'not_found' });
  res.status(204).end();
});

module.exports = router;
