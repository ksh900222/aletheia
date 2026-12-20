const attachmentLimit = require('../../public/attachment-limit');
// Live collaboration is a projection of the publisher's own records. Never use
// the broader home scope, the company archive or a received member cache here.
const db = require('../db');
const model = require('./model');
const { check } = model;
const { hex, validId } = require('./transport');
const { checksum, locate } = require('./capture');
const fs = require('node:fs');
const chunk = 3 * 1024 * 1024;

// Include empty categories created in this project as well as schedule categories.
const publishedCategories = `SELECT s.category_id id FROM project_tasks t
  JOIN schedules s ON s.id=t.schedule WHERE t.project=@project
  UNION SELECT c.item FROM local_categories c WHERE c.project=@project
  AND NOT EXISTS(SELECT 1 FROM schedules s WHERE s.category_id=c.item)`;

// Legacy reports can be tagged with just a category. Do not infer ownership
// from a category used across several projects, or from mixed/outside tags.
const categoryOnly = `NOT EXISTS(SELECT 1 FROM report_schedules WHERE report_id=r.id)
  AND EXISTS(SELECT 1 FROM report_categories WHERE report_id=r.id)
  AND NOT EXISTS(
    SELECT 1 FROM report_categories c WHERE c.report_id=r.id AND
      (c.category_id NOT IN (SELECT id FROM published)
       OR c.category_id IN (SELECT id FROM elsewhere)))`;
function visible(paired) {
  const scope = paired
    ? `WITH published AS (${publishedCategories}),
    elsewhere AS (
      SELECT item id FROM local_categories WHERE project<>@project
      UNION SELECT s.category_id FROM project_tasks t JOIN schedules s ON s.id=t.schedule WHERE t.project<>@project
      UNION SELECT s.category_id FROM local_schedules t JOIN schedules s ON s.id=t.item WHERE t.project<>@project
    )`
    : '';
  return `${scope} SELECT r.id,r.report_date,r.body FROM reports r
    WHERE r.exclude_from_team=0
    AND r.id NOT IN (SELECT report_id FROM mixed_project_reports)
    AND (EXISTS(SELECT 1 FROM local_reports WHERE item=r.id AND project=@project)
      OR (NOT EXISTS(SELECT 1 FROM local_reports WHERE item=r.id)
        AND (EXISTS(SELECT 1 FROM report_schedules WHERE report_id=r.id)
          OR (${paired ? categoryOnly : '0'}))))
    AND NOT EXISTS(SELECT 1 FROM report_schedules rs WHERE rs.report_id=r.id
      AND NOT EXISTS(SELECT 1 FROM project_tasks WHERE project=@project AND schedule=rs.schedule_id))`;
}
function visibleReport(project, report, paired = false) {
  return !!db.prepare(visible(paired) + ' AND r.id=@report').get({ project, report });
}
function projectView(project, uid, device, paired = false) {
  const view = model.own(project);
  const details = db
    .prepare(
      `SELECT s.id,s.category_id,s.priority,s.description,t.performed_start,t.performed_end
    FROM project_tasks p JOIN schedules s ON s.id=p.schedule
    LEFT JOIN schedule_tracking t ON t.schedule_id=s.id WHERE p.project=?`
    )
    .all(project);
  const byId = new Map(details.map((d) => [d.id, d]));
  for (const row of view.rows) Object.assign(row, byId.get(row.id));
  // A browser account keeps its original, narrower category projection.
  const schedules = new Set(view.rows.map((s) => s.id));
  const categories = new Set(
    paired
      ? db.prepare(publishedCategories).pluck().all({ project })
      : view.rows.map((s) => s.category_id)
  );
  view.categories = db
    .prepare(
      paired
        ? 'SELECT id,name,color,description FROM categories'
        : 'SELECT id,name,color FROM categories'
    )
    .all()
    .filter((c) => categories.has(c.id));
  const allowed = (type, id) => (type === 'schedule' ? schedules : categories).has(id);
  view.dependencies = db
    .prepare(
      'SELECT id,pred_type,pred_id,succ_type,succ_id,link_type,relation,lag_days FROM dependencies'
    )
    .all()
    .filter((d) => allowed(d.pred_type, d.pred_id) && allowed(d.succ_type, d.succ_id));
  const reportCategories = db
    .prepare('SELECT category_id FROM report_categories WHERE report_id=?')
    .pluck();
  const links = db.prepare('SELECT schedule_id FROM report_schedules WHERE report_id=?').pluck();
  const files = db.prepare(
    `SELECT id,display_name FROM attachments WHERE report_id=? AND kind='upload'
      AND NOT EXISTS(SELECT 1 FROM personal_pending_files WHERE name=attachments.path)`
  );
  const comments = db.prepare(`SELECT c.id,c.author,c.body,c.created_at,c.acknowledged,a.device=? mine
    FROM report_comments c LEFT JOIN project_comment_auth a ON a.comment=c.id
    WHERE c.report_id=? AND (a.uid IS NULL OR a.uid=?) ORDER BY c.id`);
  view.reports = db.prepare(visible(paired)).all({ project });
  const ids = new Set();
  for (const r of view.reports) {
    ids.add(r.id);
    r.schedule_ids = links.all(r.id);
    r.category_ids = reportCategories.all(r.id).filter((id) => categories.has(id));
    r.attachments = files.all(r.id);
    r.comments = comments.all(device, r.id, uid);
  }
  // Group titles and old snapshot bodies can contain unrelated project data.
  // Only publish wholly shared groups, referring to current reports by ID.
  const members = db.prepare(
    "SELECT report_id,report_owner FROM sprint_group_members WHERE group_creator='' AND group_id=?"
  );
  view.groups = [];
  for (const g of db
    .prepare("SELECT id,name FROM sprint_groups WHERE creator='' ORDER BY id DESC")
    .all()) {
    const rows = members.all(g.id);
    if (rows.length && rows.every((r) => !r.report_owner && ids.has(r.report_id)))
      view.groups.push({ ...g, ids: rows.map((r) => r.report_id) });
  }
  return view;
}

function attachmentFile(report, attachment) {
  check(Number.isSafeInteger(attachment));
  const a = db
    .prepare("SELECT * FROM attachments WHERE id=? AND report_id=? AND kind='upload'")
    .get(attachment, report);
  check(a);
  const source = locate(a);
  check(source?.file && source.size <= attachmentLimit.bytes);
  return { source, name: a.display_name };
}
function filePart({ offset, attachment, report }) {
  const { source, name } = attachmentFile(report, attachment);
  check(offset <= source.size);
  const fd = fs.openSync(source.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd);
    check(stat.isFile() && stat.size === source.size);
    const bytes = Buffer.alloc(Math.min(chunk, stat.size - offset));
    check(fs.readSync(fd, bytes, 0, bytes.length, offset) === bytes.length);
    return {
      bytes: bytes.toString('base64'),
      size: stat.size,
      name,
      revision: String(stat.mtimeMs),
    };
  } finally {
    fs.closeSync(fd);
  }
}

// The encrypted request URL alone cannot prevent replay. Issue a one-use
// challenge for each comment mutation, scoped to the grant and report.
const challenges = new Map();
function comment(d, grant, body) {
  const { report, action, id, text } = body;
  const key = grant.id + '/' + report;
  if (action === 'challenge') {
    const nonce = hex(16);
    challenges.set(key, nonce);
    setTimeout(() => {
      if (challenges.get(key) === nonce) challenges.delete(key);
    }, 30000).unref();
    return { nonce };
  }
  check(validId(body.nonce) && challenges.get(key) === body.nonce);
  challenges.delete(key);
  if (action !== 'delete') check(typeof text === 'string' && text.trim() && text.length <= 4000);
  if (action === 'add') {
    const cid = db
      .prepare('INSERT INTO report_comments(report_id,author,body) VALUES(?,?,?)')
      .run(report, d.label, text.trim()).lastInsertRowid;
    db.prepare('INSERT INTO project_comment_auth VALUES(?,?,?)').run(cid, grant.uid, d.id);
  } else {
    check(
      Number.isSafeInteger(id) &&
        db
          .prepare(
            `SELECT 1 FROM project_comment_auth a
      JOIN report_comments c ON c.id=a.comment WHERE a.comment=? AND c.report_id=? AND a.uid=? AND a.device=?`
          )
          .get(id, report, grant.uid, d.id)
    );
    if (action === 'delete') db.prepare('DELETE FROM report_comments WHERE id=?').run(id);
    else {
      check(action === 'edit');
      db.prepare('UPDATE report_comments SET body=?,acknowledged=0 WHERE id=?').run(text.trim(), id);
    }
  }
  return { ok: true };
}
function handle(d, body) {
  check(validId(body.uid));
  const g = db
    .prepare(
      `SELECT g.project,g.id,p.uid,c.grant_id FROM device_shares g
    JOIN projects p ON p.id=g.project LEFT JOIN project_collaboration c ON c.grant_id=g.id
    WHERE g.device=? AND p.uid=?`
    )
    .get(d.id, body.uid);
  if (!g || !require('./team').permitted(g.id)) return { error: 'withdrawn' };
  if (body.part === 'ep') {
    const pendingOrDeclined = db.prepare(`SELECT 1 FROM project_invitations WHERE grant_id=?
      UNION ALL SELECT 1 FROM declined_requests WHERE grant_id=?`).get(g.id, g.id);
    if (model.frozen(g.project) || pendingOrDeclined) return { error: 'unavailable' };
    return require('../ep/source').sharedMonth(body.month, g.uid);
  }
  if (!g.grant_id || model.frozen(g.project)) return { error: 'summary' };
  if (body.part === 'comment' || body.part === 'file') {
    check(Number.isSafeInteger(body.report) && visibleReport(g.project, body.report, true));
    if (body.part === 'comment') {
      check(!require('../team/settings').isFrozen());
      return db.transaction(comment)(d, g, body);
    }
  }
  const { offset } = body;
  check(Number.isSafeInteger(offset) && offset >= 0 && offset % chunk === 0);
  if (body.part === 'file') return filePart(body);
  check(body.part === 'view');
  // Sharing with paired members does not grant LAN browser accounts link access.
  const view = projectView(g.project, g.uid, d.id, true);
  const cats = new Set(view.categories.map((c) => c.id));
  view.links = db
    .prepare(
      `SELECT l.id,l.title,l.url,l.description,l.tag,l.created_at,l.category_id
    FROM shared_collab_links s JOIN collab_links l ON l.id=s.item
    WHERE s.project=? AND l.hidden=0 ORDER BY l.id DESC`
    )
    .all(g.project);
  for (const link of view.links) if (!cats.has(link.category_id)) link.category_id = null;
  const data = Buffer.from(JSON.stringify(view));
  const revision = checksum(data);
  if (offset === 0 && body.known === revision) return { unchanged: true, revision };
  check(offset < data.length);
  return {
    size: data.length,
    revision,
    bytes: data.subarray(offset, offset + chunk).toString('base64'),
  };
}
module.exports = { handle, chunk, projectView, visibleReport, attachmentFile };
