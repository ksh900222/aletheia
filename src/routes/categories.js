const express = require('express');
const { createHash } = require('node:crypto');
const db = require('../db');
const scheduler = require('../engine/scheduler');

const router = express.Router();

const home = require('../projects/home');
const listStmt = db.prepare(`SELECT c.*,p.id projectId,p.name projectName FROM categories c
  LEFT JOIN local_categories l ON l.item=c.id LEFT JOIN projects p ON p.id=l.project ORDER BY c.id`);
const getStmt = db.prepare(`SELECT * FROM categories WHERE id = ?`);
const insertStmt = db.prepare(
  `INSERT INTO categories (name, description, color, hide_from_all_gantt, updated_at)
   VALUES (?, ?, ?, ?, datetime('now'))`
);
const updateStmt = db.prepare(
  `UPDATE categories
      SET name = ?, description = ?, color = ?, hide_from_all_gantt = ?,
          updated_at = datetime('now')
    WHERE id = ?`
);
const deleteStmt = db.prepare(`DELETE FROM categories WHERE id = ?`);
const deleteDepsByCategory = db.prepare(
  `DELETE FROM dependencies
     WHERE (pred_type = 'category' AND pred_id = ?)
        OR (succ_type = 'category' AND succ_id = ?)
        OR (pred_type = 'schedule' AND pred_id IN (SELECT id FROM schedules WHERE category_id = ?))
        OR (succ_type = 'schedule' AND succ_id IN (SELECT id FROM schedules WHERE category_id = ?))`
);

const affectedSchedules = db.prepare(
  'SELECT id, title, updated_at FROM schedules WHERE category_id=? ORDER BY id'
);
function categoryImpact(id) {
  const category = getStmt.get(id);
  if (!category) return null;
  const schedules = affectedSchedules.all(id);
  const project = db
    .prepare(
      'SELECT p.id,p.name FROM projects p JOIN local_categories c ON c.project=p.id WHERE c.item=?'
    )
    .get(id);
  const token = createHash('sha256')
    .update(JSON.stringify([category, schedules, project]))
    .digest('hex');
  return { category, project, total: schedules.length, token };
}

router.param('id', (req, res, next, value) => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || (req.home && !req.home.category({ id })))
    return res.status(404).json({ error: '선택한 범위에 카테고리가 없습니다.' });
  if (req.method !== 'GET' && !home.writable(req, 'category', id))
    return res.status(423).json({ error: '동결한 프로젝트는 읽기 전용입니다.' });
  next();
});

router.get('/:id/impact', (req, res) => {
  if (!req.isOwner) return res.sendStatus(403);
  const impact = categoryImpact(Number(req.params.id));
  if (!impact) return res.status(404).json({ error: '카테고리가 삭제되었습니다.' });
  res.json(impact);
});

router.get('/', (req, res) => {
  const rows = listStmt.all();
  if (!req.isOwner) return res.json(rows.map(({ projectId, projectName, ...c }) => c));
  const frozen = new Set(db.prepare('SELECT project FROM project_freezes').pluck().all());
  for (const row of rows) if (frozen.has(row.projectId)) row.frozen = true;
  res.json(req.home ? rows.filter(req.home.category) : rows);
});

router.get('/:id', (req, res) => {
  const row = getStmt.get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'not_found' });
  res.json(row);
});

router.post('/', (req, res) => {
  const { name, description = null, color = null, hide_from_all_gantt = 0 } = req.body || {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'name_required' });
  }
  const row = db
    .transaction(() => {
      if (home.nameTaken(name.trim(), req.home?.project)) return null;
      const info = insertStmt.run(name.trim(), description, color, hide_from_all_gantt ? 1 : 0);
      req.home?.attach('categories', info.lastInsertRowid);
      return getStmt.get(info.lastInsertRowid);
    })
    .immediate();
  if (!row) return res.status(409).json({ error: 'name_exists' });
  res.status(201).json(row);
});

router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = getStmt.get(id);
  if (!existing) return res.status(404).json({ error: 'not_found' });
  if (req.body?.token !== undefined && req.body.token !== categoryImpact(id).token)
    return res
      .status(409)
      .json({ error: '카테고리나 소속 일정이 변경되었습니다. 다시 열어 확인하세요.' });
  const {
    name = existing.name,
    description = existing.description,
    color = existing.color,
    hide_from_all_gantt = existing.hide_from_all_gantt,
  } = req.body || {};
  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'name_required' });
  }
  const row = db
    .transaction(() => {
      if (home.nameTaken(name.trim(), home.projectOf('category', id), id)) return null;
      updateStmt.run(name.trim(), description, color, hide_from_all_gantt ? 1 : 0, id);
      return getStmt.get(id);
    })
    .immediate();
  if (!row) return res.status(409).json({ error: 'name_exists' });
  res.json(row);
});

router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  // Atomic: collect external neighbors, drop the polymorphic deps that touch
  // this category, delete the row, then recompute every external neighbor —
  // all inside one transaction so a partial result can't escape.
  const found = db.scheduleTransaction('category', () => {
    const impact = categoryImpact(id);
    if (!impact) return false;
    if (req.body?.token !== impact.token) return 'changed';
    // Schedules in OTHER categories tied via strong edges to this category,
    // either via category endpoint or via direct schedule endpoint to one of
    // its members. Without this re-cascade those external neighbors keep any
    // actual_* this category had pulled them to as orphaned drift.
    const externalNeighbors = db
      .prepare(
        `SELECT DISTINCT s.id AS id
           FROM schedules s
          WHERE s.category_id != ?
            AND s.id IN (
              SELECT pred_id FROM dependencies
                WHERE pred_type='schedule' AND link_type='strong'
                  AND ((succ_type='category' AND succ_id=?)
                    OR (succ_type='schedule' AND succ_id IN (SELECT id FROM schedules WHERE category_id=?)))
              UNION
              SELECT succ_id FROM dependencies
                WHERE succ_type='schedule' AND link_type='strong'
                  AND ((pred_type='category' AND pred_id=?)
                    OR (pred_type='schedule' AND pred_id IN (SELECT id FROM schedules WHERE category_id=?)))
            )`
      )
      .all(id, id, id, id, id)
      .map((r) => r.id);

    require('../work/trash').capture('categories', id);
    deleteDepsByCategory.run(id, id, id, id);
    const info = deleteStmt.run(id);
    if (info.changes === 0) return false;
    scheduler.recomputeFromScheduleChanges(externalNeighbors, { forwardOnly: true });
    return true;
  })();
  if (found === 'changed')
    return res
      .status(409)
      .json({ error: '삭제 대상이 변경되었습니다. 카테고리와 일정을 다시 확인하세요.' });
  if (!found) return res.status(404).json({ error: 'not_found' });
  res.status(204).end();
});

module.exports = router;
