module.exports = function installProjects(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS projects(
 id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT UNIQUE NOT NULL, name TEXT NOT NULL UNIQUE, alias TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 0);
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
