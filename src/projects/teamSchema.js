// The old directory tables are read once by teamMigration. A device, a
// publication and an admission now have independent lifetimes.
module.exports = function installTeam(db) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS team_groups(
    project INTEGER PRIMARY KEY REFERENCES projects ON DELETE CASCADE,
    gid TEXT NOT NULL UNIQUE, seat TEXT NOT NULL, sponsor TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS team_members(
    project INTEGER NOT NULL REFERENCES team_groups(project) ON DELETE CASCADE,
    pub TEXT NOT NULL, uid TEXT NOT NULL, seat TEXT NOT NULL, sponsor TEXT NOT NULL,
    device TEXT REFERENCES devices ON DELETE SET NULL,
    auto_grant TEXT UNIQUE REFERENCES device_shares ON DELETE SET NULL,
    auto_source INTEGER UNIQUE REFERENCES project_sources ON DELETE SET NULL,
    confirmed INTEGER NOT NULL, subscribed INTEGER NOT NULL,
    PRIMARY KEY(project,pub), UNIQUE(project,seat), UNIQUE(project,uid));
  CREATE INDEX IF NOT EXISTS team_by_device ON team_members(device);
  CREATE TABLE IF NOT EXISTS team_legacy(
    grant_id TEXT PRIMARY KEY REFERENCES device_shares ON DELETE CASCADE,
    token TEXT NOT NULL, inviter INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS team_pending(
    grant_id TEXT PRIMARY KEY REFERENCES team_hosts(grant_id) ON DELETE CASCADE);
  CREATE TABLE IF NOT EXISTS team_exits(
    gid TEXT NOT NULL, pub TEXT NOT NULL, seat TEXT NOT NULL, actor TEXT NOT NULL,
    PRIMARY KEY(gid,pub,seat));
  CREATE TABLE IF NOT EXISTS team_notices(
    recipient TEXT NOT NULL, gid TEXT NOT NULL, pub TEXT NOT NULL, seat TEXT NOT NULL,
    PRIMARY KEY(recipient,gid,pub,seat),
    FOREIGN KEY(gid,pub,seat) REFERENCES team_exits ON DELETE CASCADE);
  CREATE TABLE IF NOT EXISTS team_declined(
    person INTEGER PRIMARY KEY REFERENCES project_roster ON DELETE CASCADE);
  CREATE TABLE IF NOT EXISTS team_scopes(
    project INTEGER NOT NULL REFERENCES projects ON DELETE CASCADE, pub TEXT NOT NULL,
    uid TEXT NOT NULL, collaboration INTEGER NOT NULL, PRIMARY KEY(project,pub));
  CREATE TABLE IF NOT EXISTS team_stops(
    project INTEGER NOT NULL REFERENCES projects ON DELETE CASCADE, pub TEXT NOT NULL,
    PRIMARY KEY(project,pub));
  CREATE TRIGGER IF NOT EXISTS team_publication_stopped BEFORE DELETE ON device_shares BEGIN
    INSERT OR IGNORE INTO team_stops(project,pub)
      SELECT OLD.project,public_key FROM devices WHERE id=OLD.device
        AND EXISTS(SELECT 1 FROM projects WHERE id=OLD.project);
  END;
  CREATE TRIGGER IF NOT EXISTS team_publication_started AFTER INSERT ON device_shares BEGIN
    DELETE FROM team_stops WHERE project=NEW.project AND pub=(SELECT public_key FROM devices WHERE id=NEW.device);
  END;
  CREATE TRIGGER IF NOT EXISTS team_member_added AFTER INSERT ON team_members BEGIN
    UPDATE projects SET rev=rev+1 WHERE id=NEW.project;
  END;
  CREATE TRIGGER IF NOT EXISTS team_member_removed AFTER DELETE ON team_members BEGIN
    UPDATE projects SET rev=rev+1 WHERE id=OLD.project;
  END;`);
};
