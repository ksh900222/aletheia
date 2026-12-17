// The queue belongs to this PC only. Keep the expected digest and size across
// restarts, but never advertise partial bytes as a usable file.
const db = require('../db');
const fs = require('node:fs');
const path = require('node:path');
const { check } = require('./model');
const active = new Map();
const pending = db.prepare('SELECT size FROM personal_pending_files WHERE name=?');
const add = db.prepare('INSERT OR IGNORE INTO personal_pending_files(name,size) VALUES(?,?)');
const remove = db.prepare('DELETE FROM personal_pending_files WHERE name=?');
const wanted = db.prepare(`SELECT 1 FROM attachments WHERE kind='upload' AND path=?
  UNION ALL SELECT 1 FROM task_request_attachments a JOIN task_requests t ON t.id=a.task_request_id
  WHERE a.kind='upload' AND a.path=? AND t.direction='outbound' LIMIT 1`);
const list = db.prepare(`SELECT a.id, a.report_id, a.path FROM attachments a
  JOIN personal_pending_files f ON f.name=a.path WHERE a.kind='upload'`);
function progress(name) {
  const job = active.get(name);
  return job ? { percent: job.percent } : { waiting: true };
}
// Weighted by bytes, so completing a small file cannot imply that half of
// a batch containing a second, much larger file has arrived.
function percent(files) {
  let received = 0, total = 0;
  for (const { name, size } of files) {
    total += size;
    received += active.get(name)?.received ?? (pending.get(name) ? 0 : size);
  }
  return total ? Math.min(99, Math.floor(100 * received / total)) : 0;
}
function reports(scope) {
  return list.all().filter(a => !scope || scope.report({ id: a.report_id }))
    .map(a => ({ id: a.id, ...progress(a.path) }));
}
function enqueue(name, size) {
  add.run(name, size);
  check(pending.get(name)?.size === size, '첨부파일 크기가 변경되었습니다.');
}
function clear(name) {
  remove.run(name);
}
function notify() {
  try {
    require('../team/events').record('db_changed', { source: 'personal' });
  } catch {
    console.warn('[personal] 동기화 후 화면 갱신 알림을 보내지 못했습니다.');
  }
}
async function transfer(file, to, download, live) {
  const { name, size, id } = file;
  if (active.has(name)) return active.get(name).done;
  if (!pending.get(name)) return;
  const stillWanted = () => pending.get(name) && wanted.get(name, name);
  const job = { percent: 0, received: 0 };
  active.set(name, job);
  job.done = (async () => {
    live();
    if (!stillWanted()) return clear(name);
    const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aletheia-transfer-'));
    const from = path.join(temp, 'file');
    try {
      const fd = fs.openSync(from, 'wx', 0o600);
      try {
        await download(size, id, (bytes, received) => {
          live();
          if (!stillWanted()) {
            clear(name);
            throw Error('첨부파일 연결이 해제되었습니다.');
          }
          fs.writeFileSync(fd, bytes);
          job.received = received;
          job.percent = Math.min(99, Math.floor(received * 100 / size));
        });
      } finally {
        fs.closeSync(fd);
      }
      live();
      if (!stillWanted()) return clear(name);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      // The entire file has passed SHA-256. Do not overwrite a local edit.
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      clear(name);
      notify();
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  })().finally(() => active.delete(name));
  return job.done;
}
module.exports = { pending, enqueue, clear, progress, percent, reports, transfer, notify };
