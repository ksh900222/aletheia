// The journal stays on the owner's machine. A rolled-back preview also rolls
// back its events. Store only changed rows, including deletion tombstones.
const tables = [
  'categories',
  'schedules',
  'dependencies',
  'reports',
  'report_schedules',
  'schedule_tracking',
];
function install(db) {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS work_journal(
    seq INTEGER PRIMARY KEY, stamp TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    kind TEXT NOT NULL, entity TEXT NOT NULL, data TEXT);
    CREATE INDEX IF NOT EXISTS journal_lookup ON work_journal(kind,entity,seq);
    CREATE INDEX IF NOT EXISTS journal_time ON work_journal(stamp);`);
    const first = !db.prepare("SELECT 1 FROM schema_migrations WHERE name='journal_v1'").get();
    for (const t of tables) {
      const cols = db.pragma('table_info(' + t + ')');
      const key = (ref) =>
        cols
          .filter((c) => c.pk)
          .map((c) => ref + c.name)
          .join("||'/'||");
      const data = (ref) =>
        'json_object(' + cols.map((c) => "'" + c.name + "'," + ref + c.name).join(',') + ')';
      const write = 'INSERT INTO work_journal(kind,entity,data)';
      if (first) db.exec(`${write} SELECT '${t}',${key('')},${data('')} FROM ${t}`);
      const changed = cols
        .filter((c) => c.name !== 'updated_at')
        .map((c) => 'NEW.' + c.name + ' IS NOT OLD.' + c.name)
        .join(' OR ');
      for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
        const del = op === 'DELETE';
        db.exec(`CREATE TRIGGER IF NOT EXISTS journal_${t}_${op} AFTER ${op} ON ${t}
       ${op === 'UPDATE' ? 'WHEN ' + changed : ''} BEGIN
       ${write} VALUES('${t}',${key(del ? 'OLD.' : 'NEW.')},${del ? 'NULL' : data('NEW.')}); END;`);
      }
    }
    if (first) db.exec("INSERT INTO schema_migrations(name) VALUES('journal_v1')");
  })();
  // Publish only the final state of a cascade, never the temporary reset of a
  // downstream forecast. The outer schedule transaction owns the checkpoint.
  const current = db.prepare('SELECT coalesce(max(seq),0) AS seq FROM work_journal');
  const remove = db.prepare(`DELETE FROM work_journal WHERE seq>? AND seq NOT IN
    (SELECT MAX(seq) FROM work_journal WHERE seq>? GROUP BY kind,entity)`);
  const stamp = db.prepare(
    "UPDATE work_journal SET stamp=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE seq>?"
  );
  db.journalCheckpoint = () => {
    const { seq } = current.get();
    return () => {
      remove.run(seq, seq);
      stamp.run(seq);
    };
  };
}
function at(db, stamp) {
  const state = Object.fromEntries(tables.map((t) => [t, []]));
  for (const row of db
    .prepare(
      `SELECT kind,data FROM work_journal WHERE data IS NOT NULL AND seq IN
 (SELECT max(seq) FROM work_journal WHERE stamp<=? GROUP BY kind,entity)`
    )
    .iterate(stamp)) {
    state[row.kind].push(JSON.parse(row.data));
  }
  return state;
}
module.exports = { install, at };
