const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DATA_DIR = path.join(require('./storageRoot'), 'data');
const DB_PATH = path.join(DATA_DIR, 'planner.db');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new Database(process.env.ALETHEIA_TEST_MEMORY === '1' ? ':memory:' : DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

require('./upgrade')(db, install);
module.exports = db;
module.exports.DB_PATH = DB_PATH;

function install() {
  db.exec(`
  CREATE TABLE IF NOT EXISTS categories (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    description  TEXT,
    color        TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS schedules (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    category_id    INTEGER NOT NULL,
    title          TEXT NOT NULL,
    description    TEXT,
    planned_start  TEXT NOT NULL,
    planned_end    TEXT NOT NULL,
    actual_start   TEXT,
    actual_end     TEXT,
    status         TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','in_progress','done','blocked')),
    created_at     TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_schedules_category ON schedules(category_id);

  CREATE TABLE IF NOT EXISTS dependencies (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    pred_type    TEXT NOT NULL CHECK (pred_type IN ('schedule','category')),
    pred_id      INTEGER NOT NULL,
    succ_type    TEXT NOT NULL CHECK (succ_type IN ('schedule','category')),
    succ_id      INTEGER NOT NULL,
    link_type    TEXT NOT NULL CHECK (link_type IN ('strong','weak','copy')),
    on_delay     TEXT NOT NULL DEFAULT 'auto_shift'
                 CHECK (on_delay IN ('auto_shift','warn_only')),
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (pred_type, pred_id, succ_type, succ_id, link_type)
  );

  CREATE INDEX IF NOT EXISTS idx_deps_pred ON dependencies(pred_type, pred_id);
  CREATE INDEX IF NOT EXISTS idx_deps_succ ON dependencies(succ_type, succ_id);

  CREATE TABLE IF NOT EXISTS reports (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    report_date  TEXT NOT NULL,
    body         TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_reports_date ON reports(report_date);

  CREATE TABLE IF NOT EXISTS report_categories (
    report_id    INTEGER NOT NULL,
    category_id  INTEGER NOT NULL,
    PRIMARY KEY (report_id, category_id),
    FOREIGN KEY (report_id)   REFERENCES reports(id)    ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_report_categories_category ON report_categories(category_id);

  CREATE TABLE IF NOT EXISTS attachments (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id     INTEGER NOT NULL,
    kind          TEXT NOT NULL CHECK (kind IN ('upload','local_path')),
    path          TEXT NOT NULL,
    display_name  TEXT NOT NULL,
    size_bytes    INTEGER,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_attachments_report ON attachments(report_id);

  CREATE TABLE IF NOT EXISTS report_schedules (
    report_id    INTEGER NOT NULL,
    schedule_id  INTEGER NOT NULL,
    PRIMARY KEY (report_id, schedule_id),
    FOREIGN KEY (report_id)   REFERENCES reports(id)   ON DELETE CASCADE,
    FOREIGN KEY (schedule_id) REFERENCES schedules(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_report_schedules_schedule ON report_schedules(schedule_id);

  -- Cross-peer comments left by other team members on this user's reports.
  -- author = peer name resolved via IP at /api/team/comment-in time.
  CREATE TABLE IF NOT EXISTS report_comments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id   INTEGER NOT NULL,
    author      TEXT NOT NULL,
    body        TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_report_comments_report ON report_comments(report_id);

  -- Task requests — outbound rows are stored on the sender's instance,
  -- inbound rows on the recipient's. Linked to optional file attachments.
  -- group_id ties multi-recipient requests together so the sender's outbox
  -- can show "1 request to 3 people" instead of 3 unrelated rows.
  CREATE TABLE IF NOT EXISTS task_requests (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    direction    TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound')),
    sender       TEXT NOT NULL,
    recipient    TEXT NOT NULL,
    body         TEXT NOT NULL DEFAULT '',
    deadline     TEXT,
    group_id     TEXT,
    status       TEXT NOT NULL DEFAULT 'pending',
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_task_requests_direction ON task_requests(direction);
  CREATE INDEX IF NOT EXISTS idx_task_requests_group ON task_requests(group_id);

  CREATE TABLE IF NOT EXISTS task_request_attachments (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    task_request_id INTEGER NOT NULL,
    kind            TEXT NOT NULL CHECK (kind IN ('upload', 'local_path')),
    path            TEXT NOT NULL,
    display_name    TEXT NOT NULL,
    size_bytes      INTEGER,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (task_request_id) REFERENCES task_requests(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_task_request_attachments_request ON task_request_attachments(task_request_id);

  -- Comments on task requests (negotiation thread). On the recipient side
  -- they're left when responding "조정/거부 with explanation"; the same
  -- comment is replicated to the sender's matching outbound row via the
  -- /api/team/task-response-in cross-peer endpoint so both sides see it.
  CREATE TABLE IF NOT EXISTS task_request_comments (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    task_request_id INTEGER NOT NULL,
    author          TEXT NOT NULL,
    body            TEXT NOT NULL,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (task_request_id) REFERENCES task_requests(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_task_request_comments_request ON task_request_comments(task_request_id);

  -- Sprint review tables — created by the migration block below (not here)
  -- so that databases left over from an earlier prototype schema can be
  -- safely dropped + recreated. SQLite cannot ALTER a primary key in place.

  CREATE TABLE IF NOT EXISTS schema_migrations (
    name        TEXT PRIMARY KEY,
    applied_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

  // Keep reports without a schedule, including their attachments and comments.
  // Record the legacy marker so older clients won't reset the restored reports.
  db.exec("INSERT OR IGNORE INTO schema_migrations(name) VALUES('reports_schedule_link_v1')");

  // Migration: drop the CHECK constraint on schedules.status (the original DDL
  // hardcoded 4 values: pending/in_progress/done/blocked). Validation now lives
  // in src/routes/schedules.js so we can add new statuses (예: not_started)
  // without DDL churn. SQLite can't ALTER a CHECK in place — recreate the table.
  try {
    const row = db
      .prepare(
        `SELECT sql FROM sqlite_master WHERE type='table' AND name='schedules'`
      )
      .get();
    if (
      row &&
      row.sql &&
      row.sql.includes("CHECK (status IN ('pending','in_progress','done','blocked'))")
    ) {
      console.log('[db] migrating schedules: dropping status CHECK constraint');
      db.transaction(() => {
        db.exec(`
        CREATE TABLE schedules_new (
          id             INTEGER PRIMARY KEY AUTOINCREMENT,
          category_id    INTEGER NOT NULL,
          title          TEXT NOT NULL,
          description    TEXT,
          planned_start  TEXT NOT NULL,
          planned_end    TEXT NOT NULL,
          actual_start   TEXT,
          actual_end     TEXT,
          status         TEXT NOT NULL DEFAULT 'pending',
          created_at     TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
        );
        INSERT INTO schedules_new SELECT * FROM schedules;
        DROP TABLE schedules;
        ALTER TABLE schedules_new RENAME TO schedules;
        CREATE INDEX IF NOT EXISTS idx_schedules_category ON schedules(category_id);
      `);
      })();
    }
  } catch (e) {
    console.error('[db] schedules status migration failed:', e.message);
    throw e;
  }

  // Migration: dependencies.link_type — 'copy' 추가 (원본↔사본 관계). 스케줄러는
  // strong/weak 만 보므로 copy 엣지는 일정 계산에 영향을 주지 않고, 간트에서
  // 별도 스타일의 선으로만 표시된다. SQLite 는 CHECK 를 in-place 로 바꿀 수
  // 없어 테이블을 재생성한다.
  try {
    const row = db
      .prepare(
        `SELECT sql FROM sqlite_master WHERE type='table' AND name='dependencies'`
      )
      .get();
    if (
      row &&
      row.sql &&
      row.sql.includes("CHECK (link_type IN ('strong','weak'))")
    ) {
      console.log("[db] migrating dependencies: allowing link_type 'copy'");
      db.transaction(() => {
        db.exec(`
        CREATE TABLE dependencies_new (
          id           INTEGER PRIMARY KEY AUTOINCREMENT,
          pred_type    TEXT NOT NULL CHECK (pred_type IN ('schedule','category')),
          pred_id      INTEGER NOT NULL,
          succ_type    TEXT NOT NULL CHECK (succ_type IN ('schedule','category')),
          succ_id      INTEGER NOT NULL,
          link_type    TEXT NOT NULL CHECK (link_type IN ('strong','weak','copy')),
          on_delay     TEXT NOT NULL DEFAULT 'auto_shift'
                       CHECK (on_delay IN ('auto_shift','warn_only')),
          created_at   TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE (pred_type, pred_id, succ_type, succ_id, link_type)
        );
        INSERT INTO dependencies_new SELECT * FROM dependencies;
        DROP TABLE dependencies;
        ALTER TABLE dependencies_new RENAME TO dependencies;
        CREATE INDEX IF NOT EXISTS idx_deps_pred ON dependencies(pred_type, pred_id);
        CREATE INDEX IF NOT EXISTS idx_deps_succ ON dependencies(succ_type, succ_id);
      `);
      })();
    }
  } catch (e) {
    console.error('[db] dependencies link_type migration failed:', e.message);
    throw e;
  }

  // Migration: schedules.priority — 우선순위 (1~3, nullable). 각 값은 전체
  // 스케줄 중 하나만 가질 수 있고(라우트 계층에서 보장), status 가 done 으로
  // 바뀌면 자동 해제된다. 팀 스냅샷(live)과 아카이브 import 양쪽으로 팀원
  // 화면에도 전파되어 금·은·동 링이 표시된다.
  try {
    const cols = db.prepare(`PRAGMA table_info(schedules)`).all();
    if (cols.length > 0 && !cols.some((c) => c.name === 'priority')) {
      console.log('[db] migrating schedules: adding priority column');
      db.exec(`ALTER TABLE schedules ADD COLUMN priority INTEGER`);
    }
  } catch (e) {
    console.error('[db] schedules priority migration failed:', e.message);
    throw e;
  }

  // Migration: imported_schedules.priority — 아카이브로 보관된 팀원 스케줄도
  // 우선순위를 유지하도록 동일 컬럼 추가.
  try {
    const cols = db.prepare(`PRAGMA table_info(imported_schedules)`).all();
    if (cols.length > 0 && !cols.some((c) => c.name === 'priority')) {
      console.log('[db] migrating imported_schedules: adding priority column');
      db.exec(`ALTER TABLE imported_schedules ADD COLUMN priority INTEGER`);
    }
  } catch (e) {
    console.error('[db] imported_schedules priority migration failed:', e.message);
    throw e;
  }

  // Migration: report_comments.acknowledged — used by the report owner to
  // mark a received comment as read. Defaults to 0 (unread). Existing rows
  // stay 0 so they appear as unread until the user acknowledges them.
  try {
    const cols = db.prepare(`PRAGMA table_info(report_comments)`).all();
    if (cols.length > 0 && !cols.some((c) => c.name === 'acknowledged')) {
      console.log('[db] migrating report_comments: adding acknowledged column');
      db.exec(`ALTER TABLE report_comments ADD COLUMN acknowledged INTEGER NOT NULL DEFAULT 0`);
    }
  } catch (e) {
    console.error('[db] report_comments acknowledged migration failed:', e.message);
    throw e;
  }

  // Migration: task_request_comments.proposed_deadline — recipient may suggest
  // a new deadline alongside an adjust/reject comment; sender's "다시 요청"
  // modal can offer a one-click 수락 to copy it into the new request's
  // deadline field. Nullable.
  try {
    const cols = db.prepare(`PRAGMA table_info(task_request_comments)`).all();
    if (cols.length > 0 && !cols.some((c) => c.name === 'proposed_deadline')) {
      console.log('[db] migrating task_request_comments: adding proposed_deadline column');
      db.exec(`ALTER TABLE task_request_comments ADD COLUMN proposed_deadline TEXT`);
    }
  } catch (e) {
    console.error('[db] task_request_comments proposed_deadline migration failed:', e.message);
    throw e;
  }

  // Migration: task_requests.schedule_id — recipient may convert an accepted
  // inbound request into a schedule on their own planner. Nullable; once set,
  // the linked schedule can be re-edited via the same UI.
  try {
    const cols = db.prepare(`PRAGMA table_info(task_requests)`).all();
    if (cols.length > 0 && !cols.some((c) => c.name === 'schedule_id')) {
      console.log('[db] migrating task_requests: adding schedule_id column');
      db.exec(`ALTER TABLE task_requests ADD COLUMN schedule_id INTEGER`);
    }
  } catch (e) {
    console.error('[db] task_requests schedule_id migration failed:', e.message);
    throw e;
  }

  // Migration: reports.exclude_from_team — per-report flag that excludes the
  // report (and its categories/schedules/attachments/comments) from the snapshot
  // served to peers. 0 = shared (default, preserves prior behavior), 1 = private
  // to the author. Toggling 1 also removes the report from this peer's own
  // sprint_group_members (handled at the route layer).
  try {
    const cols = db.prepare(`PRAGMA table_info(reports)`).all();
    if (cols.length > 0 && !cols.some((c) => c.name === 'exclude_from_team')) {
      console.log('[db] migrating reports: adding exclude_from_team column');
      db.exec(`ALTER TABLE reports ADD COLUMN exclude_from_team INTEGER NOT NULL DEFAULT 0`);
    }
  } catch (e) {
    console.error('[db] reports exclude_from_team migration failed:', e.message);
    throw e;
  }

  // Migration: categories.hide_from_all_gantt — per-category flag that hides
  // schedules of that category from 「전체 간트/리포트」 when no search/owner
  // filter is active. Useful for personal/admin categories the team doesn't need
  // to see. 0 = visible (default), 1 = hidden in default view. Synced via
  // existing snapshot mechanism so other peers respect the flag too.
  try {
    const cols = db.prepare(`PRAGMA table_info(categories)`).all();
    if (cols.length > 0 && !cols.some((c) => c.name === 'hide_from_all_gantt')) {
      console.log('[db] migrating categories: adding hide_from_all_gantt column');
      db.exec(`ALTER TABLE categories ADD COLUMN hide_from_all_gantt INTEGER NOT NULL DEFAULT 0`);
    }
  } catch (e) {
    console.error('[db] categories hide_from_all_gantt migration failed:', e.message);
    throw e;
  }

  // Migration: categories.updated_at — needed for sync fingerprint. Without it
  // hide_from_all_gantt (and other in-place edits) don't change MAX(created_at)
  // so peers' version check wouldn't detect the change.
  //
  // SQLite ALTER ADD COLUMN 은 non-constant default (datetime('now')) 를 못 받음
  // → 빈 문자열로 추가 후, 기존 row 는 created_at 값으로 backfill (= 만들어진
  // 시점을 마지막 수정 시점으로 간주). 신규 row 는 routes/categories.js 가
  // INSERT 시 datetime('now') 명시.
  try {
    const cols = db.prepare(`PRAGMA table_info(categories)`).all();
    if (cols.length > 0 && !cols.some((c) => c.name === 'updated_at')) {
      console.log('[db] migrating categories: adding updated_at column');
      db.exec(`ALTER TABLE categories ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''`);
      db.exec(`UPDATE categories SET updated_at = created_at WHERE updated_at = ''`);
    }
  } catch (e) {
    console.error('[db] categories updated_at migration failed:', e.message);
    throw e;
  }

  // Sprint review tables — replicated across all team peers. Each peer's DB
  // holds: own groups (creator = '') AND cached copies of every other peer's
  // groups (creator = peer's display name). The composite PK (creator, id)
  // keeps locally-generated ids globally unique. Per-creator name uniqueness
  // only — different peers may each have a "Sprint 12".
  //
  // Never discard prototype sprint data to force a schema match.
  try {
    const groupCols = db.prepare(`PRAGMA table_info(sprint_groups)`).all();
    const hasCreator = groupCols.some((c) => c.name === 'creator');
    if (groupCols.length > 0 && !hasCreator) {
      throw Error('이전 실험용 스프린트 형식입니다. 원본을 보존하고 변환을 중단합니다.');
    }
    db.exec(`
    CREATE TABLE IF NOT EXISTS sprint_groups (
      creator     TEXT NOT NULL DEFAULT '',
      id          INTEGER NOT NULL,
      name        TEXT NOT NULL,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (creator, id),
      UNIQUE (creator, name)
    );
    CREATE INDEX IF NOT EXISTS idx_sprint_groups_creator ON sprint_groups(creator);

    CREATE TABLE IF NOT EXISTS sprint_group_members (
      group_creator       TEXT NOT NULL DEFAULT '',
      group_id            INTEGER NOT NULL,
      report_id           INTEGER NOT NULL,
      report_owner        TEXT NOT NULL DEFAULT '',
      snapshot_date       TEXT NOT NULL DEFAULT '',
      snapshot_body       TEXT NOT NULL DEFAULT '',
      snapshot_updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (group_creator, group_id, report_owner, report_id),
      FOREIGN KEY (group_creator, group_id)
        REFERENCES sprint_groups(creator, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_sprint_group_members_group
      ON sprint_group_members(group_creator, group_id);
    CREATE INDEX IF NOT EXISTS idx_sprint_group_members_report
      ON sprint_group_members(report_owner, report_id);
  `);
  } catch (e) {
    console.error('[db] sprint_groups migration failed:', e.message);
    throw e;
  }

  // Imported peer archive tables — mirror the live data tables but per-owner.
  // When a teammate leaves the project, the coordinator imports a ZIP of that
  // peer's full data into these tables. Rows here are read-only from the UI;
  // mutating routes refuse to touch them (see route guards). Each (owner, id)
  // composite PK preserves the peer's local ids so internal FKs (category ↔
  // schedule, schedule ↔ report) remain intact across the import.
  try {
    db.exec(`
    CREATE TABLE IF NOT EXISTS imported_categories (
      owner       TEXT NOT NULL,
      id          INTEGER NOT NULL,
      name        TEXT NOT NULL,
      description TEXT,
      color       TEXT,
      created_at  TEXT NOT NULL,
      PRIMARY KEY (owner, id)
    );
    CREATE INDEX IF NOT EXISTS idx_imported_categories_owner ON imported_categories(owner);

    CREATE TABLE IF NOT EXISTS imported_schedules (
      owner          TEXT NOT NULL,
      id             INTEGER NOT NULL,
      category_id    INTEGER NOT NULL,
      title          TEXT NOT NULL,
      description    TEXT,
      planned_start  TEXT NOT NULL,
      planned_end    TEXT NOT NULL,
      actual_start   TEXT,
      actual_end     TEXT,
      status         TEXT NOT NULL DEFAULT 'pending',
      priority       INTEGER,
      created_at     TEXT NOT NULL,
      updated_at     TEXT NOT NULL,
      PRIMARY KEY (owner, id)
    );
    CREATE INDEX IF NOT EXISTS idx_imported_schedules_owner ON imported_schedules(owner);
    CREATE INDEX IF NOT EXISTS idx_imported_schedules_category ON imported_schedules(owner, category_id);

    CREATE TABLE IF NOT EXISTS imported_dependencies (
      owner        TEXT NOT NULL,
      id           INTEGER NOT NULL,
      pred_type    TEXT NOT NULL,
      pred_id      INTEGER NOT NULL,
      succ_type    TEXT NOT NULL,
      succ_id      INTEGER NOT NULL,
      link_type    TEXT NOT NULL,
      on_delay     TEXT NOT NULL,
      created_at   TEXT NOT NULL,
      PRIMARY KEY (owner, id)
    );
    CREATE INDEX IF NOT EXISTS idx_imported_deps_owner ON imported_dependencies(owner);

    CREATE TABLE IF NOT EXISTS imported_reports (
      owner        TEXT NOT NULL,
      id           INTEGER NOT NULL,
      report_date  TEXT NOT NULL,
      body         TEXT NOT NULL DEFAULT '',
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL,
      PRIMARY KEY (owner, id)
    );
    CREATE INDEX IF NOT EXISTS idx_imported_reports_owner ON imported_reports(owner);

    CREATE TABLE IF NOT EXISTS imported_report_categories (
      owner       TEXT NOT NULL,
      report_id   INTEGER NOT NULL,
      category_id INTEGER NOT NULL,
      PRIMARY KEY (owner, report_id, category_id)
    );

    CREATE TABLE IF NOT EXISTS imported_report_schedules (
      owner       TEXT NOT NULL,
      report_id   INTEGER NOT NULL,
      schedule_id INTEGER NOT NULL,
      PRIMARY KEY (owner, report_id, schedule_id)
    );

    CREATE TABLE IF NOT EXISTS imported_attachments (
      owner         TEXT NOT NULL,
      id            INTEGER NOT NULL,
      report_id     INTEGER NOT NULL,
      kind          TEXT NOT NULL,
      path          TEXT NOT NULL,
      display_name  TEXT NOT NULL,
      size_bytes    INTEGER,
      created_at    TEXT NOT NULL,
      PRIMARY KEY (owner, id)
    );
    CREATE INDEX IF NOT EXISTS idx_imported_attachments_report
      ON imported_attachments(owner, report_id);

    CREATE TABLE IF NOT EXISTS imported_report_comments (
      owner        TEXT NOT NULL,
      id           INTEGER NOT NULL,
      report_id    INTEGER NOT NULL,
      author       TEXT NOT NULL,
      body         TEXT NOT NULL,
      created_at   TEXT NOT NULL,
      acknowledged INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (owner, id)
    );
    CREATE INDEX IF NOT EXISTS idx_imported_report_comments_report
      ON imported_report_comments(owner, report_id);

    CREATE TABLE IF NOT EXISTS imported_peers (
      owner          TEXT PRIMARY KEY,
      imported_at    TEXT NOT NULL,
      source_version TEXT,
      source_host    TEXT
    );
  `);
  } catch (e) {
    console.error('[db] imported_* migration failed:', e.message);
    throw e;
  }

  // 공동작업 링크 — Teams 채팅 등에서 공유된 링크를 설명과 함께 보관하는 개인용
  // 목록. 팀 스냅샷/아카이브에는 포함하지 않는다 (본인 PC 에만 저장).
  // hidden = 1 은 「숨김」(소프트 숨김) — 목록 기본 보기에서만 빠지고 행은 유지.
  try {
    db.exec(`
    CREATE TABLE IF NOT EXISTS collab_links (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      url          TEXT NOT NULL,
      title        TEXT NOT NULL DEFAULT '',
      description  TEXT NOT NULL DEFAULT '',
      category_id  INTEGER,
      tag          TEXT NOT NULL DEFAULT '',
      hidden       INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_collab_links_hidden ON collab_links(hidden);
  `);
  } catch (e) {
    console.error('[db] collab_links migration failed:', e.message);
    throw e;
  }

  // Migration: 첨부파일 display_name 의 mojibake 일괄 교정. multer/busboy 가
  // Content-Disposition 의 filename 을 latin1 으로 디코드해서 한글 UTF-8 바이트
  // 가 깨진 상태로 DB 에 저장된 케이스가 있다. 이번 부팅에 한 번만 실행되어
  // 깨진 행만 골라 복구. schema_migrations 마커로 idempotent 보장.
  //
  // 안전장치:
  //  1. 이미 한글·CJK 가 들어 있으면 손대지 않음 (정상으로 간주)
  //  2. latin1→UTF-8 재해독 결과에 replacement char (U+FFFD) 가 있으면 폐기
  //  3. 재해독 결과가 한글·CJK 를 포함할 때만 채택 (mojibake → 한글 복원 케이스)
  //  4. 위 조건 모두 통과한 행만 UPDATE
  try {
    const already = db
      .prepare(`SELECT 1 FROM schema_migrations WHERE name = ?`)
      .get('fix_attachments_mojibake_v1');
    if (!already) {
      const hasCjk = (s) => /[가-힯一-鿿぀-ヿ]/.test(s);
      const hasLatin1Ext = (s) => /[-ÿ]/.test(s);
      function tryFixMojibake(s) {
        if (typeof s !== 'string' || !s) return null;
        if (hasCjk(s)) return null;            // 이미 정상
        if (!hasLatin1Ext(s)) return null;     // 깨질 여지 없는 ASCII
        try {
          const decoded = Buffer.from(s, 'latin1').toString('utf8');
          if (decoded.includes('�')) return null;  // 잘못된 변환
          if (!hasCjk(decoded)) return null;            // 한글 복원 아님 — 손대지 않음
          return decoded;
        } catch { return null; }
      }
      const rows = db.prepare(`SELECT id, display_name FROM attachments`).all();
      const upd = db.prepare(`UPDATE attachments SET display_name = ? WHERE id = ?`);
      let fixed = 0;
      db.transaction(() => {
        for (const r of rows) {
          const candidate = tryFixMojibake(r.display_name);
          if (candidate && candidate !== r.display_name) {
            upd.run(candidate, r.id);
            fixed += 1;
          }
        }
        db.prepare(`INSERT INTO schema_migrations (name) VALUES (?)`)
          .run('fix_attachments_mojibake_v1');
      })();
      if (fixed > 0) console.log(`[db] fix_attachments_mojibake_v1: ${fixed}개 행 복구`);
    }
  } catch (e) {
    console.error('[db] fix_attachments_mojibake_v1 migration failed:', e.message);
    throw e;
  }

  // Atomically invalidate snapshots even for same-second edits and child rows.
  // Replicated groups are caches and must not cause peer-to-peer update loops.
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS sync_revision (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), epoch TEXT NOT NULL, revision INTEGER NOT NULL
  );
  INSERT OR IGNORE INTO sync_revision VALUES(1, hex(randomblob(16)), 0);`);
    for (const table of ['categories', 'schedules', 'dependencies', 'reports',
      'report_categories', 'report_schedules', 'attachments', 'report_comments',
      'sprint_groups', 'sprint_group_members']) {
      const owner = { sprint_groups: 'creator', sprint_group_members: 'group_creator' }[table];
      for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
        const refs = op === 'UPDATE' ? ['OLD', 'NEW'] : [op === 'DELETE' ? 'OLD' : 'NEW'];
        const when = owner ? 'WHEN ' + refs.map(ref => `${ref}.${owner} = ''`).join(' OR ') : '';
        db.exec(`CREATE TRIGGER IF NOT EXISTS revision_${table}_${op}
        AFTER ${op} ON ${table} ${when} BEGIN
          UPDATE sync_revision SET revision = revision + 1 WHERE singleton = 1;
        END;`);
      }
    }
  })();
  // Existing schedules use start-to-start with no delay. Keep the same
  // defaults for older peer archives that lack timing information.
  db.transaction(() => {
    for (const table of ['dependencies', 'imported_dependencies']) {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
      if (!columns.includes('relation')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN relation TEXT NOT NULL DEFAULT 'SS'
        CHECK(relation IN ('SS','FS','FF'))`);
      }
      if (!columns.includes('lag_days')) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN lag_days INTEGER NOT NULL DEFAULT 0
        CHECK(lag_days BETWEEN 0 AND 3650)`);
      }
    }
  })();
  db.exec(`CREATE TABLE IF NOT EXISTS work_info (
  schedule_id INTEGER PRIMARY KEY REFERENCES schedules(id) ON DELETE CASCADE,
  person TEXT NOT NULL, hours REAL NOT NULL, target TEXT, milestone INTEGER NOT NULL DEFAULT 0
);`);
  db.exec(`CREATE TABLE IF NOT EXISTS work_users(name TEXT PRIMARY KEY,role TEXT NOT NULL,salt TEXT NOT NULL,hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS work_trash(id INTEGER PRIMARY KEY,kind TEXT,label TEXT,payload TEXT,created TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS trash_originals(
  item INTEGER REFERENCES work_trash(id) ON DELETE CASCADE,
  attachment INTEGER NOT NULL, content BLOB NOT NULL, PRIMARY KEY(item,attachment)
);
CREATE TABLE IF NOT EXISTS peer_journal(name TEXT PRIMARY KEY,endpoint TEXT,version TEXT,data TEXT,updated TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS work_docs(id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT,title TEXT,data TEXT,created TEXT DEFAULT CURRENT_TIMESTAMP);`);
  db.exec(`CREATE TABLE IF NOT EXISTS work_links(
 source TEXT NOT NULL, external TEXT NOT NULL, schedule_id INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
 PRIMARY KEY(source,external),UNIQUE(source,schedule_id));`);
  require('./scheduleTracking').install(db);
  require('./work/journal').install(db);
  require('./projects/schema')(db);
}
