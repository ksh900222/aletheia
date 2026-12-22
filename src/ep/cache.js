'use strict';
// This PC's approved personal connections only. Never serve these snapshots
// to other devices, project viewers, the archive or planner replication.
const path = require('node:path');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const net = require('../projects/transport');
const group = require('../projects/personalGroup');
const { validMonth } = require('./reader');
const file = path.join(require('../storageRoot'), 'data', 'ep-cache.db');
const sources = new Map();
const inflight = new Map();
const denied = new Set();

function use(create, callback) {
  if (!fs.existsSync(file)) {
    if (!create) return;
    fs.closeSync(fs.openSync(file, 'a', 0o600));
  }
  const db = new Database(file, { fileMustExist: true });
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS months(
      device TEXT, peer TEXT, gid TEXT, source TEXT, month TEXT, received INTEGER, payload TEXT,
      PRIMARY KEY(device,month))`);
    return db.transaction(callback)(db);
  } finally {
    db.close();
  }
}
function clear(id) {
  denied.delete(id);
  sources.delete(id);
  try {
    use(false, (db) => db.prepare('DELETE FROM months WHERE device=?').run(id));
  } catch {
    /* Cache failures must never block revocation. */
  }
}
function active(d, gid) {
  const current = group.byKey(d.public_key);
  return (
    current?.id === d.id &&
    current.state === 'approved' &&
    !group.pending(d.id) &&
    group.saved()?.gid === gid
  );
}
function select(d, gid, id) {
  let state = sources.get(d.id);
  if (!state || state.source !== id || state.gid !== gid || state.peer !== d.public_key) {
    state = { source: id, gid, peer: d.public_key, next: 0 };
    sources.set(d.id, state);
    use(false, (db) =>
      db
        .prepare('DELETE FROM months WHERE device=? AND (source<>? OR gid<>? OR peer<>?)')
        .run(d.id, id, gid, d.public_key)
    );
  }
  return state;
}
function cached(d, gid, month) {
  try {
    const row = use(false, (db) =>
      db
        .prepare(
          'SELECT source,received,payload FROM months WHERE device=? AND peer=? AND gid=? AND month=?'
        )
        .get(d.id, d.public_key, gid, month)
    );
    const known = sources.get(d.id);
    if (row && (!known || known.source === row.source))
      return { ...JSON.parse(row.payload), offlineAt: row.received };
  } catch {}
  return { offlineMissing: true };
}
async function receive(keys, d, gid, month, prior) {
  let result;
  try {
    result = await net.request(keys, d, { op: 'personal', part: 'ep', month, gid });
  } catch (e) {
    // Only a transport outage allows offline reads. A denied request, failed
    // authentication or explicit withdrawal must not fall back to old data.
    if (!active(d, gid)) return;
    if (e.name === 'TimeoutError' || (e instanceof TypeError && e.cause?.code))
      return reminderSnapshot(d, gid, month);
    denied.add(d.id);
    return;
  }
  if (!active(d, gid)) return;
  const { epSource, ...snapshot } = result;
  const current = sources.get(d.id);
  if (prior !== current && current?.source !== epSource) return;
  if (!epSource) {
    if (epSource === null || result.pending) clear(d.id);
    else denied.add(d.id);
    return;
  }
  if (typeof epSource !== 'string' || epSource.length > 64) return;
  const valid = snapshot.month === month && Array.isArray(snapshot.days) && !!snapshot.totals;
  try {
    select(d, gid, epSource);
    if (!valid) return;
    denied.delete(d.id);
    use(true, (db) =>
      db
        .prepare('INSERT OR REPLACE INTO months VALUES(?,?,?,?,?,?,?)')
        .run(d.id, d.public_key, gid, epSource, month, Date.now(), JSON.stringify(snapshot))
    );
    return snapshot;
  } catch {
    if (valid) return { ...snapshot, cacheFailed: true };
  }
}
// Use the existing personal sync, never open team feeds or poll remote PCs from each tab.
function reminderSnapshot(d, gid, month) {
  if (active(d, gid) && !denied.has(d.id)) return cached(d, gid, month);
}
function fetchMonth(keys, d, gid, month) {
  if (!validMonth(month) || !active(d, gid)) return;
  const key = [d.id, d.public_key, gid, month].join('/');
  if (!inflight.has(key))
    inflight.set(
      key,
      receive(keys, d, gid, month, sources.get(d.id)).finally(() => inflight.delete(key))
    );
  return inflight.get(key);
}
// Refresh the current Korean month independently of the planner's sync lock.
function observe(keys, d, gid, id) {
  if (!active(d, gid)) return;
  if (!id) {
    if (sources.get(d.id)?.source !== null) {
      clear(d.id);
      sources.set(d.id, { source: null });
    }
    return;
  }
  if (typeof id !== 'string' || id.length > 64) return;
  try {
    const state = select(d, gid, id);
    if (state.next > Date.now()) return;
    state.next = Date.now() + 60000;
    const month = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 7);
    fetchMonth(keys, d, gid, month)?.catch(() => {});
    const next = new Date(Date.now() + 9 * 3600000 + 15 * 60000).toISOString().slice(0, 7);
    if (next !== month) fetchMonth(keys, d, gid, next)?.catch(() => {});
  } catch {
    /* Optional cache; keep the main planner available. */
  }
}
module.exports = { fetchMonth, observe, clear, reminderSnapshot };
