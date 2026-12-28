// Convert an accepted 0.2.37 star without requiring the old host online.
// All original participants know the host's device key and project uid.
// They can independently reconstruct the same group and admission IDs.
const { createHash } = require('node:crypto');
const hash = (...parts) => createHash('sha256').update(parts.join('/')).digest('hex').slice(0, 32);
module.exports = function migrate(db, keys) {
  if (!db.prepare('SELECT 1 FROM team_join UNION ALL SELECT 1 FROM team_hosts LIMIT 1').get())
    return;
  const me = keys().pub;
  const legacy = db.prepare('INSERT OR IGNORE INTO team_legacy VALUES(?,?,?)');
  const group = db.prepare('INSERT OR IGNORE INTO team_groups VALUES(?,?,?,?)');
  const member = db.prepare('INSERT INTO team_members VALUES(?,?,?,?,?,?,?,?,?,?)');
  function importGroup(project, host, uid, local) {
    const gid = hash('aletheia-team-legacy', host, uid);
    const seat = (pub, source) => hash(gid, pub, source);
    group.run(project, gid, seat(me, local), host === me ? '' : host);
    if (!db.prepare('SELECT 1 FROM team_groups WHERE project=? AND gid=?').get(project, gid))
      throw Error('기존 프로젝트의 팀 식별자가 일치하지 않습니다.');
    return (pub, source, device, grant, feed, confirmed, subscribed) =>
      member.run(
        project,
        pub,
        source,
        seat(pub, source),
        pub === host ? '' : host,
        device,
        grant,
        feed,
        confirmed,
        subscribed
      );
  }
  db.transaction(() => {
    for (const h of db
      .prepare(
        `SELECT h.token,g.project,p.uid,g.device,d.public_key pub,g.id,s.uid remote,h.source
      FROM team_hosts h JOIN device_shares g ON g.id=h.grant_id JOIN projects p ON p.id=g.project
      JOIN devices d ON d.id=g.device LEFT JOIN project_sources s ON s.id=h.source AND s.code=g.device
      WHERE h.source IS NOT NULL OR NOT EXISTS(SELECT 1 FROM team_groups WHERE project=g.project)`
      )
      .all()) {
      const add = importGroup(h.project, me, h.uid, h.uid);
      if (h.source && !h.remote) throw Error('기존 팀 연결을 확인하세요.');
      if (h.remote) {
        add(h.pub, h.remote, h.device, h.id, h.source, 1, 1);
        legacy.run(h.id, h.token, 1);
      }
    }
    for (const j of db
      .prepare(
        `SELECT j.*,r.grant_id,p.uid local,g.device,d.public_key pub,s.uid,r.source
      FROM team_join j JOIN project_replies r ON r.token=j.token JOIN device_shares g ON g.id=r.grant_id
      JOIN devices d ON d.id=g.device JOIN project_sources s ON s.id=r.source AND s.code=g.device
      JOIN projects p ON p.id=j.project`
      )
      .all()) {
      const add = importGroup(j.project, j.pub, j.uid, j.local);
      add(j.pub, j.uid, j.device, j.owned, j.source, 1, 1);
      legacy.run(j.grant_id, j.token, 0);
      for (const m of db.prepare('SELECT * FROM team_links WHERE project=?').all(j.project)) {
        add(m.pub, m.uid, m.device, m.grant_id, m.source, m.confirmed, m.subscribed);
        if (!m.grant_id)
          db.prepare('INSERT OR IGNORE INTO team_stops VALUES(?,?)').run(j.project, m.pub);
      }
      // Detach the old cascading triggers before retiring the directory.
      db.prepare('UPDATE team_links SET grant_id=NULL WHERE project=?').run(j.project);
      db.prepare('UPDATE team_join SET owned=NULL WHERE project=?').run(j.project);
      db.prepare('DELETE FROM team_join WHERE project=?').run(j.project);
    }
    db.exec(`DELETE FROM team_hosts WHERE source IS NOT NULL;`);
    if (db.pragma('foreign_key_check').length) throw Error('팀 구성원 변환 후 연결 정보 오류');
  })();
};
