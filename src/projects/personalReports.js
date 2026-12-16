// Track actual save times independently of the day selected on the Gantt chart.
// Do not parse the user's text as metadata, including text resembling a header.
const db = require('../db');
const crypto = require('node:crypto');
const get = db.prepare('SELECT * FROM personal_notes WHERE report=?');
const put = db.prepare('INSERT OR REPLACE INTO personal_notes VALUES(?,?,?)');
const digest = (text) => crypto.createHash('sha256').update(text).digest('hex');
function stamp(text) {
  const time = Date.parse(text.replace(' ', 'T') + 'Z');
  return Number.isFinite(time) ? time : 0;
}
function valid(parts) {
  return (
    Array.isArray(parts) &&
    parts.every(
      (x) =>
        Number.isSafeInteger(x.at) &&
        x.at >= 0 &&
        x.at < 8640000000000000 - 32400000 &&
        Number.isSafeInteger(x.slot) &&
        x.slot >= 0 &&
        typeof x.text === 'string'
    )
  );
}
function render(parts) {
  return parts
    .map(({ at, slot, text }) => {
      const time = new Date(at + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
      const pc = slot < 26 ? String.fromCharCode(65 + slot) : String(slot + 1);
      return '[' + time + ' · ' + pc + '컴퓨터]\n' + text;
    })
    .join('\n\n');
}
function store(id, body, parts) {
  put.run(id, digest(body), JSON.stringify(parts));
}
function partsOf(row, slot) {
  const last = get.get(row.id);
  if (last && last.digest === digest(row.body)) return JSON.parse(last.parts);
  const parts = row.body ? [{ at: stamp(row.updated_at), slot, text: row.body }] : [];
  store(row.id, row.body, parts);
  return parts;
}
function combine(a, b) {
  const all = new Map();
  for (const x of [...a, ...b]) all.set(JSON.stringify([x.at, x.slot, x.text]), x);
  return [...all.values()].sort(
    (x, y) => x.at - y.at || x.slot - y.slot || (x.text < y.text ? -1 : 1)
  );
}
function merge(a, b) {
  if (!a || !b || a.report_date !== b.report_date) return;
  const parts = combine(a.parts, b.parts);
  const body = a.body === b.body ? a.body : render(parts);
  if (body.length > 100000) return;
  return {
    ...a,
    body,
    parts,
    created_at: a.created_at < b.created_at ? a.created_at : b.created_at,
    updated_at: a.updated_at > b.updated_at ? a.updated_at : b.updated_at,
    exclude_from_team: Math.max(a.exclude_from_team, b.exclude_from_team),
  };
}
function record(id, body, existing, base) {
  const p = db.prepare('SELECT slot FROM personal_profile').get();
  if (!p || body === existing?.body) return;
  const old = existing ? partsOf(existing, p.slot) : [];
  const stale = existing && typeof base === 'string' && base !== existing.body;
  const prior = stale ? base : existing?.body;
  const appended = prior && body.startsWith(prior);
  const text = appended ? body.slice(prior.length).replace(/^\r?\n/, '') : body;
  if (stale && !text) {
    db.prepare('UPDATE reports SET body=? WHERE id=?').run(existing.body, id);
    return;
  }
  const parts = combine(
    stale || appended ? old : [],
    text ? [{ at: Date.now(), slot: p.slot, text }] : []
  );
  if (stale) {
    body = render(parts);
    if (body.length > 100000) throw Error('리포트 병합 후 길이가 제한을 초과합니다.');
    db.prepare('UPDATE reports SET body=? WHERE id=?').run(body, id);
  }
  store(id, body, parts);
}
module.exports = { record, partsOf, merge, valid, store };
