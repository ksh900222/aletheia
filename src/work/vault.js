const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const root = require('../storageRoot');
function vault(base = root) {
  const dir = path.join(base, 'data', 'vault'),
    pending = path.join(dir, 'pending');
  const file = (...parts) => path.join(base, ...parts);
  function folder(id) {
    if (!/^[a-f0-9]{32}$/.test(id)) throw Error('백업 번호 오류');
    return path.join(dir, id);
  }
  function digest(p) {
    const hash = crypto.createHash('sha256'),
      buf = Buffer.alloc(1024 * 1024);
    const fd = fs.openSync(p, 'r');
    try {
      let size;
      while ((size = fs.readSync(fd, buf, 0, buf.length, null))) hash.update(buf.subarray(0, size));
      return hash.digest('hex');
    } finally {
      fs.closeSync(fd);
    }
  }
  function hashes(folder) {
    const rows = [];
    function walk(rel) {
      for (const entry of fs.readdirSync(path.join(folder, rel), { withFileTypes: true })) {
        const p = path.join(rel, entry.name);
        if (entry.isSymbolicLink()) throw Error('심볼릭 링크를 제외한 뒤 백업해주세요.');
        if (entry.isDirectory()) walk(p);
        else if (p !== 'manifest.json') rows.push([p, digest(path.join(folder, p))]);
      }
    }
    walk('');
    return rows.sort(([a], [b]) => a.localeCompare(b));
  }
  function integrity(db) {
    if (
      db.pragma('quick_check', { simple: true }) !== 'ok' ||
      db.pragma('foreign_key_check').length
    )
      throw Error('DB 무결성 오류');
  }
  function verify(id) {
    const from = folder(id);
    const manifest = JSON.parse(fs.readFileSync(path.join(from, 'manifest.json'), 'utf8'));
    if (JSON.stringify(manifest.items) !== JSON.stringify(hashes(from)))
      throw Error('백업 파일이 변경됐습니다.');
    for (const name of ['planner.db', 'team_peers.db']) {
      const p = path.join(from, 'data', name);
      if (name === 'team_peers.db' && !fs.existsSync(p)) continue;
      const db = new Database(p, { readonly: true, fileMustExist: true });
      try {
        integrity(db);
      } finally {
        db.close();
      }
    }
    return manifest;
  }
  // Validate every entry in both directions. The filtered copy also avoids a
  // Windows Node 22 crash restoring directories containing Korean filenames.
  function copyTree(source, destination) {
    fs.cpSync(source, destination, {
      recursive: true,
      filter(src) {
        const stat = fs.lstatSync(src);
        if (!stat.isFile() && !stat.isDirectory()) throw Error('복사할 수 없는 파일: ' + src);
        return true;
      },
    });
  }
  function create(db, peer, { upgradeTo, purpose } = {}) {
    if (db.memory) throw Error('메모리 DB는 백업할 수 없습니다.');
    const id = crypto.randomBytes(16).toString('hex'),
      target = folder(id);
    fs.mkdirSync(path.join(target, 'data'), { recursive: true, mode: 0o700 });
    let openedPeer;
    try {
      // Sync backups can be requested before the team service has started.
      const peerFile = file('data/team_peers.db');
      if (!peer && fs.existsSync(peerFile)) {
        openedPeer = new Database(peerFile, { readonly: true, fileMustExist: true });
        peer = openedPeer;
      }
      for (const [name, conn] of [
        ['planner.db', db],
        ['team_peers.db', peer],
      ]) {
        if (!conn) continue;
        integrity(conn);
        conn.prepare('VACUUM INTO ?').run(path.join(target, 'data', name));
      }
      for (const rel of [
        'uploads',
        'data/archive_uploads',
        'data/team_peers.csv',
        'data/team_settings.json',
        'data/holidays.json',
      ]) {
        if (fs.existsSync(file(rel))) copyTree(file(rel), path.join(target, rel));
      }
      const items = hashes(target),
        created = new Date().toISOString();
      fs.writeFileSync(
        path.join(target, 'manifest.json'),
        JSON.stringify({ created, items, upgradeTo, purpose })
      );
      verify(id);
      return { id, created };
    } catch (error) {
      fs.rmSync(target, { recursive: true, force: true });
      throw error;
    } finally {
      openedPeer?.close();
    }
  }
  function list() {
    const items = [];
    if (fs.existsSync(dir))
      for (const id of fs.readdirSync(dir)) {
        if (!/^[a-f0-9]{32}$/.test(id)) continue;
        try {
          const data = JSON.parse(fs.readFileSync(path.join(folder(id), 'manifest.json'), 'utf8'));
          items.push({
            id,
            created: data.created,
            count: data.items.length,
            upgradeTo: data.upgradeTo,
            purpose: data.purpose,
          });
        } catch {}
      }
    return {
      items: items.sort((a, b) => b.created.localeCompare(a.created)),
      pending: fs.existsSync(pending) ? fs.readFileSync(pending, 'utf8') : null,
    };
  }
  function stage(id) {
    if (id === null) {
      fs.rmSync(pending, { force: true });
      return;
    }
    verify(id);
    fs.writeFileSync(pending, id);
  }
  // Run before opening SQLite. Keep the previous files together for rollback.
  function apply() {
    if (!fs.existsSync(pending)) return;
    const id = fs.readFileSync(pending, 'utf8');
    verify(id);
    const from = folder(id),
      old = path.join(dir, 'prior-' + Date.now());
    const installed = [],
      saved = [];
    try {
      for (const rel of [
        'data/planner.db',
        // Older personal backups omitted this separate DB. Leave a live
        // team directory alone if the selected backup has no replacement.
        ...(fs.existsSync(path.join(from, 'data/team_peers.db')) ? ['data/team_peers.db'] : []),
        'data/team_settings.json',
        'data/holidays.json',
        'uploads',
        ...['data/archive_uploads', 'data/team_peers.csv'].filter((rel) =>
          fs.existsSync(path.join(from, rel))
        ),
      ]) {
        for (const suffix of rel.endsWith('.db') ? ['', '-wal', '-shm', '-journal'] : ['']) {
          const current = file(rel + suffix),
            dest = path.join(old, rel + suffix);
          if (fs.existsSync(current)) {
            fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
            fs.renameSync(current, dest);
            saved.push([dest, current]);
          }
        }
        const src = path.join(from, rel);
        if (fs.existsSync(src)) {
          installed.push(file(rel));
          copyTree(src, file(rel));
        }
      }
      const restored = new Database(file('data/planner.db'), { fileMustExist: true });
      try {
        restored.pragma('foreign_keys=ON');
        integrity(restored);
        // A backup may predate a disconnect. Keep identity, author slots,
        // version clocks and report history for a newly approved pairing.
        if (restored.prepare("SELECT 1 FROM sqlite_master WHERE name='personal_devices'").get())
          restored.exec('DELETE FROM personal_devices');
        if (
          restored
            .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_revision'")
            .get()
        )
          restored.exec('UPDATE sync_revision SET epoch=hex(randomblob(16))');
        // Restoring an old backup must not reactivate previously revoked grants.
        if (restored.prepare("SELECT 1 FROM sqlite_master WHERE name='project_grants'").get()) {
          restored.exec('DELETE FROM project_grants');
        }
        if (restored.prepare("SELECT 1 FROM sqlite_master WHERE name='shared_collab_links'").get())
          restored.exec('DELETE FROM shared_collab_links');
        if (restored.prepare("SELECT 1 FROM sqlite_master WHERE name='viewer_projects'").get())
          restored.exec('DELETE FROM viewer_projects');
        if (restored.prepare("SELECT 1 FROM sqlite_master WHERE name='team_groups'").get())
          restored.exec('DELETE FROM team_members; DELETE FROM team_groups; DELETE FROM team_notices; DELETE FROM team_exits;');
        if (restored.prepare("SELECT 1 FROM sqlite_master WHERE name='devices'").get()) {
          restored.exec(
            "DELETE FROM device_shares; DELETE FROM devices; UPDATE project_sources SET code='';"
          );
        }
        integrity(restored);
      } finally {
        restored.close();
      }
      fs.unlinkSync(pending);
    } catch (err) {
      for (const f of installed) fs.rmSync(f, { recursive: true, force: true });
      for (const [a, b] of saved.reverse()) fs.renameSync(a, b);
      throw err;
    }
    return old;
  }
  return { integrity, list, create, stage, apply, verify };
}
module.exports = vault;
