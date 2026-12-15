// Local records live outside schedules: team snapshots and ZIP exports of
// schedules keep the original wire format. actual_* remains the SS forecast.
const isIsoDate = require('./isoDate');

function install(db) {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schedule_tracking (
        schedule_id INTEGER PRIMARY KEY REFERENCES schedules(id) ON DELETE CASCADE,
        baseline_start TEXT NOT NULL, baseline_end TEXT NOT NULL,
        baseline_source TEXT NOT NULL CHECK (baseline_source IN ('created','migration')),
        performed_start TEXT, performed_end TEXT,
        CHECK (performed_end IS NULL OR (performed_start IS NOT NULL AND performed_start <= performed_end))
      );
      INSERT OR IGNORE INTO schedule_tracking(schedule_id,baseline_start,baseline_end,baseline_source)
        SELECT id, planned_start, planned_end, 'migration' FROM schedules;
      CREATE TRIGGER IF NOT EXISTS schedule_baseline AFTER INSERT ON schedules BEGIN
        INSERT INTO schedule_tracking(schedule_id,baseline_start,baseline_end,baseline_source)
        VALUES(NEW.id, NEW.planned_start, NEW.planned_end, 'created');
      END;
      CREATE TABLE IF NOT EXISTS schedule_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        schedule_id INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
        recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        source TEXT NOT NULL, changes TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS history_for_schedule ON schedule_history(schedule_id, id DESC);
    `);
  })();

  // Capture only the first state touched by each logical write, even when
  // the engine resets dates and shifts a schedule several times.
  db.exec(`
    CREATE TEMP VIEW schedule_state AS
      SELECT s.id, s.title, s.description, s.status, s.priority, s.category_id,
        s.planned_start, s.planned_end, s.actual_start AS forecast_start,
        s.actual_end AS forecast_end, t.performed_start, t.performed_end
      FROM schedules s JOIN schedule_tracking t ON t.schedule_id=s.id;
    CREATE TEMP TABLE schedule_before AS SELECT * FROM schedule_state LIMIT 0;
    CREATE UNIQUE INDEX temp.before_id ON schedule_before(id);
    CREATE TEMP TRIGGER remember_new AFTER INSERT ON main.schedules BEGIN
      INSERT OR REPLACE INTO schedule_before(id) VALUES(NEW.id);
    END;
    CREATE TEMP TRIGGER remember_edit BEFORE UPDATE ON main.schedules
      WHEN NOT EXISTS (SELECT 1 FROM schedule_before WHERE id=OLD.id) BEGIN
      INSERT INTO schedule_before SELECT * FROM schedule_state WHERE id=OLD.id;
    END;
    CREATE TEMP TRIGGER remember_dates BEFORE UPDATE ON main.schedule_tracking
      WHEN NOT EXISTS (SELECT 1 FROM schedule_before WHERE id=OLD.schedule_id) BEGIN
      INSERT INTO schedule_before SELECT * FROM schedule_state WHERE id=OLD.schedule_id;
    END;
  `);
  const clear = db.prepare('DELETE FROM schedule_before');
  const before = db.prepare('SELECT * FROM schedule_before');
  const current = db.prepare('SELECT * FROM schedule_state WHERE id=?');
  const log = db.prepare('INSERT INTO schedule_history(schedule_id,source,changes) VALUES (?,?,?)');
  let recording = false;
  db.scheduleTransaction = (source, work) => db.transaction(() => {
    if (recording) return work();
    recording = true;
    try {
      const publish = db.journalCheckpoint?.();
      clear.run();
      const result = work();
      for (const old of before.all()) {
        const row = current.get(old.id);
        if (!row) continue; // Deleting a schedule removes all its private records.
        const changes = {};
        for (const key of Object.keys(row)) {
          if (old[key] !== row[key]) changes[key] = [old[key], row[key]];
        }
        if (Object.keys(changes).length) {
          const kind = old.title === null ? 'created' :
            Object.keys(changes).every(k => k.startsWith('forecast_')) ? 'cascade' : source;
          log.run(row.id, kind, JSON.stringify(changes));
        }
      }
      publish?.();
      clear.run();
      return result;
    } finally {
      recording = false;
    }
  });
}

function validate(body, existing, owner) {
  if (!body || typeof body !== 'object' || !('performed_start' in body || 'performed_end' in body)) return {};
  if (!owner) return { error: 'private_dates', status: 403 };
  const start = body.performed_start === undefined ? existing?.performed_start ?? null : body.performed_start;
  const end = body.performed_end === undefined ? existing?.performed_end ?? null : body.performed_end;
  if ((start !== null && !isIsoDate(start)) || (end !== null && !isIsoDate(end))) {
    return { error: 'performed_date_invalid' };
  }
  if (end && !start) return { error: 'performed_start_required' };
  if (end && end < start) return { error: 'performed_order_invalid' };
  return { dates: [start, end] };
}

module.exports = { install, validate };
