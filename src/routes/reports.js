const express = require('express');
const db = require('../db');
const home = require('../projects/home');

const router = express.Router();

const isIsoDate = require('../isoDate');

const insertReport = db.prepare(
  `INSERT INTO reports (report_date, body, exclude_from_team) VALUES (?, ?, ?)`
);
const updateReport = db.prepare(
  `UPDATE reports
      SET report_date = ?, body = ?, exclude_from_team = ?,
          updated_at = datetime('now')
    WHERE id = ?`
);
const deleteReport = db.prepare(`DELETE FROM reports WHERE id = ?`);
const getReport = db.prepare(`SELECT * FROM reports WHERE id = ?`);
const insertReportCategory = db.prepare(
  `INSERT OR IGNORE INTO report_categories (report_id, category_id) VALUES (?, ?)`
);
const deleteReportCategories = db.prepare(
  `DELETE FROM report_categories WHERE report_id = ?`
);
const getReportCategories = db.prepare(
  `SELECT c.id, c.name, c.color
     FROM report_categories rc
     JOIN categories c ON c.id = rc.category_id
    WHERE rc.report_id = ?
    ORDER BY c.id ASC`
);
const getReportAttachments = db.prepare(
  `SELECT * FROM attachments WHERE report_id = ? ORDER BY id ASC`
);
const getReportComments = db.prepare(
  `SELECT id, report_id, author, body, created_at, acknowledged
     FROM report_comments WHERE report_id = ? ORDER BY id ASC`
);
const ackCommentStmt = db.prepare(
  `UPDATE report_comments SET acknowledged = 1 WHERE id = ? AND report_id = ?`
);
const categoryExists = db.prepare(`SELECT 1 FROM categories WHERE id = ?`);

const insertReportSchedule = db.prepare(
  `INSERT OR IGNORE INTO report_schedules (report_id, schedule_id) VALUES (?, ?)`
);
const deleteReportSchedules = db.prepare(
  `DELETE FROM report_schedules WHERE report_id = ?`
);
const getReportSchedules = db.prepare(
  `SELECT s.id, s.title, s.category_id, s.planned_start, s.planned_end,
          s.actual_start, s.actual_end, s.status, s.description
     FROM report_schedules rs
     JOIN schedules s ON s.id = rs.schedule_id
    WHERE rs.report_id = ?
    ORDER BY s.id ASC`
);
const scheduleExists = db.prepare(`SELECT 1 FROM schedules WHERE id = ?`);

function ownerView(req) {
  return req.isOwner ? require('../projects/personalReports').ownerView() : undefined;
}
function decorate(report, personal) {
  if (!report) return report;
  return {
    ...report,
    ...personal?.(report),
    categories: getReportCategories.all(report.id),
    schedules: getReportSchedules.all(report.id),
    attachments: getReportAttachments.all(report.id),
    comments: getReportComments.all(report.id),
  };
}

function validateBody(body) {
  if (typeof body !== 'string') return 'body_invalid';
  if (body.length > 100000) return 'body_too_long';
  return null;
}

// Coerce + validate an array of foreign-key IDs. Returns { error, detail }
// on failure or { ok: number[] } on success — every element guaranteed to be
// an integer that exists in the referenced table. JSON deserialization
// usually yields numbers already, but a client posting "3" instead of 3
// would otherwise slip past Number.isInteger silently. Caller passes the
// error tags to keep messages stable across endpoints.
function normalizeIdArray(arr, existsStmt, arrayErr, itemErr) {
  if (!Array.isArray(arr)) return { error: arrayErr };
  const out = [];
  for (const raw of arr) {
    const n = Number(raw);
    if (!Number.isInteger(n) || !existsStmt.get(n)) {
      return { error: itemErr, detail: raw };
    }
    out.push(n);
  }
  return { ok: out };
}

function frozenTarget(categories, schedules) {
  return categories?.some(id => !home.writable({}, 'category', id)) ||
    schedules?.some(id => !home.writable({}, 'schedule', id));
}

router.param('id', (req, res, next, value) => {
  const id = Number(value);
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (req.home && !req.home.report({ id })) return res.sendStatus(404);
  } else if (!home.allowReportWrite(req, res, id)) return;
  next();
});

// GET /api/reports?category_id=N&schedule_id=N&date=YYYY-MM-DD
router.get('/', (req, res) => {
  const { category_id, schedule_id, date } = req.query;
  const where = req.isOwner ? [] : ['r.exclude_from_team = 0'];
  const params = [];

  let sql = `SELECT DISTINCT r.* FROM reports r`;
  if (category_id !== undefined) {
    const cid = Number(category_id);
    if (!Number.isInteger(cid)) {
      return res.status(400).json({ error: 'invalid_category_id' });
    }
    sql += ` JOIN report_categories rc ON rc.report_id = r.id`;
    where.push(`rc.category_id = ?`);
    params.push(cid);
  }
  if (schedule_id !== undefined) {
    const sid = Number(schedule_id);
    if (!Number.isInteger(sid)) {
      return res.status(400).json({ error: 'invalid_schedule_id' });
    }
    sql += ` JOIN report_schedules rs ON rs.report_id = r.id`;
    where.push(`rs.schedule_id = ?`);
    params.push(sid);
  }
  if (date !== undefined) {
    if (!isIsoDate(date)) {
      return res.status(400).json({ error: 'invalid_date' });
    }
    where.push(`r.report_date = ?`);
    params.push(date);
  }
  if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
  sql += ` ORDER BY r.report_date DESC, r.id DESC`;

  const rows = db.prepare(sql).all(...params);
  const personal = ownerView(req);
  const result=(req.home ? rows.filter(req.home.report) : rows).map(row => decorate(row, personal));
  const locked = home.frozenReportIds();
  for (const r of result) if (locked.has(r.id)) r.frozen = true;
  if(req.home) for(const r of result) {
    r.schedules=r.schedules.filter(req.home.schedule);
    r.outsideCategories=r.categories.filter(c=>!req.home.category(c)).map(c=>c.id);
    r.categories=r.categories.filter(req.home.category);
  }
  res.json(result);
});

router.get('/:id', (req, res) => {
  const r = getReport.get(Number(req.params.id));
  if (!r || (!req.isOwner && r.exclude_from_team)) return res.status(404).json({ error: 'not_found' });
  if (home.reportFrozen(r.id)) r.frozen = true;
  res.json(decorate(r, ownerView(req)));
});

// A remote editor must not recover hidden content through a mutation response.
router.use('/:id', (req, res, next) => {
  if (!req.isOwner && getReport.get(Number(req.params.id))?.exclude_from_team) {
    return res.status(404).json({ error: 'not_found' });
  }
  next();
});

router.post('/', (req, res) => {
  const {
    report_date,
    body = '',
    category_ids = [],
    schedule_ids = [],
    exclude_from_team = 0,
  } = req.body || {};
  if (!isIsoDate(report_date)) {
    return res.status(400).json({ error: 'invalid_date' });
  }
  const bodyErr = validateBody(body);
  if (bodyErr) return res.status(400).json({ error: bodyErr });

  const cv = normalizeIdArray(category_ids, categoryExists, 'category_ids_invalid', 'invalid_category_id');
  if (cv.error) return res.status(400).json({ error: cv.error, detail: cv.detail });
  const sv = normalizeIdArray(schedule_ids, scheduleExists, 'schedule_ids_invalid', 'invalid_schedule_id');
  if (sv.error) return res.status(400).json({ error: sv.error, detail: sv.detail });

  if (req.home && (cv.ok.some(id=>!req.home.category({id})) || sv.ok.some(id=>!req.home.schedule({id}))))
    return res.status(409).json({error:'현재 프로젝트의 카테고리와 일정을 선택하세요.'});
  if (frozenTarget(cv.ok, sv.ok))
    return res.status(423).json({ error: '동결한 프로젝트는 읽기 전용입니다.' });
  const excludeFlag = exclude_from_team ? 1 : 0;

  const id = db.transaction(() => {
    // A peer may have saved and synced this day's first report while the
    // local editor was already open. Keep both entries and the same links.
    if (req.body.daily === true && sv.ok.length === 1 && require('../projects/personal').profile()) {
      const current = db.prepare(`SELECT r.* FROM reports r JOIN report_schedules rs ON r.id=rs.report_id
        WHERE r.report_date=? AND rs.schedule_id=?
        AND (SELECT count(*) FROM report_schedules WHERE report_id=r.id)=1
        ORDER BY r.id DESC LIMIT 1`).get(report_date, sv.ok[0]);
      if (current && (!req.home || req.home.report(current)) && !home.reportFrozen(current.id)) {
        updateReport.run(report_date,body,Math.max(excludeFlag,current.exclude_from_team),current.id);
        require('../projects/personalReports').record(current.id,body,current,'');
        for (const cid of cv.ok) insertReportCategory.run(current.id, cid);
        return current.id;
      }
    }
    const info = insertReport.run(report_date, body, excludeFlag);
    const newId = info.lastInsertRowid;
    require('../projects/personalReports').record(newId,body);
    req.home?.attach('reports',newId);
    for (const cid of cv.ok) insertReportCategory.run(newId, cid);
    for (const sid of sv.ok) insertReportSchedule.run(newId, sid);
    return newId;
  })();

  res.status(201).json(decorate(getReport.get(id), ownerView(req)));
});

router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = getReport.get(id);
  if (!existing) return res.status(404).json({ error: 'not_found' });

  const body = req.body || {};
  const newDate = body.report_date ?? existing.report_date;
  const notes = require('../projects/personalReports');
  let edited;
  if (body.personalEdit !== undefined) {
    if (!req.isOwner) return res.sendStatus(403);
    edited = notes.edit(existing, body.personalEdit);
    if (!edited) return res.status(409).json({
      error: '수정 중인 기록이 바뀌었습니다. 작성한 내용을 복사한 뒤 리포트를 다시 열어 주세요.'
    });
  }
  const newBody = edited?.body ?? body.body ?? existing.body;
  const newExclude = body.exclude_from_team === undefined
    ? (existing.exclude_from_team ? 1 : 0)
    : (body.exclude_from_team ? 1 : 0);
  const excludeBecameOn =
    newExclude === 1 && (existing.exclude_from_team ? 1 : 0) === 0;

  if (!isIsoDate(newDate)) {
    return res.status(400).json({ error: 'invalid_date' });
  }
  const bodyErr = validateBody(newBody);
  if (bodyErr) return res.status(400).json({ error: bodyErr });

  // 날짜는 연결된 스케줄(들) 의 계획 기간 합집합 안에 있어야 함. 미연결
  // 리포트(legacy) 는 제약 없음. 다중 스케줄이면 min(planned_start) ~
  // max(planned_end). 프론트엔드 input min/max 와 동일한 규칙.
  //
  // 단, 날짜를 바꾸지 않은 경우 (newDate === existing.report_date) 는 검증
  // skip — 스케줄 바가 다른 날짜로 이동해 "고아" 가 된 리포트도 본문·
  // 카테고리만 고치고 저장할 수 있어야 하기 때문. 사용자가 적극적으로 날짜를
  // 옮길 때만 새 범위를 강제.
  if (newDate !== existing.report_date) {
    const linkedSchedules = getReportSchedules.all(id);
    if (linkedSchedules.length > 0) {
      let minStart = null;
      let maxEnd = null;
      for (const s of linkedSchedules) {
        if (s.planned_start && (!minStart || s.planned_start < minStart)) minStart = s.planned_start;
        if (s.planned_end && (!maxEnd || s.planned_end > maxEnd)) maxEnd = s.planned_end;
      }
      if ((minStart && newDate < minStart) || (maxEnd && newDate > maxEnd)) {
        return res.status(400).json({
          error: 'date_out_of_range',
          detail: { min: minStart, max: maxEnd, given: newDate },
        });
      }
    }
  }

  let categoryIds = null;
  if (body.category_ids !== undefined) {
    const cv = normalizeIdArray(body.category_ids, categoryExists, 'category_ids_invalid', 'invalid_category_id');
    if (cv.error) return res.status(400).json({ error: cv.error, detail: cv.detail });
    categoryIds = cv.ok;
  }

  let scheduleIds = null;
  if (body.schedule_ids !== undefined) {
    const sv = normalizeIdArray(body.schedule_ids, scheduleExists, 'schedule_ids_invalid', 'invalid_schedule_id');
    if (sv.error) return res.status(400).json({ error: sv.error, detail: sv.detail });
    scheduleIds = sv.ok;
  }

  // A scoped client only sees local schedules. Never let a partial list from
  // an older client silently detach the other projects' records.
  const oldSchedules = getReportSchedules.all(id).map(s => s.id);
  const oldCategories = getReportCategories.all(id).map(c => c.id);
  if (frozenTarget(categoryIds?.filter(cid => !oldCategories.includes(cid)),
      scheduleIds?.filter(sid => !oldSchedules.includes(sid))))
    return res.status(423).json({ error: '동결한 프로젝트는 읽기 전용입니다.' });
  if (req.home) {
    if (categoryIds?.some(cid => !req.home.category({ id: cid }) && !oldCategories.includes(cid)) ||
        scheduleIds?.some(sid => !req.home.schedule({ id: sid }) && !oldSchedules.includes(sid)))
      return res.status(409).json({ error: '현재 프로젝트의 카테고리와 일정을 선택하세요.' });
    if (categoryIds) {
      for (const cid of oldCategories)
        if (!req.home.category({ id: cid }) && !categoryIds.includes(cid)) categoryIds.push(cid);
    }
    if (scheduleIds) {
      for (const sid of oldSchedules)
        if (!req.home.schedule({ id: sid }) && !scheduleIds.includes(sid)) scheduleIds.push(sid);
    }
  }
  const type = oldSchedules.length ? 'schedule' : 'category';
  const links = oldSchedules.length ? oldSchedules : oldCategories;
  const next = oldSchedules.length ? scheduleIds : categoryIds;
  const retargeted = (next && links.some(item => !next.includes(item))) ||
    (!oldSchedules.length && scheduleIds?.length);
  if (retargeted && !newExclude && new Set(links.map(item => home.projectOf(type, item))).size > 1)
    return res.status(409).json({ error: '여러 프로젝트에 걸친 리포트입니다. 팀원 공유 제외 후 연결을 변경하세요.' });
  db.transaction(() => {
    updateReport.run(newDate, newBody, newExclude, id);
    if (edited) notes.store(id, newBody, edited.parts);
    else notes.record(id,newBody,existing,body.base_body);
    if (categoryIds !== null) {
      deleteReportCategories.run(id);
      for (const cid of categoryIds) insertReportCategory.run(id, cid);
    }
    if (scheduleIds !== null) {
      deleteReportSchedules.run(id);
      for (const sid of scheduleIds) insertReportSchedule.run(id, sid);
    }
    if (newExclude === 1) {
      // 공유 제외된 리포트는 본인의 스프린트 그룹 멤버에서도 즉시 제거.
      // 업데이트된 peer 는 다음 정상 동기화에서 자체 그룹의 복사본을 제거한다.
      removeReportFromOwnGroups(id);
    } else {
      // 본인 리포트가 수정되면, 본인이 만든 스프린트 그룹 중 이 리포트를
      // 멤버로 가진 그룹들의 snapshot 을 새 본문으로 갱신한다. group 의
      // updated_at 도 함께 bump 해서 다음 sync 때 peer 들에게 전파.
      refreshOwnGroupSnapshotsForReport(id, newDate, newBody);
    }
  })();

  // 토글이 바뀌면 reports.updated_at 이 갱신되어 exporter.computeVersion()
  // 의 fingerprint 가 바뀌므로, peer 들의 다음 polling 에서 자동으로 반영됨.
  // 즉시 전파를 위한 별도 트리거는 불필요.
  void excludeBecameOn;

  res.json(decorate(getReport.get(id), ownerView(req)));
});

const refreshSnapshotByReportStmt = db.prepare(
  `UPDATE sprint_group_members
      SET snapshot_date = ?, snapshot_body = ?, snapshot_updated_at = datetime('now')
    WHERE group_creator = '' AND report_owner = '' AND report_id = ?`
);
const bumpOwnGroupsForReportStmt = db.prepare(
  `UPDATE sprint_groups SET updated_at = datetime('now')
    WHERE creator = '' AND id IN (
      SELECT DISTINCT group_id FROM sprint_group_members
       WHERE group_creator = '' AND report_owner = '' AND report_id = ?
    )`
);
function refreshOwnGroupSnapshotsForReport(reportId, newDate, newBody) {
  const info = refreshSnapshotByReportStmt.run(newDate || '', newBody || '', reportId);
  if (info.changes > 0) bumpOwnGroupsForReportStmt.run(reportId);
}

// 「팀원 공유 제외」 토글이 1 로 켜졌을 때, 본인이 만든 스프린트 그룹 (creator
// = '') 의 멤버에서 이 리포트를 즉시 제거. 영향받은 그룹의 updated_at 도 함께
// bump 해서 peer 들이 다음 polling 에서 그룹 멤버 변경을 인지하게 한다.
const deleteFromOwnGroupsStmt = db.prepare(
  `DELETE FROM sprint_group_members
    WHERE group_creator = '' AND report_owner = '' AND report_id = ?`
);
const bumpOwnGroupsAffectedStmt = db.prepare(
  `UPDATE sprint_groups SET updated_at = datetime('now')
    WHERE creator = '' AND id IN (
      SELECT DISTINCT group_id FROM sprint_group_members
       WHERE group_creator = '' AND report_owner = '' AND report_id = ?
    )`
);
function removeReportFromOwnGroups(reportId) {
  // bump 먼저 (DELETE 후엔 멤버 행이 사라져 SELECT 가 0 건이 됨).
  bumpOwnGroupsAffectedStmt.run(reportId);
  deleteFromOwnGroupsStmt.run(reportId);
}

router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const info = db.transaction(() => {
    require('../work/trash').capture('reports',id);
    removeReportFromOwnGroups(id);
    return deleteReport.run(id);
  })();
  if (!info.changes) return res.status(404).json({error:'not_found'});
  res.status(204).end();
});

// Acknowledge a comment received on this report. Local-only action — marks
// the comment as read so the "받은 코멘트 N" indicator can drop the count.
router.post('/:id/comments/:commentId/ack', (req, res) => {
  const reportId = Number(req.params.id);
  const commentId = Number(req.params.commentId);
  if (!Number.isInteger(reportId) || !Number.isInteger(commentId)) {
    return res.status(400).json({ error: 'invalid_id' });
  }
  const info = ackCommentStmt.run(commentId, reportId);
  if (info.changes === 0) {
    return res.status(404).json({ error: 'comment_not_found' });
  }
  res.json({ ok: true, id: commentId });
});

module.exports = router;
