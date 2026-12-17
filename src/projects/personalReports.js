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
        typeof x.text === 'string' &&
        (x.prior === undefined ||
          (Array.isArray(x.prior) &&
            x.prior.length <= 32 &&
            x.prior.every((key) => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key))))
    )
  );
}
function displayTime(at) {
  return new Date(at + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
}
// Keep machine information out of the text used by team sharing, copies and archives.
function render(parts, legacy = false) {
  return parts
    .filter((part) => part.text)
    .map(({ at, slot, text }) => {
      const pc = slot < 26 ? String.fromCharCode(65 + slot) : String(slot + 1);
      const suffix = legacy ? ' · ' + pc + '컴퓨터' : '';
      return '[' + displayTime(at) + suffix + ']\n' + text;
    })
    .join('\n\n');
}
// Match the complete generated 0.2.19 text against its stored metadata.
// Never rewrite a user-entered line just because it looks like a header.
function visibleBody(body, parts) {
  return parts.length && body === render(parts, true) ? render(parts) : body;
}
const entryKey = ({ at, slot, text, prior }) =>
  digest(JSON.stringify(prior ? [at, slot, text, prior] : [at, slot, text]));
// Keep only revision fingerprints. Empty text is a deletion marker which
// never appears in the editor, team feed or generated report body.
function revise(part, text, other) {
  const prior = [
    entryKey(part),
    ...(other ? [entryKey(other)] : []),
    ...(part.prior || []),
    ...(other?.prior || []),
  ];
  return { at: part.at, slot: part.slot, text, prior: [...new Set(prior)].slice(0, 32) };
}
// Equal text may have reached the two devices through different edits.
function sameText(a, b) {
  const left = entryKey(a),
    right = entryKey(b);
  if (left === right || a.prior?.includes(right)) return a;
  if (b.prior?.includes(left)) return b;
  return left < right ? revise(a, a.text, b) : revise(b, b.text, a);
}
function newEntry(parts, slot, text) {
  const used = new Set(parts.filter((p) => p.slot === slot).map((p) => p.at));
  let at = Date.now();
  while (used.has(at)) at++;
  return { at, slot, text };
}
function bodyOf(parts) {
  const visible = parts.filter((p) => p.text);
  return visible.length > 1 ? render(visible) : visible[0]?.text || '';
}
const byTime = (x, y) => x.at - y.at || x.slot - y.slot;
// 0.2.22 could store multiple copies of one plain body in the editor's
// metadata. Do not collapse repeated lines inside a real multi-entry report.
function originalParts(body, parts) {
  if (body && parts.length > 1 && parts.every((x) => x.text === body))
    return [parts.reduce((a, b) => (byTime(a, b) <= 0 ? a : b))];
  return parts;
}
function ownerView() {
  const personal = require('./personal');
  const p = personal.saved();
  if (!p) return;
  const machines = require('./personalMachines');
  const bySlot = new Map([[p.slot, machines.self()]]);
  for (const d of personal.rows()) if (d.state === 'approved') bySlot.set(d.slot, machines.peer(d));
  return (report) => {
    const saved = get.get(report.id);
    if (!saved || saved.digest !== digest(report.body)) return;
    const stored = JSON.parse(saved.parts);
    if (!valid(stored) || !stored.length) return;
    const parts = originalParts(report.body, stored).filter((part) => part.text);
    if (!parts.length) return;
    return {
      body: visibleBody(report.body, parts),
      personalSources: parts.map((part) => ({
        key: entryKey(part),
        text: part.text,
        time: displayTime(part.at),
        machine: bySlot.get(part.slot),
      })),
    };
  };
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
function merge(a, b, decide) {
  if (!a || !b || a.report_date !== b.report_date) return;
  const left = originalParts(a.body, a.parts);
  const right = originalParts(b.body, b.parts);
  // Generated time headers can differ even when every entry is identical.
  // Keep a whole original sequence, including any deliberate repetitions.
  const same =
    left.length === right.length &&
    left.every((x, i) => x.text === right[i].text) &&
    (a.body === b.body ||
      (visibleBody(a.body, left) === render(left) && visibleBody(b.body, right) === render(right)));
  if (same) {
    let order = 0;
    for (let i = 0; i < left.length && !order; i++) order = byTime(left[i], right[i]);
    const takeLeft = order < 0 || (!order && a.body <= b.body);
    const original = takeLeft ? a : b;
    return {
      ...original,
      parts: (takeLeft ? left : right).map((part, i) =>
        byTime(left[i], right[i]) === 0 ? sameText(left[i], right[i]) : part
      ),
      created_at: a.created_at < b.created_at ? a.created_at : b.created_at,
      updated_at: a.updated_at < b.updated_at ? a.updated_at : b.updated_at,
      exclude_from_team: Math.max(a.exclude_from_team, b.exclude_from_team),
    };
  }
  // An independent append must survive a correction to a different entry.
  // Older copies without enough history still require an explicit choice.
  const identity = (part) => part.slot + '/' + part.at;
  const entries = new Map(left.map((part) => [identity(part), part]));
  if (entries.size !== left.length || new Set(right.map(identity)).size !== right.length) return;
  for (const incoming of right) {
    const id = identity(incoming);
    const current = entries.get(id);
    if (!current || incoming.prior?.includes(entryKey(current))) {
      entries.set(id, incoming);
      continue;
    }
    if (current.prior?.includes(entryKey(incoming))) continue;
    if (current.text === incoming.text) {
      entries.set(id, sameText(current, incoming));
      continue;
    }
    if (!decide) return;
    const choice = decide(current, incoming, displayTime(current.at));
    if (!choice) continue;
    const keep = choice === 'local' ? current : incoming;
    entries.set(id, revise(keep, keep.text, choice === 'local' ? incoming : current));
  }
  const parts = [...entries.values()].sort(byTime);
  const body = bodyOf(parts);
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
  const old = existing ? originalParts(existing.body, partsOf(existing, p.slot)) : [];
  const visible = existing && visibleBody(existing.body, old);
  const stale = existing && typeof base === 'string' && base !== existing.body && base !== visible;
  const prior = typeof base === 'string' ? base : existing?.body;
  const appended = prior && body.startsWith(prior);
  const text = appended ? body.slice(prior.length).replace(/^\r?\n/, '') : body;
  if (stale && !text) {
    db.prepare('UPDATE reports SET body=? WHERE id=?').run(existing.body, id);
    return;
  }
  const parts = combine(
    stale || appended ? old : old.map((part) => (part.text ? revise(part, '') : part)),
    text ? [newEntry(old, p.slot, text)] : []
  );
  if (stale) {
    body = bodyOf(parts);
    if (body.length > 100000) throw Error('리포트 병합 후 길이가 제한을 초과합니다.');
    db.prepare('UPDATE reports SET body=? WHERE id=?').run(body, id);
  }
  store(id, body, parts);
}
// Edits refer to the exact entry opened in the form. An append can coexist
// with newer remote entries, but a stale correction may not replace one.
function edit(report, input) {
  const profile = db.prepare('SELECT slot FROM personal_profile').get();
  const saved = get.get(report.id);
  if (!profile || !saved || saved.digest !== digest(report.body)) return;
  const stored = JSON.parse(saved.parts);
  if (!valid(stored) || !Array.isArray(input?.changes) || typeof input.append !== 'string') return;
  const parts = originalParts(report.body, stored);
  const changes = new Map();
  for (const change of input.changes) {
    if (
      typeof change?.key !== 'string' ||
      typeof change.text !== 'string' ||
      changes.has(change.key)
    )
      return;
    changes.set(change.key, change.text);
  }
  const next = [];
  for (const part of parts) {
    const key = entryKey(part);
    const text = changes.get(key) ?? part.text;
    changes.delete(key);
    next.push(text === part.text ? part : revise(part, text));
  }
  if (changes.size) return;
  if (input.append) next.push(newEntry(next, profile.slot, input.append));
  next.sort((a, b) => a.at - b.at || a.slot - b.slot);
  return { body: bodyOf(next), parts: next };
}
module.exports = { record, partsOf, merge, valid, store, ownerView, edit };
