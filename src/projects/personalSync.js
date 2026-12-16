const db = require('../db');
const { check } = require('./model');
const fs = require('node:fs');
const path = require('node:path');
const rows = require('./personalRows');
const { hash } = rows;
const folder =
  (db.memory && process.env.ALETHEIA_TEST_UPLOADS) ||
  path.join(require('../storageRoot'), 'uploads');
const block = 1024 * 1024;
const maxFile = 50 * block;
const changes = db.prepare('SELECT total_changes()').pluck();
let cache;
const fileIndex = new Map();
function reset() {
  cache = null;
  fileIndex.clear();
}
function checksum(file) {
  const stat = fs.statSync(file);
  const key = [stat.size, stat.ino, stat.mtimeMs, stat.ctimeMs].join('/');
  if (fileIndex.get(file)?.key === key) return fileIndex.get(file).id;
  check(stat.size <= maxFile, '첨부파일의 크기를 확인하세요.');
  const id = hash(fs.readFileSync(file));
  fileIndex.set(file, { key, id });
  return id;
}
function filename(name) {
  check(
    typeof name === 'string' &&
      name.length <= 255 &&
      !/[\\/:*\x00-\x1f<>?"|]/.test(name) &&
      !/[. ]$/.test(name) &&
      name &&
      !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name),
    '첨부파일 이름을 확인하세요.'
  );
  const file = path.join(folder, name);
  if (fs.existsSync(file))
    check(fs.lstatSync(file).isFile(), '일반 첨부파일만 동기화할 수 있습니다.');
  return file;
}
function uploads(entries) {
  // Inbound task attachments refer to the sender's server, not our uploads folder.
  const names = new Set(),
    outbound = new Set();
  for (const x of entries)
    if (x.row?.direction === 'outbound' && JSON.parse(x.entity)[0] === 'task_requests')
      outbound.add(x.row.id);
  for (const x of entries) {
    if (x.row?.kind !== 'upload') continue;
    const kind = JSON.parse(x.entity)[0];
    if (kind !== 'attachments' && kind !== 'task_request_attachments') continue;
    filename(x.row.path);
    if (kind === 'attachments' || outbound.has(x.row.task_request_id)) names.add(x.row.path);
  }
  return names;
}
function snapshot(p) {
  if (cache?.stamp === changes.get() && cache.gid === p.gid) return cache;
  const entries = db.transaction(() => rows.scan(p.slot))();
  const files = [],
    byHash = new Map();
  for (const name of [...uploads([...entries.values()])].sort()) {
    const file = filename(name);
    check(fs.existsSync(file), '첨부파일을 찾을 수 없습니다.');
    const size = fs.statSync(file).size;
    check(size <= maxFile);
    const id = checksum(file);
    files.push({ name, id, size });
    byHash.set(id, name);
  }
  const data = Buffer.from(
    JSON.stringify({
      entries: [...entries.values()].sort((a, b) => (a.entity < b.entity ? -1 : 1)),
      files,
    })
  );
  cache = { gid: p.gid, stamp: changes.get(), byHash, data, rev: hash(data) };
  return cache;
}
function metadata(p) {
  const { data, rev } = snapshot(p);
  return { rev, size: data.length };
}
function chunk({ rev, part, offset, file }) {
  check(
    cache &&
      cache.rev === rev &&
      Number.isSafeInteger(offset) &&
      offset >= 0 &&
      offset % block === 0
  );
  if (part === 'rows')
    return { data: cache.data.subarray(offset, offset + block).toString('base64') };
  check(part === 'file' && cache.byHash.has(file));
  const fd = fs.openSync(filename(cache.byHash.get(file)), 'r');
  try {
    const buf = Buffer.alloc(block);
    return { data: buf.subarray(0, fs.readSync(fd, buf, 0, block, offset)).toString('base64') };
  } finally {
    fs.closeSync(fd);
  }
}
async function download(request, rev, size, file) {
  check(Number.isSafeInteger(size) && size >= 0 && size <= (file ? maxFile : 512 * block));
  const blocks = [];
  for (let offset = 0; offset < size; offset += block) {
    const { data } = await request({ rev, part: file ? 'file' : 'rows', offset, file });
    const bytes = Buffer.from(data, 'base64');
    check(bytes.length === Math.min(size - offset, block));
    blocks.push(bytes);
  }
  const data = Buffer.concat(blocks);
  check(hash(data) === (file || rev), '전송 중 자료가 변경되어 다시 시도합니다.');
  return data;
}
function describe(row) {
  if (!row) return '삭제됨';
  const fields = {
    title: '제목',
    body: '내용',
    planned_start: '시작일',
    planned_end: '종료일',
    updated_at: '수정 시각',
    description: '설명',
    report_date: '업무일',
    name: '이름',
    status: '상태',
    priority: '우선순위',
    created_at: '작성 시각',
    color: '색상',
  };
  const text = Object.entries(row)
    .filter(
      ([k, v]) =>
        v !== null && !['id', 'uid', 'content', 'snapshot', 'overview', 'rev', 'parts'].includes(k)
    )
    .map(([k, v]) => (fields[k] || k) + ' ' + v)
    .join(' · ');
  return text.slice(0, 700);
}
const labels = {
  projects: '프로젝트',
  schedules: '일정',
  categories: '카테고리',
  reports: '리포트',
  report_comments: '댓글',
  dependencies: '일정 연결',
  collab_links: '공동작업',
  attachments: '첨부파일',
};
function choose(
  conflicts,
  answers,
  title,
  token,
  local,
  remote,
  opts = ['이 PC 자료 유지', '상대 PC 자료 사용']
) {
  token = hash(JSON.stringify(token));
  const options = opts.map((label, i) => ({ label, value: ['local', 'remote'][i] }));
  if (!options.some((x) => x.value === answers?.[token]))
    conflicts.push({ title, token, local, remote, options });
  return answers?.[token];
}
// Equal numeric IDs alone never establish that two pre-existing records are
// copies. A shared project UID is evidence that a DB was copied earlier.
function bootstrap(remote, ids, p, conflicts, answers) {
  const projects = db.prepare('SELECT * FROM projects').all();
  const copies = remote.filter((x) => x.row && JSON.parse(x.entity)[0] === 'projects');
  const cloned = copies.some((x) => projects.some((l) => l.uid === x.row.uid));
  for (const x of copies) {
    const r = x.row;
    let match = projects.find((l) => l.uid === r.uid);
    if (!match) {
      const namesake = projects.find((l) => l.name === r.name);
      if (!namesake) continue;
      const answer = choose(
        conflicts,
        answers,
        '같은 이름의 프로젝트 · ' + r.name,
        [namesake, x],
        '이 PC · ' + namesake.name,
        '발급 PC · ' + r.name,
        ['별도 프로젝트로 유지', '한 프로젝트로 합치기']
      );
      if (!answer) continue;
      if (answer === 'local') {
        let n = 1,
          name;
        do {
          name = r.name.slice(0, 32) + ' (PC ' + p.slot + '-' + n++ + ')';
        } while (projects.some((l) => l.name === name) || copies.some((y) => y.row.name === name));
        db.prepare('UPDATE projects SET name=?,rev=rev+1 WHERE id=?').run(name, namesake.id);
        namesake.name = name;
        continue;
      }
      check(
        !db.prepare('SELECT 1 FROM project_freezes WHERE project=?').get(namesake.id) &&
          !remote.some(
            (y) => y.row?.project === r.id && JSON.parse(y.entity)[0] === 'project_freezes'
          ),
        '동결한 프로젝트는 별도로 유지하세요.'
      );
      db.prepare('UPDATE projects SET uid=? WHERE id=?').run(r.uid, namesake.id);
      match = namesake;
    }
    if (match) ids.bind('projects', match.id, r.id);
  }
  if (!cloned) return;
  for (const x of remote) {
    const [t] = JSON.parse(x.entity);
    if (
      ![
        'categories',
        'schedules',
        'reports',
        'attachments',
        'collab_links',
        'report_comments',
        'dependencies',
        'task_requests',
        'task_request_attachments',
        'task_request_comments',
        'schedule_history',
        'work_docs',
      ].includes(t) ||
      !x.row
    )
      continue;
    const [origin, n] = x.row.id.split(':');
    if (origin !== '0') continue;
    const local = db.prepare('SELECT * FROM ' + t + ' WHERE id=?').get(Number(n));
    const date =
      t === 'schedule_history' ? 'recorded_at' : t === 'work_docs' ? 'created' : 'created_at';
    if (local && local[date] === x.row[date]) ids.bind(t, local.id, x.row.id);
  }
}
function dominates(a, b) {
  return Object.keys(b).every((k) => (a[k] || 0) >= b[k]);
}
function mergeClock(a, b) {
  const result = { ...a };
  for (const [k, v] of Object.entries(b)) result[k] = Math.max(result[k] || 0, v);
  return result;
}
// The entity identity has already matched. Compare every business field,
// including links and null values, never just a title or local row number.
// Keep full row digests on the wire so older peers still validate the data.
function reconcile(kind, a, b, firstPair) {
  if (!a || !b) return;
  if (kind === 'reports') {
    if (!firstPair || a.body === b.body) return require('./personalReports').merge(a, b);
    return;
  }
  if (kind !== 'schedules') return;
  if (
    Object.keys(a).some((key) => key !== 'updated_at' && key !== 'created_at' && a[key] !== b[key])
  )
    return;
  return {
    ...a,
    created_at: a.created_at < b.created_at ? a.created_at : b.created_at,
    updated_at: a.updated_at < b.updated_at ? a.updated_at : b.updated_at,
  };
}
function merge(p, entries, { initial, resume, answers }) {
  const ids = rows.mapping(p.slot),
    conflicts = [];
  if (initial && !resume) {
    bootstrap(entries, ids, p, conflicts, answers);
    if (conflicts.length) return conflicts;
  }
  if (initial)
    db.prepare('UPDATE projects SET alias=?,rev=rev+1 WHERE alias<>?').run(p.name, p.name);
  const current = rows.scan(p.slot, ids),
    incoming = [];
  for (const x of entries) {
    const local = current.get(x.entity);
    if (local && dominates(local.clock, x.clock)) continue;
    let next = x;
    if (local && !dominates(x.clock, local.clock)) {
      const clock = mergeClock(local.clock, x.clock);
      if (x.digest !== local.digest) {
        const t = JSON.parse(x.entity)[0];
        const combined = reconcile(t, local.row, x.row, initial && !resume);
        if (combined) {
          next = { ...x, row: combined, digest: rows.digest(combined) };
        } else {
          const decision = choose(
            conflicts,
            answers,
            labels[t] || t,
            [local.entity, local.digest, local.clock, x.digest, x.clock],
            describe(local.row),
            describe(x.row)
          );
          if (!decision) continue;
          clock[p.slot] = (clock[p.slot] || 0) + 1;
          if (decision === 'local') next = local;
        }
      }
      next = { ...next, clock };
    }
    current.set(x.entity, next);
    if (local?.digest === next.digest) rows.save(next);
    else incoming.push(next);
  }
  if (conflicts.length) return conflicts;
  rows.apply(incoming, ids, p);
  // SQLite cascades must never silently discard a separate offline edit.
  const actual = rows.scan(p.slot, ids);
  for (const [key, x] of current)
    check(
      actual.get(key)?.digest === x.digest,
      '삭제와 연결된 자료 변경이 겹쳐 동기화를 보류했습니다. 두 PC의 연결된 자료를 확인하세요.'
    );
  return [];
}
async function receive(p, remote, request, options) {
  const { initial, before, finish } = options;
  if (!initial && snapshot(p).rev === remote.rev) {
    db.transaction(finish)();
    return;
  }
  const payload = await download(request, remote.rev, remote.size);
  const { entries, files } = JSON.parse(payload);
  check(Array.isArray(entries) && Array.isArray(files));
  for (const x of entries) rows.validate(x);
  check(new Set(entries.map((x) => x.entity)).size === entries.length);
  const names = uploads(entries);
  const staged = [],
    created = [];
  let temp;
  const preview = {};
  function transaction(dry) {
    return db.transaction(() => {
      // A reunion still needs approval, preview and backup, but already has
      // shared IDs and clocks. Never bootstrap numeric IDs a second time.
      const conflicts = merge(p, entries, options);
      if (conflicts.length || dry) {
        preview.conflicts = conflicts;
        throw preview;
      }
      for (const [from, to] of staged) {
        fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
        created.push(to);
      }
      finish();
    })();
  }
  try {
    if (initial) {
      try {
        transaction(true);
      } catch (e) {
        if (e !== preview || preview.conflicts.length) throw e;
      }
    }
    for (const { name, size, id } of files) {
      check(names.delete(name) && /^[a-f0-9]{64}$/.test(id));
      const file = filename(name);
      if (fs.existsSync(file)) {
        check(checksum(file) === id, '같은 이름의 다른 첨부파일이 있습니다. 원본을 보존했습니다.');
        continue;
      }
      temp ??= fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aletheia-transfer-'));
      const from = path.join(temp, String(staged.length));
      fs.writeFileSync(from, await download(request, remote.rev, size, id), {
        flag: 'wx',
        mode: 0o600,
      });
      staged.push([from, file]);
    }
    check(!names.size);
    if (staged.length) fs.mkdirSync(folder, { recursive: true });
    before();
    transaction(false);
    cache = null;
    require('../team/events').record('db_changed', { source: 'personal' });
  } catch (error) {
    for (const file of created) fs.rmSync(file, { force: true });
    if (error === preview) return { conflicts: preview.conflicts };
    throw error;
  } finally {
    if (temp) fs.rmSync(temp, { recursive: true, force: true });
  }
}
module.exports = { hash, reset, metadata, chunk, receive };
