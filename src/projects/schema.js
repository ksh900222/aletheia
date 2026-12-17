module.exports = function installProjects(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS projects(
 id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT UNIQUE NOT NULL, name TEXT NOT NULL UNIQUE, alias TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS viewer_projects(
 account TEXT NOT NULL REFERENCES work_users(name) ON DELETE CASCADE,
 project INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 PRIMARY KEY(account,project));
CREATE TABLE IF NOT EXISTS project_originals(attachment INTEGER PRIMARY KEY,content BLOB NOT NULL);
CREATE TRIGGER IF NOT EXISTS clear_report_original AFTER DELETE ON attachments
 BEGIN DELETE FROM project_originals WHERE attachment=OLD.id; END;
CREATE TRIGGER IF NOT EXISTS clear_request_original AFTER DELETE ON task_request_attachments
 BEGIN DELETE FROM project_originals WHERE attachment=-OLD.id; END;
CREATE TABLE IF NOT EXISTS project_freezes(
 project INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE RESTRICT,
 captured TEXT NOT NULL, snapshot TEXT NOT NULL, overview TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS project_freeze_files(
 project INTEGER NOT NULL REFERENCES project_freezes(project), attachment INTEGER NOT NULL,
 content BLOB NOT NULL, PRIMARY KEY(project,attachment));
CREATE TABLE IF NOT EXISTS project_tasks(
 project INTEGER REFERENCES projects ON DELETE CASCADE, schedule INTEGER REFERENCES schedules ON DELETE CASCADE,
 PRIMARY KEY(project,schedule));
CREATE TABLE IF NOT EXISTS project_sources(
 id INTEGER PRIMARY KEY AUTOINCREMENT,project INTEGER NOT NULL REFERENCES projects ON DELETE CASCADE,
 uid TEXT NOT NULL,alias TEXT NOT NULL,code TEXT NOT NULL,cache TEXT NOT NULL,updated INTEGER NOT NULL,
 UNIQUE(project,uid));
CREATE TABLE IF NOT EXISTS project_edges(
 id INTEGER PRIMARY KEY AUTOINCREMENT,peer INTEGER NOT NULL REFERENCES project_sources ON DELETE CASCADE,
 remote INTEGER NOT NULL,local INTEGER NOT NULL REFERENCES schedules ON DELETE CASCADE,
 relation TEXT NOT NULL,lag_days INTEGER NOT NULL,kept TEXT, UNIQUE(peer,remote,local));
CREATE TABLE IF NOT EXISTS devices(
 id TEXT PRIMARY KEY, public_key TEXT UNIQUE NOT NULL, ip TEXT NOT NULL, label TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('incoming','waiting','approved')), expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS device_shares(
 id TEXT PRIMARY KEY, project INTEGER NOT NULL REFERENCES projects ON DELETE CASCADE,
 device TEXT NOT NULL REFERENCES devices ON DELETE CASCADE, title TEXT NOT NULL, UNIQUE(project,device));
-- Existing grants were approved for summary schedules only.
CREATE TABLE IF NOT EXISTS project_collaboration(
 grant_id TEXT PRIMARY KEY REFERENCES device_shares(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS project_comment_auth(
 comment INTEGER PRIMARY KEY REFERENCES report_comments(id) ON DELETE CASCADE,
 uid TEXT NOT NULL, device TEXT NOT NULL);
-- Deleting a schedule also drops its report links. Don't let that turn a
-- previously private or mixed report into a public stand-alone report.
CREATE TRIGGER IF NOT EXISTS retain_legacy_report_privacy BEFORE DELETE ON schedules BEGIN
 UPDATE reports SET exclude_from_team=1 WHERE id IN (
   SELECT rs.report_id FROM report_schedules rs
   WHERE rs.schedule_id=OLD.id
     AND EXISTS(SELECT 1 FROM report_categories WHERE report_id=rs.report_id)
     AND NOT EXISTS(SELECT 1 FROM local_reports WHERE item=rs.report_id)
     AND NOT EXISTS(SELECT 1 FROM report_schedules WHERE report_id=rs.report_id AND schedule_id<>OLD.id)
 );
END;
CREATE TRIGGER IF NOT EXISTS retain_report_privacy BEFORE DELETE ON schedules BEGIN
 UPDATE reports SET exclude_from_team=1
 WHERE exclude_from_team=0 AND id IN (
   SELECT rs.report_id FROM report_schedules rs
   WHERE rs.schedule_id=OLD.id AND EXISTS(
     SELECT 1 FROM (
       SELECT project FROM local_reports WHERE item=rs.report_id
       UNION SELECT t.project FROM report_schedules r JOIN project_tasks t ON t.schedule=r.schedule_id
       WHERE r.report_id=rs.report_id AND NOT EXISTS(SELECT 1 FROM local_reports WHERE item=rs.report_id)
     ) p WHERE NOT EXISTS(SELECT 1 FROM project_tasks WHERE project=p.project AND schedule=OLD.id)
   )
 );
END;
CREATE TRIGGER IF NOT EXISTS share_created AFTER INSERT ON device_shares
 BEGIN UPDATE projects SET rev=rev+1 WHERE id=NEW.project; END;
CREATE TRIGGER IF NOT EXISTS share_removed AFTER DELETE ON device_shares
 BEGIN UPDATE projects SET rev=rev+1 WHERE id=OLD.project; END;
-- Retire bearer credentials. Preserve local snapshots and advisory links.
DROP TABLE IF EXISTS project_grants;
UPDATE project_sources SET code='' WHERE code LIKE 'AL1:%';`);
  for (const table of ['categories', 'schedules', 'reports', 'collab_links'])
    db.exec(`CREATE TABLE IF NOT EXISTS local_${table}(
 item INTEGER NOT NULL REFERENCES ${table}(id) ON DELETE CASCADE,
 project INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 PRIMARY KEY(item,project))`);
  // A report may have legacy links that its primary Home assignment hides.
  // UNION collapses repeated links and counts unassigned items as one scope.
  db.exec(`CREATE TEMP VIEW IF NOT EXISTS report_project_refs AS
    SELECT item report_id, project FROM local_reports
    UNION SELECT r.report_id, t.project FROM report_schedules r
      LEFT JOIN (SELECT schedule item, project FROM project_tasks
                 UNION SELECT item, project FROM local_schedules) t ON t.item=r.schedule_id
    UNION SELECT r.report_id, c.project FROM report_categories r
      LEFT JOIN local_categories c ON c.item=r.category_id;
    CREATE TEMP VIEW IF NOT EXISTS mixed_project_reports AS
      SELECT report_id FROM report_project_refs GROUP BY report_id HAVING COUNT(*) > 1;`);
  // A cascade can leave only one project. Do not thereby publish its content.
  for (const [table, key] of [['categories', 'category_id'], ['schedules', 'schedule_id']]) {
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS protect_mixed_${table}
      BEFORE DELETE ON main.${table} BEGIN
        UPDATE reports SET exclude_from_team=1, updated_at=datetime('now')
        WHERE exclude_from_team=0 AND id IN (SELECT report_id FROM report_${table} WHERE ${key}=OLD.id)
          AND id IN (SELECT report_id FROM mixed_project_reports);
      END;`);
  }
  // Removing the last outside tag must not automatically publish a mixed
  // category-only report. A deliberate edit can opt it back in later.
  db.exec(`CREATE TRIGGER IF NOT EXISTS retain_category_report_privacy
    BEFORE DELETE ON categories BEGIN
      UPDATE reports SET exclude_from_team=1, updated_at=datetime('now')
      WHERE exclude_from_team=0 AND id IN (
        SELECT a.report_id FROM report_categories a
        JOIN report_categories b ON b.report_id=a.report_id AND b.category_id<>a.category_id
        LEFT JOIN local_categories x ON x.item=a.category_id
        LEFT JOIN local_categories y ON y.item=b.category_id
        WHERE a.category_id=OLD.id AND x.project IS NOT y.project
          AND NOT EXISTS(SELECT 1 FROM local_reports WHERE item=a.report_id)
          AND NOT EXISTS(SELECT 1 FROM report_schedules WHERE report_id=a.report_id)
      );
    END;`);
  // Home membership alone never publishes a link. Removing the assignment
  // or hiding the link revokes the opt-in, even if it is made visible later.
  db.exec(`CREATE TABLE IF NOT EXISTS shared_collab_links(
    item INTEGER NOT NULL, project INTEGER NOT NULL, PRIMARY KEY(item,project),
    FOREIGN KEY(item,project) REFERENCES local_collab_links(item,project) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS unshare_hidden_link AFTER UPDATE OF hidden ON collab_links
    WHEN NEW.hidden=1 BEGIN DELETE FROM shared_collab_links WHERE item=NEW.id; END;`);
  // Membership outlives sharing, unsubscribing and loss of the paired device.
  db.exec(`CREATE TABLE IF NOT EXISTS project_roster(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project INTEGER NOT NULL REFERENCES projects ON DELETE CASCADE,
    device TEXT REFERENCES devices(id) ON DELETE SET NULL,
    label TEXT NOT NULL, UNIQUE(project,device));
  CREATE TABLE IF NOT EXISTS project_invitations(
    grant_id TEXT PRIMARY KEY REFERENCES device_shares(id) ON DELETE CASCADE,
    token TEXT UNIQUE NOT NULL);
  CREATE TABLE IF NOT EXISTS project_declines(
    device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    source TEXT NOT NULL, token TEXT NOT NULL, PRIMARY KEY(device,source));
  CREATE TABLE IF NOT EXISTS declined_requests(
    grant_id TEXT PRIMARY KEY REFERENCES device_shares(id) ON DELETE CASCADE);
  CREATE TABLE IF NOT EXISTS project_replies(
    grant_id TEXT NOT NULL REFERENCES device_shares(id) ON DELETE CASCADE,
    source INTEGER UNIQUE NOT NULL REFERENCES project_sources ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE, PRIMARY KEY(grant_id,source));`);
  if (!db.pragma('table_info(project_sources)').some((c) => c.name === 'person')) {
    db.exec(`ALTER TABLE project_sources ADD COLUMN person INTEGER REFERENCES project_roster(id) ON DELETE SET NULL;
      INSERT INTO project_roster(project,device,label)
      SELECT a.project,d.id,d.label FROM (
        SELECT project,device FROM device_shares UNION SELECT project,code FROM project_sources
      ) a JOIN devices d ON d.id=a.device WHERE d.state='approved';
      UPDATE project_sources SET person=(SELECT id FROM project_roster r
        WHERE r.project=project_sources.project AND r.device=project_sources.code);`);
    // A retired feed lacks a trustworthy identity. Never merge it by display name.
    const add = db.prepare('INSERT INTO project_roster(project,label) VALUES(?,?)');
    const assign = db.prepare('UPDATE project_sources SET person=? WHERE id=?');
    for (const row of db
      .prepare('SELECT id,project,alias FROM project_sources WHERE person IS NULL')
      .all()) {
      assign.run(add.run(row.project, row.alias).lastInsertRowid, row.id);
    }
  }
  db.exec(`CREATE TRIGGER IF NOT EXISTS roster_share AFTER INSERT ON device_shares BEGIN
    INSERT OR IGNORE INTO project_roster(project,device,label)
      SELECT NEW.project,id,label FROM devices WHERE id=NEW.device AND state='approved';
  END;
  CREATE TRIGGER IF NOT EXISTS roster_receive AFTER INSERT ON project_sources BEGIN
    INSERT OR IGNORE INTO project_roster(project,device,label)
      SELECT NEW.project,id,label FROM devices WHERE id=NEW.code AND state='approved';
    UPDATE project_sources SET person=(SELECT id FROM project_roster WHERE project=NEW.project AND device=NEW.code) WHERE id=NEW.id;
    UPDATE projects SET rev=rev+1 WHERE id=NEW.project;
  END;
  CREATE TRIGGER IF NOT EXISTS roster_unsubscribe AFTER DELETE ON project_sources BEGIN
    UPDATE projects SET rev=rev+1 WHERE id=OLD.project;
  END;
  CREATE TRIGGER IF NOT EXISTS roster_added AFTER INSERT ON project_roster BEGIN
    UPDATE projects SET rev=rev+1 WHERE id=NEW.project;
  END;
  CREATE TRIGGER IF NOT EXISTS roster_removed AFTER DELETE ON project_roster BEGIN
    UPDATE projects SET rev=rev+1 WHERE id=OLD.project;
  END;
  CREATE TRIGGER IF NOT EXISTS roster_unpaired AFTER UPDATE OF device ON project_roster BEGIN
    UPDATE projects SET rev=rev+1 WHERE id=NEW.project;
  END;`);
  // Only a host may introduce members. Its one-use invitation is retained as
  // the membership identity after acceptance. Never infer a team from a name.
  db.exec(`CREATE TABLE IF NOT EXISTS team_hosts(
    grant_id TEXT PRIMARY KEY REFERENCES device_shares(id) ON DELETE CASCADE,
    token TEXT UNIQUE NOT NULL, source INTEGER REFERENCES project_sources ON DELETE CASCADE);
  CREATE TABLE IF NOT EXISTS team_join(
    project INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    token TEXT UNIQUE NOT NULL REFERENCES project_replies(token) ON DELETE CASCADE,
    owned TEXT REFERENCES device_shares(id) ON DELETE CASCADE);
  CREATE TABLE IF NOT EXISTS team_links(
    project INTEGER NOT NULL REFERENCES team_join(project) ON DELETE CASCADE,
    pub TEXT NOT NULL, uid TEXT NOT NULL, device TEXT REFERENCES devices(id) ON DELETE SET NULL,
    person INTEGER REFERENCES project_roster(id) ON DELETE SET NULL,
    grant_id TEXT REFERENCES device_shares(id) ON DELETE SET NULL,
    source INTEGER REFERENCES project_sources(id) ON DELETE SET NULL,
    subscribed INTEGER NOT NULL DEFAULT 0, seen INTEGER NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(project,pub));
  -- Remember only active automatic grants lost through directory removal.
  -- An explicit stop clears team_links.grant_id before the link disappears.
  CREATE TABLE IF NOT EXISTS team_resume(
    person INTEGER PRIMARY KEY REFERENCES project_roster ON DELETE CASCADE,
    uid TEXT NOT NULL, collaboration INTEGER NOT NULL);
  CREATE TRIGGER IF NOT EXISTS remember_team_grant BEFORE DELETE ON team_links
    WHEN OLD.person IS NOT NULL AND OLD.grant_id IS NOT NULL BEGIN
      INSERT OR REPLACE INTO team_resume(person,uid,collaboration)
        SELECT OLD.person,OLD.uid,EXISTS(SELECT 1 FROM project_collaboration WHERE grant_id=OLD.grant_id)
        FROM device_shares WHERE id=OLD.grant_id;
  END;
  CREATE TRIGGER IF NOT EXISTS team_link_removed AFTER DELETE ON team_links BEGIN
    DELETE FROM device_shares WHERE id=OLD.grant_id;
    UPDATE projects SET rev=rev+1 WHERE id=OLD.project;
  END;
  CREATE TRIGGER IF NOT EXISTS team_left AFTER DELETE ON team_join BEGIN
    DELETE FROM device_shares WHERE id=OLD.owned;
    UPDATE projects SET rev=rev+1 WHERE id=OLD.project;
  END;`);
  // Personal replicas are never eligible for project grants or team introductions.
  db.exec(`CREATE TABLE IF NOT EXISTS personal_profile(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), gid TEXT NOT NULL, name TEXT NOT NULL,
    leader TEXT NOT NULL, slot INTEGER NOT NULL, serial INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS personal_devices(
    id TEXT PRIMARY KEY, public_key TEXT NOT NULL UNIQUE, ip TEXT NOT NULL, label TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('incoming','waiting','approved')), expires INTEGER NOT NULL,
    slot INTEGER NOT NULL DEFAULT 0, path TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS personal_members(
    public_key TEXT PRIMARY KEY, slot INTEGER NOT NULL UNIQUE, generation INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS personal_pairings(
    device TEXT PRIMARY KEY REFERENCES personal_devices(id) ON DELETE CASCADE,
    peer TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS personal_machines(
    device TEXT PRIMARY KEY REFERENCES personal_devices(id) ON DELETE CASCADE,
    hostname TEXT NOT NULL, os TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS personal_ids(
    kind TEXT NOT NULL, item INTEGER NOT NULL, ref TEXT NOT NULL,
    PRIMARY KEY(kind,item), UNIQUE(kind,ref));
  CREATE TABLE IF NOT EXISTS personal_notes(
    report INTEGER PRIMARY KEY REFERENCES reports(id) ON DELETE CASCADE, digest TEXT NOT NULL, parts TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS personal_file_hashes(
    name TEXT PRIMARY KEY, digest TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS personal_pending_files(
    name TEXT PRIMARY KEY REFERENCES personal_file_hashes(name) ON DELETE CASCADE,
    size INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS personal_versions(
    entity TEXT PRIMARY KEY, digest TEXT NOT NULL, clock TEXT NOT NULL);`);
  // Local link assignments override category-derived membership. Both migration
  // and the home page use this view to avoid assigning a visible link twice.
  db.exec(`CREATE VIEW IF NOT EXISTS collab_membership AS
    SELECT item, project FROM local_collab_links
    UNION
    SELECT l.id, c.project FROM collab_links l JOIN (
      SELECT item AS category, project FROM local_categories
      UNION SELECT s.category_id, t.project FROM schedules s JOIN local_schedules t ON s.id=t.item
      UNION SELECT s.category_id, t.project FROM schedules s JOIN project_tasks t ON s.id=t.schedule
    ) c ON c.category=l.category_id
    WHERE NOT EXISTS(SELECT 1 FROM local_collab_links m WHERE m.item=l.id)`);
};
