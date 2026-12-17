const db = require('../db');
const { check } = require('./model');
const fs = require('node:fs');
const path = require('node:path');
const rows = require('./personalRows');
const transfers = require('./personalTransfers');
const dependencies = require('./personalDependencies');
const { hash } = rows;
const folder =
  (db.memory && process.env.ALETHEIA_TEST_UPLOADS) ||
  path.join(require('../storageRoot'), 'uploads');
const block = 1024 * 1024;
const maxFile = require('../../public/attachment-limit').bytes;
const changes = db.prepare('SELECT total_changes()').pluck();
let cache;
const fileIndex = new Map();
function reset() {
  cache = null;
  fileIndex.clear();
}
function fileStat(file) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  check(!stat || stat.isFile(), '일반 첨부파일만 동기화할 수 있습니다.');
  return stat;
}
function checksum(file, stat = fileStat(file)) {
  check(stat, '첨부파일을 찾을 수 없습니다.');
  const key = [stat.size, stat.ino, stat.mtimeNs, stat.ctimeNs].join('/');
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
  return path.join(folder, name);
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
    const file = filename(x.row.path);
    if (kind === 'attachments' || outbound.has(x.row.task_request_id)) names.add(x.row.path);
    else fileStat(file);
  }
  return names;
}
// File bytes can change outside SQLite. Keep the first known hash locally,
// even across restarts, and never use a different copy to replace it.
const known = db.prepare('SELECT digest FROM personal_file_hashes WHERE name=?').pluck();
const remember = db.prepare('INSERT INTO personal_file_hashes(name,digest) VALUES(?,?)');
function verify(name, id) {
  const expected = known.get(name);
  check(
    !expected || id === expected,
    '첨부파일 내용이 이전과 다릅니다. 원본을 확인하세요. · ' + name
  );
  if (!expected) remember.run(name, id);
}
function currentRevision() {
  return cache?.stamp === changes.get() ? cache.rev : undefined;
}
function snapshot(p, allowRepair = false) {
  if (currentRevision() && cache.gid === p.gid) {
    const previous = cache;
    cache = null;
    if (
      previous.files.every(({ name, id, pending }) => {
        const file = filename(name);
        const stat = fileStat(file);
        return pending ? !stat : stat && checksum(file, stat) === id;
      })
    ) {
      cache = previous;
      return cache;
    }
  }
  cache = null;
  const entries = db.transaction(() => rows.scan(p.slot))();
  const files = [],
    missing = new Set(),
    byHash = new Map();
  for (const name of [...uploads([...entries.values()])].sort()) {
    const file = filename(name);
    const stat = fileStat(file);
    const pending = transfers.pending.get(name);
    if (!stat && pending) {
      files.push({ name, id: known.get(name), size: pending.size, pending: true });
      continue;
    }
    if (!stat) {
      check(
        allowRepair && known.get(name),
        '첨부파일을 찾을 수 없습니다. 백업 또는 다른 PC에서 원본을 확인하세요. · ' + name
      );
      missing.add(name);
      continue;
    }
    const id = checksum(file, stat);
    files.push({ name, id, size: Number(stat.size) });
    byHash.set(id, name);
  }
  db.transaction(() => {
    for (const { name, id, pending } of files) {
      verify(name, id);
      if (!pending && transfers.pending.get(name)) transfers.clear(name);
    }
  })();
  if (missing.size) return { missing };
  // Newly scanned entries and entries reloaded from SQLite can have different
  // property order. Compare a stable representation on all personal devices.
  const ordered = [...entries.values()]
    .sort((a, b) => (a.entity < b.entity ? -1 : 1))
    .map(({ entity, digest, clock, row }) => ({
      entity,
      digest,
      clock: Object.fromEntries(
        Object.keys(clock)
          .sort()
          .map((k) => [k, clock[k]])
      ),
      row,
    }));
  const data = Buffer.from(JSON.stringify({ entries: ordered, files }));
  cache = { gid: p.gid, stamp: changes.get(), files, byHash, data, rev: hash(data) };
  return cache;
}
function metadata(p) {
  const { data, rev } = snapshot(p);
  return { rev, size: data.length, pendingFiles: cache.files.some(f => f.pending) };
}
function chunk({ rev, part, offset, file }, profile) {
  if (part === 'file' && !currentRevision()) snapshot(profile);
  check(
    cache &&
      // File blocks are addressed by digest. A newer row snapshot can
      // still serve the same verified attachment while edits continue.
      (cache.rev === rev || part === 'file') &&
      Number.isSafeInteger(offset) &&
      offset >= 0 &&
      offset % block === 0
  );
  if (part === 'rows')
    return { data: cache.data.subarray(offset, offset + block).toString('base64') };
  check(part === 'file' && cache.byHash.has(file));
  const source = filename(cache.byHash.get(file));
  check(checksum(source) === file, '전송 중 첨부파일이 변경되었습니다.');
  const fd = fs.openSync(source, 'r');
  try {
    const buf = Buffer.alloc(block);
    return { data: buf.subarray(0, fs.readSync(fd, buf, 0, block, offset)).toString('base64') };
  } finally {
    fs.closeSync(fd);
  }
}
async function download(request, rev, size, file, write) {
  check(Number.isSafeInteger(size) && size >= 0 && size <= (file ? maxFile : 512 * block));
  const blocks = [];
  const digest = require('node:crypto').createHash('sha256');
  let retried = false;
  for (let offset = 0; offset < size; offset += block) {
    const part = { rev, part: file ? 'file' : 'rows', offset, file };
    // One transient interruption per transfer. Re-read only the failed
    // block from the same revision, never replay a pairing or a decision.
    let response;
    try {
      response = await request(part);
    } catch (error) {
      const code = error.cause?.code || error.code;
      if (retried || !(error.name === 'TimeoutError' ||
          ['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET'].includes(code))) throw error;
      retried = true;
      response = await request(part);
    }
    const { data } = response;
    const bytes = Buffer.from(data, 'base64');
    check(bytes.length === Math.min(size - offset, block));
    digest.update(bytes);
    if (write) write(bytes, offset + bytes.length);
    else blocks.push(bytes);
  }
  check(digest.digest('hex') === (file || rev), '전송 중 자료가 변경되어 다시 시도합니다.');
  if (!write) return Buffer.concat(blocks);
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
  detail,
  opts = ['이 PC 자료 유지', '상대 PC 자료 사용']
) {
  token = hash(JSON.stringify(token));
  const options = opts.map((label, i) => ({ label, value: ['local', 'remote'][i] }));
  if (!options.some((x) => x.value === answers?.[token]))
    conflicts.push({ title, token, ...detail, options });
  return answers?.[token];
}
// Equal numeric IDs alone never establish that two pre-existing records are
// copies. A shared project UID is evidence that a DB was copied earlier.
function bootstrap(remote, ids, p, conflicts, answers) {
  const projects = db.prepare('SELECT * FROM projects').all();
  const copies = remote.filter((x) => x.row && JSON.parse(x.entity)[0] === 'projects');
  const sharedProjects = new Map();
  for (const x of copies) {
    const r = x.row;
    let match = projects.find((l) => l.uid === r.uid);
    if (match) sharedProjects.set(match.id, r.id);
    if (!match) {
      const namesake = projects.find((l) => l.name === r.name);
      if (!namesake) continue;
      const answer = choose(
        conflicts,
        answers,
        '같은 이름의 프로젝트 · ' + r.name,
        [namesake, x],
        { fields: [{ label: '프로젝트 이름', local: namesake.name, remote: r.name }] },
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
  if (sharedProjects.size && !conflicts.length)
    require('./personalRecovery')(remote, ids, sharedProjects);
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
function reconcile(kind, a, b, firstPair, decideEntry) {
  if (!a || !b) return;
  if (kind === 'reports') {
    if (!firstPair || a.body === b.body)
      return require('./personalReports').merge(a, b, decideEntry);
    return;
  }
  if (!['schedules', 'categories', 'collab_links', 'dependencies'].includes(kind)) return;
  if (
    Object.keys(a).some((key) => key !== 'updated_at' && key !== 'created_at' && a[key] !== b[key])
  )
    return;
  const original = { ...a };
  for (const field of ['created_at', 'updated_at'])
    if (b[field] < a[field]) original[field] = b[field];
  return original;
}
function merge(p, entries, { initial, resume, answers }) {
  const ids = rows.mapping(p.slot),
    conflicts = [];
  if (initial && !resume) {
    bootstrap(entries, ids, p, conflicts, answers);
    if (conflicts.length) return { conflicts };
  }
  if (initial)
    db.prepare('UPDATE projects SET alias=?,rev=rev+1 WHERE alias<>?').run(p.name, p.name);
  const current = rows.scan(p.slot, ids),
    incoming = new Map();
  const original = initial && !resume ? uploads([...current.values()]) : null;
  let comparison;
  function compare(a, b) {
    comparison ??= require('./personalConflict')(current, entries);
    return comparison(a, b);
  }
  function accept(next) {
    if (current.get(next.entity)?.digest === next.digest) rows.save(next);
    else incoming.set(next.entity, next);
    current.set(next.entity, next);
  }
  const reportDecisions = require('./personalReportLinks')(
    current,
    entries,
    dominates,
    (local, remote, token, files, comments) => {
      const detail = compare(local.row, remote.row);
      for (const [label, values] of [
        ['첨부파일', files],
        ['댓글', comments],
      ]) {
        if (!values.length) continue;
        const text = values.join('\n');
        detail.fields.push({
          label,
          local: local.row ? text : '삭제됨',
          remote: remote.row ? text : '삭제됨',
        });
      }
      const keep = '리포트와 연결 자료 유지',
        drop = '리포트와 연결 자료 삭제';
      return choose(
        conflicts,
        answers,
        labels.reports,
        token,
        detail,
        local.row ? [keep, drop] : [drop, keep]
      );
    }
  );
  if (conflicts.length) return { conflicts };
  for (const { entity, row, digest, localClock, remoteClock } of reportDecisions.values()) {
    const clock = mergeClock(localClock, remoteClock);
    clock[p.slot] = (clock[p.slot] || 0) + 1;
    accept({ entity, row, digest, clock });
  }
  for (const x of entries) {
    if (reportDecisions.has(x.entity)) continue;
    const local = current.get(x.entity);
    const localAhead = local && dominates(local.clock, x.clock);
    const remoteAhead = local && dominates(x.clock, local.clock);
    // Restored copies can reuse the same clock for different values.
    if (localAhead && (!remoteAhead || local.digest === x.digest)) continue;
    let next = x;
    if (local && (localAhead || !remoteAhead)) {
      const clock = mergeClock(local.clock, x.clock);
      if (x.digest !== local.digest) {
        const t = JSON.parse(x.entity)[0];
        let entryDecision = false;
        const before = conflicts.length;
        const combined = reconcile(t, local.row, x.row, initial && !resume, (a, b, time) => {
          entryDecision = true;
          let { context } = compare(local.row, x.row);
          if (local.row.parts.length > 1 || x.row.parts.length > 1) context += ' · ' + time;
          const detail = {
            context,
            entry: true,
            fields: [{ label: '내용', local: a.text || '삭제됨', remote: b.text || '삭제됨' }],
          };
          return choose(
            conflicts,
            answers,
            labels.reports,
            [local.entity, local.digest, local.clock, x.digest, x.clock, a.slot, a.at],
            detail,
            [a.text ? '이 기록 유지' : '기록 삭제', b.text ? '상대 기록 사용' : '기록 삭제']
          );
        });
        if (conflicts.length > before) continue;
        if (combined) {
          if (localAhead || entryDecision) clock[p.slot] = (clock[p.slot] || 0) + 1;
          next = { ...x, row: combined, digest: rows.digest(combined) };
        } else {
          const decision = choose(
            conflicts,
            answers,
            labels[t] || t,
            [local.entity, local.digest, local.clock, x.digest, x.clock],
            compare(local.row, x.row)
          );
          if (!decision) continue;
          clock[p.slot] = (clock[p.slot] || 0) + 1;
          if (decision === 'local') next = local;
        }
      }
      next = { ...next, clock };
    }
    accept(next);
  }
  if (conflicts.length) return { conflicts };
  const edges = dependencies.reconcileLinks(current, incoming, p.slot, (a, b) => {
    return choose(
      conflicts,
      answers,
      labels.dependencies,
      [a.entity, a.digest, a.clock, b.entity, b.digest, b.clock],
      compare(a.row, b.row)
    );
  });
  if (conflicts.length) return { conflicts };
  dependencies.validate(current, edges);
  rows.apply(incoming.values(), ids, p);
  // SQLite cascades must never silently discard a separate offline edit.
  const actual = rows.scan(p.slot, ids);
  for (const [key, x] of current)
    check(
      actual.get(key)?.digest === x.digest,
      '삭제와 연결된 자료 변경이 겹쳐 동기화를 보류했습니다. 두 PC의 연결된 자료를 확인하세요.'
    );
  return { conflicts, original, wanted: uploads([...actual.values()]) };
}
async function receive(p, remote, request, options) {
  const { initial, before, finish } = options;
  const local = initial && !options.resume ? null : snapshot(p, true);
  if (!initial && local.rev && local.rev === remote.rev) {
    db.transaction(finish)();
    return;
  }
  const payload = await download(request, remote.rev, remote.size);
  const { entries, files } = JSON.parse(payload);
  check(Array.isArray(entries) && Array.isArray(files));
  for (const x of entries) rows.validate(x);
  check(new Set(entries.map((x) => x.entity)).size === entries.length);
  const names = uploads(entries);
  const offered = new Map();
  for (const file of files) {
    const { name, size, id, pending } = file;
    check(names.delete(name) && typeof id === 'string' && /^[a-f0-9]{64}$/.test(id) &&
      Number.isSafeInteger(size) && size >= 0 && size <= maxFile &&
      (pending === undefined || pending === true));
    const expected = known.get(name);
    check(!expected || expected === id,
      '첨부파일이 이전 원본과 다릅니다. 복구를 보류했습니다. · ' + name);
    const path = filename(name);
    const stat = fileStat(path);
    if (stat) check(checksum(path, stat) === id && Number(stat.size) === size,
      '같은 이름의 다른 첨부파일이 있습니다. 원본을 보존했습니다.');
    offered.set(name, file);
  }
  check(!names.size);
  const jobs = [];
  const preview = {};
  function transaction(dry) {
    return db.transaction(() => {
      // A reunion still needs approval, preview and backup, but already has
      // shared IDs and clocks. Never bootstrap numeric IDs a second time.
      const { conflicts, original, wanted } = merge(p, entries, options);
      // A repeated failed initial sync must not create a new backup every
      // few seconds when a local upload was already missing before pairing.
      if (dry && original && !conflicts.length) {
        for (const name of original) {
          if (wanted.has(name) && !fileStat(filename(name))) {
            check(
              known.get(name) && (offered.has(name) || transfers.pending.get(name)),
              '기존 첨부파일을 백업에서 확인하세요. · ' + name
            );
          }
        }
      }
      if (conflicts.length || dry) {
        preview.conflicts = conflicts;
        throw preview;
      }
      // Commit the report, links and expected hashes together. A missing
      // file remains retryable even after a disconnect or process restart.
      for (const name of wanted) {
        const path = filename(name);
        const stat = fileStat(path);
        const file = offered.get(name);
        if (stat) {
          const id = checksum(path, stat);
          check(!file || file.id === id, '전송 중 첨부파일이 변경되었습니다.');
          verify(name, id);
        } else if (file) {
          check(!original?.has(name) || known.get(name),
            '기존 첨부파일의 내용을 확인할 수 없습니다. 백업에서 원본을 확인하세요. · ' + name);
          verify(name, file.id);
          transfers.enqueue(name, file.size);
          if (!file.pending) jobs.push(file);
        } else check(transfers.pending.get(name), '첨부파일 원본을 가진 PC와 동기화하세요. · ' + name);
      }
      for (const { name } of db.prepare('SELECT name FROM personal_pending_files').all())
        if (!wanted.has(name)) transfers.clear(name);
      finish();
    })();
  }
  try {
    if (initial || options.answers) {
      try {
        transaction(true);
      } catch (e) {
        if (e !== preview || preview.conflicts.length) throw e;
      }
    }
    before();
    transaction(false);
    cache = null;
  } catch (error) {
    if (error === preview) return { conflicts: preview.conflicts };
    throw error;
  }
  transfers.notify();
  if (!jobs.length) return;
  return {
    progress: () => transfers.percent(jobs),
    async transfer() {
      let repaired = 0, failure;
      const fetch = (size, id, write) => download(request, remote.rev, size, id, write);
      for (const file of jobs) {
        try {
          await transfers.transfer(file, filename(file.name), fetch, options.live);
          if (local?.missing?.has(file.name)) repaired++;
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure) throw failure;
      return repaired;
    },
  };
}
module.exports = { hash, reset, metadata, chunk, receive, currentRevision };
