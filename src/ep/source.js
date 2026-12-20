'use strict';
// Only trusted local settings and the OS file chooser supply filesystem paths.
// Keep them out of planner replication, exports and project archives.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const reader = require('./reader');
const data = path.join(require('../storageRoot'), 'data');
const settings = path.join(data, 'ep-settings.json');
const manual = path.join(data, 'ep-path.txt');
const failed = (error) => ({ error });
function defaults() {
  const base =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA
      : process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return base && path.join(base, 'EP-Personal-CDP', 'data', 'ep_schedule.sqlite3');
}
function saved() {
  try {
    const config = JSON.parse(fs.readFileSync(settings, 'utf8'));
    if (path.isAbsolute(config.file) && config.id) return config;
  } catch {}
  return { file: null };
}
function persist(config) {
  const tmp = settings + '.' + require('node:crypto').randomUUID();
  try {
    fs.writeFileSync(tmp, JSON.stringify(config), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, settings);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
function detect() {
  const configured =
    process.env.ALETHEIA_EP_DB || (fs.existsSync(manual) && fs.readFileSync(manual, 'utf8').trim());
  const file = configured || defaults();
  if (!file || !path.isAbsolute(file)) throw Error('path');
  return file;
}
function verify(file) {
  const real = fs.realpathSync(file);
  reader.open(real, () => {});
  return real;
}
function status() {
  const config = saved();
  const result = {
    connected: !!config.file,
    file: config.file,
    manual,
  };
  try {
    if (config.file) {
      try {
        verify(config.file);
        return result;
      } catch (e) {
        result.error = reader.message(e);
      }
    }
    result.candidate = verify(detect());
  } catch (e) {
    result.error ||= reader.message(e);
  }
  return result;
}
let picking = false;
async function choose() {
  if (picking) throw Error('이미 파일 선택 창이 열려 있습니다.');
  const [cmd, args] =
    process.platform === 'win32'
      ? [
          'powershell.exe',
          [
            '-NoProfile',
            '-STA',
            '-Command',
            `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.OpenFileDialog; $d.Title='EP Personal SQLite'; if($d.ShowDialog() -eq 'OK'){[Console]::Write($d.FileName)}`,
          ],
        ]
      : process.platform === 'darwin'
        ? [
            '/usr/bin/osascript',
            ['-e', 'POSIX path of (choose file with prompt "EP Personal SQLite")'],
          ]
        : ['zenity', ['--file-selection', '--title=EP Personal SQLite']];
  picking = true;
  try {
    const { stdout } = await promisify(execFile)(cmd, args, { windowsHide: true, timeout: 120000 });
    if (stdout.trim()) return stdout.trim();
  } catch (e) {
    if (e.code === 'ENOENT')
      throw Error('파일 선택기를 사용할 수 없습니다. 경로 설정 파일을 사용하세요.');
  } finally {
    picking = false;
  }
  throw Error('파일 선택을 취소했습니다.');
}
async function configure(action) {
  if (action === 'disconnect') {
    fs.rmSync(settings, { force: true });
    return;
  }
  if (!['connect', 'choose'].includes(action)) throw Error('연결 방법을 확인하세요.');
  const selected = action === 'choose' ? await choose() : null;
  try {
    const file = verify(selected || detect());
    persist({ file, id: require('node:crypto').randomUUID() });
  } catch (e) {
    throw Error(reader.message(e));
  }
}
function sharedMonth(value, project) {
  const config = saved();
  if (!project) return failed('unavailable');
  return readMonth(value, config, false);
}
function personalMonth(value) {
  const config = saved();
  return { ...readMonth(value, config, true), epSource: config.id || null };
}
function month(value) {
  return readMonth(value, saved(), true);
}
function readMonth(value, config, personal) {
  if (!config.file || !reader.validMonth(value)) return failed('unavailable');
  try {
    if (fs.realpathSync(config.file) !== config.file) throw Error('file');
    return reader.open(config.file, (db) => reader.read(db, value, personal));
  } catch (e) {
    return failed(personal ? reader.message(e) : 'unavailable');
  }
}
module.exports = { status, configure, month, personalMonth, sharedMonth, saved };
