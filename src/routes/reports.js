const express = require('express');
const { createHash } = require('node:crypto');
const db = require('../db');
const home = require('../projects/home');
const transfers = require('../projects/personalTransfers');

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
  `SELECT a.*, f.name AS pendingFile FROM attachments a
     LEFT JOIN personal_pending_files f ON a.kind='upload' AND f.name=a.path
     WHERE a.report_id = ? ORDER BY a.id ASC`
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
function decorate(report, personal, scope, mixed = home.mixedReports()) {
  if (!report) return report;
  const result = {
    ...report,
    mixedProjects: mixed.has(report.id),
    ...personal?.(report),
    categories: getReportCategories.all(report.id),
    schedules: getReportSchedules.all(report.id),
    attachments: getReportAttachments.all(report.id).map(({ pendingFile, ...a }) => {
      if (pendingFile) a.sync = transfers.progress(pendingFile);
      return a;
    }),
    comments: getReportComments.all(report.id),
  };
  if (result.mixedProjects && !scope) result.projectChoices = mixed.get(report.id);
  // Include hidden links before narrowing the project view. Acknowledging
  // a comment in the open form does not change what the user will delete.
  result.deleteVersion = createHash('sha256').update(JSON.stringify([
    report.id, report.report_date, report.body, report.exclude_from_team, report.created_at,
    result.categories.map(c => c.id), result.schedules.map(s => s.id),
    result.comments.map(c => [c.id,c.author,c.body,c.created_at]),
    result.projectChoices?.map(p => p.id),
  ])).digest('hex');
  if (scope) {
    result.comments = result.comments.filter(scope.comment);
    result.categories = result.categories.filter(scope.category);
    result.schedules = result.schedules.filter(scope.schedule);
  }
  return result;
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
  return { ok: [...new Set(out)] };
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

router.get('/file-sync', (req, res) => {
  if (!req.isOwner) return res.sendStatus(403);
  res.set('Cache-Control', 'private, no-store').json(transfers.reports(req.home));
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
    if (req.home && !req.home.category({ id: cid })) return res.json([]);
    sql += ` JOIN report_categories rc ON rc.report_id = r.id`;
    where.push(`rc.category_id = ?`);
    params.push(cid);
  }
  if (schedule_id !== undefined) {
    const sid = Number(schedule_id);
    if (!Number.isInteger(sid)) {
      return res.status(400).json({ error: 'invalid_schedule_id' });
    }
    if (req.home && !req.home.schedule({ id: sid })) return res.json([]);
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
  const mixed = home.mixedReports();
  const result = (req.home ? rows.filter(req.home.report) : rows).map(row => decorate(row, personal, req.home, mixed));
  const locked = home.frozenReportIds();
  for (const r of result) if (locked.has(r.id)) r.frozen = true;
  res.json(result);
});

router.get('/:id', (req, res) => {
  const r = getReport.get(Number(req.params.id));
  if (!r || (!req.isOwner && r.exclude_from_team)) return res.status(404).json({ error: 'not_found' });
  if (home.reportFrozen(r.id)) r.frozen = true;
  res.json(decorate(r, ownerView(req), req.home));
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
    if (req.body.daily === true && sv.ok.length === 1 && require('../projects/personal').saved()) {
      const current = db.prepare(`SELECT r.* FROM reports r JOIN report_schedules rs ON r.id=rs.report_id
        WHERE r.report_date=? AND rs.schedule_id=?
        AND (SELECT count(*) FROM report_schedules WHERE report_id=r.id)=1
        ORDER BY r.id DESC LIMIT 1`).get(report_date, sv.ok[0]);
      if (current && (!req.home || req.home.report(current)) && !home.reportFrozen(current.id)) {
        updateReport.run(report_date,body,Math.max(excludeFlag,current.exclude_from_team),current.id);
        require('../projects/personalReports').record(current.id,body,current,'');
        if (excludeFlag || current.exclude_from_team) removeReportFromOwnGroups(current.id);
        else refreshOwnGroupSnapshotsForReport(current.id, report_date, getReport.get(current.id).body);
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

  res.status(201).json(decorate(getReport.get(id), ownerView(req), req.home));
});

// Resolve a legacy report only from All, with a fresh view of every link.
router.post('/:id/resolve-project', (req, res) => {
  if (!req.isOwner || req.home) return res.sendStatus(403);
  const id = Number(req.params.id);
  const project = req.body?.project;
  const resolve = db.transaction(() => {
    const current = decorate(getReport.get(id));
    if (!current?.projectChoices?.some(p => p.id === project) ||
        current.deleteVersion !== req.body.version) return false;
    const target = home.scope(project);
    const tasks = current.schedules.filter(target.schedule);
    const tags = current.categories.filter(target.category);
    if (frozenTarget(current.categories.map(c => c.id), current.schedules.map(s => s.id)) ||
        require('../projects/model').frozen(project)) return false;
    deleteReportSchedules.run(id);
    deleteReportCategories.run(id);
    for (const task of tasks) insertReportSchedule.run(id, task.id);
    for (const tag of tags) insertReportCategory.run(id, tag.id);
    db.prepare('DELETE FROM local_reports WHERE item=? AND project<>?').run(id, project);
    // Never publish an ambiguous record merely because it now has one owner.
    db.prepare("UPDATE reports SET exclude_from_team=1, updated_at=datetime('now') WHERE id=?").run(id);
    removeReportFromOwnGroups(id);
    return true;
  });
  if (!resolve()) return res.status(409).json({ error: '연결 또는 동결 상태가 바뀌었습니다. 다시 열어 확인하세요.' });
  res.json(decorate(getReport.get(id), ownerView(req)));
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
  // A stale form may still append an independent personal entry. It must
  // never overwrite a later correction or undo a concurrent date/tag change.
  const changed = () => res.status(409).json({
    error: '다른 화면에서 리포트가 바뀌었습니다. 작성한 내용을 복사한 뒤 다시 열어 주세요.'
  });
  if (newDate !== existing.report_date && body.base_report_date !== undefined &&
      body.base_report_date !== existing.report_date) return changed();
  if (categoryIds && body.base_category_ids !== undefined) {
    const visible = oldCategories.filter(cid => !req.home || req.home.category({ id: cid }));
    const base = body.base_category_ids;
    if (!Array.isArray(base) || base.length !== visible.length ||
        visible.some(cid => !base.includes(cid))) return changed();
  }
  if (body.body !== undefined && !edited && body.base_body !== undefined &&
      newBody !== existing.body && body.base_body !== existing.body) {
    const personal = ownerView(req)?.(existing);
    if (typeof body.base_body !== 'string' ||
        (body.base_body !== personal?.body &&
         !(require('../projects/personal').saved() && newBody.startsWith(body.base_body) &&
           newBody.length > body.base_body.length))) return changed();
  }

  // Use the resulting links, including hidden links from legacy mixed reports.
  // Body-only edits stay possible after the schedule itself has moved.
  const relinked = scheduleIds && (scheduleIds.length !== oldSchedules.length ||
    scheduleIds.some(sid => !oldSchedules.includes(sid)));
  const targets = scheduleIds ?? oldSchedules;
  if (relinked) {
    const owners = db.prepare('SELECT project FROM local_reports WHERE item=?').pluck().all(id);
    if (owners.length && targets.some(sid => !oldSchedules.includes(sid) &&
        !owners.includes(home.projectOf('schedule', sid))))
      return res.status(409).json({ error: '리포트와 같은 프로젝트의 일정을 선택하세요.' });
  }
  if ((newDate !== existing.report_date || relinked) && targets.length) {
    const { min, max } = db.prepare(`SELECT min(planned_start) AS min, max(planned_end) AS max
      FROM schedules WHERE id IN (${targets.map(() => '?').join(',')})`).get(...targets);
    if (newDate < min || newDate > max)
      return res.status(400).json({ error: 'date_out_of_range', detail: { min, max, given: newDate } });
  }
  // In All an implicit report could otherwise move its files between teams in
  // a single tag or schedule replacement, without ever being marked mixed.
  if (!req.home && !newExclude && (categoryIds || scheduleIds)) {
    const old = db.prepare('SELECT project FROM report_project_refs WHERE report_id=?').pluck().all(id);
    const added = [
      ...(categoryIds || []).filter(cid => !oldCategories.includes(cid)).map(cid => home.projectOf('category', cid)),
      ...(scheduleIds || []).filter(sid => !oldSchedules.includes(sid)).map(sid => home.projectOf('schedule', sid)),
    ];
    if (old.length && added.some(project => !old.includes(project)))
      return res.status(409).json({ error: '다른 프로젝트로 연결하려면 먼저 팀원 공유 제외를 선택하세요.' });
  }
  const retargeted = (scheduleIds && oldSchedules.some(item => !scheduleIds.includes(item))) ||
    (categoryIds && oldCategories.some(item => !categoryIds.includes(item))) ||
    (!oldSchedules.length && scheduleIds?.length);
  if (retargeted && !newExclude && home.mixedReports().has(id))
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
      refreshOwnGroupSnapshotsForReport(id, newDate, getReport.get(id).body);
    }
  })();

  // 토글이 바뀌면 reports.updated_at 이 갱신되어 exporter.computeVersion()
  // 의 fingerprint 가 바뀌므로, peer 들의 다음 polling 에서 자동으로 반영됨.
  // 즉시 전파를 위한 별도 트리거는 불필요.
  void excludeBecameOn;

  res.json(decorate(getReport.get(id), ownerView(req), req.home));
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
  if (req.home && home.mixedReports().has(id))
    return res.status(409).json({ error: '여러 프로젝트에 걸친 리포트는 전체에서 확인 후 삭제하세요.' });
  const info = db.transaction(() => {
    // Older callers can still omit the precondition. Updated clients send
    // the version they opened and the attachment IDs they have seen.
    if (req.body?.deleteVersion !== undefined || req.body?.attachment_ids !== undefined) {
      const current = decorate(getReport.get(id));
      if (!current) return { changes: 0 };
      const seen = req.body.attachment_ids;
      if (current.deleteVersion !== req.body.deleteVersion || !Array.isArray(seen) ||
          current.attachments.length !== seen.length ||
          current.attachments.some(a => !seen.includes(a.id))) return { stale: true };
    }
    require('../work/trash').capture('reports',id);
    removeReportFromOwnGroups(id);
    return deleteReport.run(id);
  })();
  if (info.stale) return res.status(409).json({
    error: '리포트나 연결 자료가 바뀌어 삭제하지 않았습니다. 다시 열어 확인하세요.'
  });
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
  if (req.home && !req.home.comment({ id: commentId })) return res.sendStatus(404);
  const info = ackCommentStmt.run(commentId, reportId);
  if (info.changes === 0) {
    return res.status(404).json({ error: 'comment_not_found' });
  }
  res.json({ ok: true, id: commentId });
});

module.exports = router;
