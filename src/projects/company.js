// A portable, single-file SQLite database. Never copy planner.db or credentials.
// Local IDs are meaningful only in combination with their participant number.
const Database = require('better-sqlite3');
const { entries, checksum, fileKey } = require('./capture');
const { check } = require('./model');
const tables = {
  schedules:
    'id category_id title description status planned_start planned_end actual_start actual_end performed_start performed_end',
  categories: 'id name description',
  reports: 'id report_date body',
  comments: 'id report_id author body',
  links: 'id title url description tag',
  groups: 'id name',
  requests: 'id schedule_id sender recipient body status',
  requestComments: 'id task_request_id author body',
  history: 'id schedule_id recorded_at changes',
  decisions: 'id schedule_id title created reason',
  dependencies: 'id pred_type pred_id succ_type succ_id link_type',
  edges: 'id peer remote local relation lag_days',
  report_schedules: 'report_id schedule_id',
  report_categories: 'report_id category_id',
};
function build(file, data, load) {
  check(
    data.format === 'aletheia-project-v2' && data.members.every((m) => m.record),
    '이전 버전 동결본에는 팀원 원본이 없습니다. 열람용 ZIP으로만 받을 수 있습니다.'
  );
  const out = new Database(file);
  try {
    out.exec(`PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON; PRAGMA user_version=1;
      CREATE TABLE project(name TEXT, captured TEXT, format TEXT, snapshot TEXT);
      CREATE TABLE participants(source_id INTEGER PRIMARY KEY, alias TEXT NOT NULL, project_name TEXT NOT NULL, captured TEXT, schedules INTEGER, reports INTEGER, attachments INTEGER);
      CREATE TABLE attachments(source_id INTEGER REFERENCES participants, id INTEGER,report_id INTEGER,task_request_id INTEGER,filename TEXT NOT NULL,size_bytes INTEGER,sha256 TEXT NOT NULL,content BLOB NOT NULL,PRIMARY KEY(source_id,id), CHECK(length(content)=size_bytes));`);
    const insert = {};
    for (const [table, cols] of Object.entries(tables)) {
      const fields = cols.split(' ');
      const types = fields.map((key) => '"' + key + '" ' + (/(^|_)id$/.test(key) ? 'INTEGER' : 'TEXT'));
      out.exec(
        'CREATE TABLE "' +
          table +
          '"(source_id INTEGER REFERENCES participants, ' +
          types.join(',') +
          ',details TEXT NOT NULL, PRIMARY KEY(source_id,' +
          (fields[0] === 'id' ? 'id' : fields.join(',')) +
          '))'
      );
      const stmt = out.prepare(
        'INSERT INTO "' +
          table +
          '" VALUES(' +
          Array(fields.length + 2)
            .fill('?')
            .join(',') +
          ')'
      );
      insert[table] = (source, row) =>
        stmt.run(source, ...fields.map((k) => row[k] ?? null), JSON.stringify(row));
    }
    const participant = out.prepare('INSERT INTO participants VALUES(?,?,?,?,?,?,?)');
    const add = out.prepare('INSERT INTO attachments VALUES(?,?,?,?,?,?,?,?)');
    out.transaction(() => {
      for (const { source, record: r } of entries(data)) {
        participant.run(
          source,
          r.alias,
          r.name,
          r.captured,
          r.schedules.length,
          r.reports.length,
          r.attachments.length
        );
        for (const table of Object.keys(tables)) for (const row of r[table]) insert[table](source, row);
        for (const a of r.attachments) {
          const bytes = load(fileKey(source, a.id));
          const hash = checksum(bytes);
          check(
            bytes.length === a.size && (!a.sha256 || a.sha256 === hash),
            '첨부 원본이 일치하지 않습니다.'
          );
          a.sha256 = hash;
          add.run(
            source,
            a.id,
            a.report_id ?? null,
            a.task_request_id ?? null,
            a.display_name,
            a.size,
            hash,
            bytes
          );
        }
      }
      out
        .prepare('INSERT INTO project VALUES(?,?,?,?)')
        .run(data.name, data.captured, data.format, JSON.stringify(data));
    })();
    check(
      out.pragma('integrity_check', { simple: true }) === 'ok' &&
        !out.pragma('foreign_key_check').length,
      '회사 DB 무결성 검사 실패'
    );
    for (const a of out.prepare('SELECT sha256,content FROM attachments').iterate())
      check(checksum(a.content) === a.sha256, '첨부파일 검사 실패');
  } finally {
    out.close();
  }
}
module.exports = { build };
