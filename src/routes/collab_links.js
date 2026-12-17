const express = require('express');
const db = require('../db');

const home = require('../projects/home');
const router = express.Router();

// 공동작업 링크 — Teams 채팅 등에서 공유된 링크를 설명과 함께 보관.
// 응답의 hidden 은 0/1 정수, category_name 은 categories JOIN 결과 (없으면 null).

const URL_MAX = 4096;
const TITLE_MAX = 200;
const DESC_MAX = 5000;
const TAG_MAX = 100;

const SELECT_COLS = `
  SELECT l.id, l.url, l.title, l.description, l.category_id, l.tag, l.hidden,
         l.created_at, l.updated_at, c.name AS category_name, c.color AS category_color
    FROM collab_links l
    LEFT JOIN categories c ON c.id = l.category_id`;

const memberships = db.prepare('SELECT item,project FROM local_collab_links ORDER BY project');
const sharing = db.prepare('SELECT item,project FROM shared_collab_links ORDER BY project');
const sharedFor = db.prepare('SELECT project FROM shared_collab_links WHERE item=? ORDER BY project').pluck();
const forLink = db.prepare('SELECT project FROM local_collab_links WHERE item=? ORDER BY project').pluck();
const projectExists = db.prepare('SELECT 1 FROM projects WHERE id=? AND id NOT IN (SELECT project FROM project_freezes)');
const listStmt = db.prepare(`${SELECT_COLS} ORDER BY l.created_at DESC, l.id DESC`);
const getStmt = db.prepare(`${SELECT_COLS} WHERE l.id = ?`);
const categoryExists = db.prepare(`SELECT 1 FROM categories WHERE id = ?`);
const insertStmt = db.prepare(
  `INSERT INTO collab_links (url, title, description, category_id, tag, hidden, updated_at)
   VALUES (?, ?, ?, ?, ?, 0, datetime('now'))`
);
const updateStmt = db.prepare(
  `UPDATE collab_links
      SET url = ?, title = ?, description = ?, category_id = ?, tag = ?, hidden = ?,
          updated_at = datetime('now')
    WHERE id = ?`
);
const deleteStmt = db.prepare(`DELETE FROM collab_links WHERE id = ?`);
const versionStmt = db.prepare(
  `SELECT COUNT(*) || '|' || COALESCE(MAX(updated_at), '') AS v FROM collab_links`
);

// http(s) 만 허용 — javascript:/data: 같은 스킴이 href 로 렌더되는 것을 막는다.
function normalizeUrl(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > URL_MAX) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname) return null;
  return s;
}

function textField(value, fallback, max) {
  if (value === undefined) return { ok: true, value: fallback };
  if (value === null) return { ok: true, value: '' };
  if (typeof value !== 'string') return { ok: false };
  const v = value.trim();
  if (v.length > max) return { ok: false };
  return { ok: true, value: v };
}

function categoryField(value, fallback) {
  if (value === undefined) return { ok: true, value: fallback };
  if (value === null || value === '') return { ok: true, value: null };
  const id = Number(value);
  if (!Number.isInteger(id) || !categoryExists.get(id)) return { ok: false };
  return { ok: true, value: id };
}

function parseBody(body, existing) {
  const b = body || {};
  const base = existing || { url: undefined, title: '', description: '', category_id: null, tag: '', hidden: 0 };

  let url = base.url;
  if (b.url !== undefined || !existing) {
    url = normalizeUrl(b.url);
    if (!url) return { error: 'invalid_url' };
  }
  const title = textField(b.title, base.title, TITLE_MAX);
  if (!title.ok) return { error: 'invalid_title' };
  const description = textField(b.description, base.description, DESC_MAX);
  if (!description.ok) return { error: 'invalid_description' };
  const tag = textField(b.tag, base.tag, TAG_MAX);
  if (!tag.ok) return { error: 'invalid_tag' };
  const category = categoryField(b.category_id, base.category_id);
  if (!category.ok) return { error: 'invalid_category' };
  const hidden = b.hidden === undefined ? base.hidden : (b.hidden ? 1 : 0);

  return {
    value: {
      url,
      title: title.value,
      description: description.value,
      tag: tag.value,
      category_id: category.value,
      hidden,
    },
  };
}

router.param('id', (req, res, next, value) => {
  if (req.home && !req.home.link({ id: Number(value) })) return res.sendStatus(404);
  next();
});

function scopedLink(scope, row) {
  if (!scope) return row;
  row.multipleProjects = row.project_ids.length > 1;
  row.project_ids = row.project_ids.filter(id => id === scope.project);
  row.shared_project_ids = row.shared_project_ids.filter(id => id === scope.project);
  if (row.category_id && !scope.category({ id: row.category_id }) && home.projectOf('category', row.category_id))
    row.category_id = row.category_name = row.category_color = null;
  return row;
}
const sharedEditError = '여러 프로젝트에 표시된 링크입니다. 전체에서 편집하거나 삭제하세요.';

// GET /api/collab-links — 숨김 포함 전체. ?hidden=0 이면 숨기지 않은 것만, ?hidden=1 이면 숨긴 것만.
router.get('/', (req, res) => {
  const rows = req.home ? listStmt.all().filter(req.home.link) : listStmt.all();
  const byId = new Map(rows.map(row => [row.id, row]));
  for (const row of rows) {
    row.project_ids = [];
    row.shared_project_ids = [];
  }
  for (const { item, project } of sharing.all()) byId.get(item)?.shared_project_ids.push(project);
  for (const { item, project } of memberships.all()) byId.get(item)?.project_ids.push(project);
  for (const row of rows) scopedLink(req.home, row);
  const h = req.query.hidden;
  if (h === '0' || h === '1') {
    const want = Number(h);
    return res.json(rows.filter((r) => r.hidden === want));
  }
  res.json(rows);
});

router.get('/:id', (req, res) => {
  const row = getStmt.get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'not_found' });
  row.project_ids = forLink.all(row.id);
  row.shared_project_ids = sharedFor.all(row.id);
  res.json(scopedLink(req.home, row));
});

// Explicit choices are local only. With no choices, category rules apply.
const save = db.transaction((req, existing) => {
  const parsed = parseBody(req.body, existing);
  if (parsed.error) return parsed;
  const scope = req.home;
  const allowed = id => Number.isSafeInteger(id) && (!scope || scope.project === id) && projectExists.get(id);
  const ids = req.body?.project_ids;
  if (ids !== undefined && (!Array.isArray(ids) || new Set(ids).size !== ids.length ||
      !ids.every(allowed)))
    return { error: 'invalid_project' };
  const v = parsed.value;
  const selected = req.body?.shared_project_ids;
  const previous = existing ? forLink.all(existing.id) : [];
  const assigned = ids ?? (existing ? previous : scope ? [scope.project] : []);
  if (scope && v.category_id && v.category_id !== existing?.category_id && !scope.category({ id: v.category_id }))
    return { error: 'invalid_category' };
  const changed = existing && Object.keys(v).some(key => existing[key] !== v[key]);
  if (scope && previous.length > 1 && changed) return { error: sharedEditError };
  if (selected !== undefined && (!Array.isArray(selected) || new Set(selected).size !== selected.length ||
      !selected.every(id => !v.hidden && assigned.includes(id) && allowed(id))))
    return { error: 'invalid_project' };
  const fields = [v.url, v.title, v.description, v.category_id, v.tag];
  const id = existing ? existing.id : insertStmt.run(...fields).lastInsertRowid;
  if (changed) updateStmt.run(...fields, v.hidden, id);
  // Preserve intentional shares only for memberships that survived an edit.
  const publish = selected ?? sharedFor.all(id).filter(project => assigned.includes(project) && allowed(project));
  const clear = table => {
    if (scope) db.prepare(`DELETE FROM ${table} WHERE item=? AND project=?`).run(id, scope.project);
    else db.prepare(`DELETE FROM ${table} WHERE item=? AND project NOT IN (SELECT project FROM project_freezes)`).run(id);
  };
  if (ids !== undefined) {
    clear('local_collab_links');
    const attach = db.prepare('INSERT INTO local_collab_links(item,project) VALUES(?,?)');
    for (const project of ids) attach.run(id, project);
  } else if (!existing) scope?.attach('collab_links', id);
  if (selected !== undefined || ids !== undefined) {
    clear('shared_collab_links');
    const share = db.prepare('INSERT INTO shared_collab_links(item,project) VALUES(?,?)');
    for (const project of publish) share.run(id, project);
  }
  return scopedLink(scope, { ...getStmt.get(id), project_ids: forLink.all(id), shared_project_ids: sharedFor.all(id) });
});

router.post('/', (req, res) => {
  const row = save(req, null);
  res.status(row.error ? 400 : 201).json(row);
});

router.put('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id)) return res.status(400).json({ error: 'invalid_id' });
  const existing = getStmt.get(id);
  if (!existing) return res.status(404).json({ error: 'not_found' });
  const row = save(req, existing);
  res.status(row.error === sharedEditError ? 409 : row.error ? 400 : 200).json(row);
});

router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid_id' });
  if (req.home && forLink.all(id).length > 1) return res.status(409).json({ error: sharedEditError });
  const info = deleteStmt.run(id);
  if (info.changes === 0) return res.status(404).json({ error: 'not_found' });
  res.status(204).end();
});

function computeVersion() {
  return versionStmt.get().v;
}

module.exports = router;
module.exports.computeVersion = computeVersion;
