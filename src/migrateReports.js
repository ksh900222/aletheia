// One-time legacy reset. Keep a verified standalone copy including WAL pages.
// A concurrent commit between the copy and the lock must abort this attempt.
module.exports = function migrateReports(db, dbPath) {
  const name = 'reports_schedule_link_v1';
  const done = db.prepare('SELECT 1 FROM schema_migrations WHERE name=?');
  if (done.get(name)) return;
  const version = () => db.pragma('data_version', { simple: true });
  const before = version();
  const count = db.prepare('SELECT COUNT(*) AS n FROM reports').get().n;
  if (count > 0) {
    const target = dbPath + '.backup-' + new Date().toISOString().replace(/[:.]/g, '-');
    db.prepare('VACUUM INTO ?').run(target);
    const Database = require('better-sqlite3');
    const copy = new Database(target, { readonly: true, fileMustExist: true });
    try {
      if (copy.pragma('quick_check', { simple: true }) !== 'ok' ||
          copy.prepare('SELECT COUNT(*) AS n FROM reports').get().n !== count) {
        throw new Error('legacy_backup_invalid');
      }
    } finally {
      copy.close();
    }
    console.log('[db] verified legacy report backup', target);
  }
  db.transaction(() => {
    if (done.get(name)) return;
    if (version() !== before) throw new Error('legacy_database_changed');
    db.prepare('DELETE FROM reports').run();
    db.prepare('INSERT INTO schema_migrations(name) VALUES(?)').run(name);
  }).immediate();
};
