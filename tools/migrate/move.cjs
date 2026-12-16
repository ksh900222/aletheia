'use strict';
// Embedded into the release launchers. Never run the source app's upgrade code here.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { spawnSync } = require('node:child_process');

function destination(platform, env, home) {
  if (platform === 'win32')
    return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Aletheia');
  const base = path.isAbsolute(env.XDG_DATA_HOME || '')
    ? env.XDG_DATA_HOME
    : path.join(home, '.local', 'share');
  return path.join(base, 'aletheia');
}

function ensureUnused(target) {
  if (fs.lstatSync(target, { throwIfNoEntry: false }))
    throw Error(
      '데스크톱 폴더가 이미 있습니다. 두 폴더를 따로 백업하세요. 자동으로 합치거나 덮어쓰지 않습니다.\n' +
        target
    );
}

function inventory(root) {
  const files = new Map();
  function visit(rel) {
    const full = path.join(root, rel);
    const stat = fs.lstatSync(full, { bigint: true });
    if (stat.isDirectory()) {
      files.set(rel, null);
      for (const name of fs.readdirSync(full).sort()) visit(path.join(rel, name));
    } else if (stat.isFile()) {
      // SQLite rebuilds this transient index from the WAL on the copy.
      if (rel === path.join('data', 'planner.db-shm') || rel === path.join('data', 'team_peers.db-shm'))
        return;
      files.set(rel, [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/'));
    } else throw Error('링크 또는 특수 파일은 이전할 수 없습니다. ' + rel);
  }
  visit('data');
  if (fs.lstatSync(path.join(root, 'uploads'), { throwIfNoEntry: false })) visit('uploads');
  if (!files.get(path.join('data', 'planner.db'))) throw Error('기존 planner.db를 찾지 못했습니다.');
  if (files.has(path.join('data', 'vault', 'pending')))
    throw Error('기존 앱에서 예약된 복원을 먼저 처리하세요.');
  return files;
}

async function digest(file) {
  const hash = crypto.createHash('sha256');
  for await (const part of fs.createReadStream(file)) hash.update(part);
  return hash.digest('hex');
}

function validate(stage, version) {
  // The source install normally provides better-sqlite3. Recent Node versions
  // can also read the staging DB when the old native module needs rebuilding.
  const Database = process.getBuiltinModule?.('node:sqlite')?.DatabaseSync || require('better-sqlite3');
  for (const name of ['planner.db', 'team_peers.db']) {
    const file = path.join(stage, 'data', name);
    if (name === 'team_peers.db' && !fs.existsSync(file)) continue;
    const db = new Database(file);
    try {
      if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok')
        throw Error(name + ' 무결성 검사 실패');
      if (name !== 'planner.db') continue;
      const tables = new Set(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all()
          .map((r) => r.name)
      );
      if (tables.has('app_release')) {
        const old = db.prepare('SELECT version FROM app_release WHERE singleton=1').get()?.version;
        if (!/^\d+\.\d+\.\d+$/.test(old) || old.localeCompare(version, 'en', { numeric: true }) > 0)
          throw Error('DB 버전을 확인하세요. 최신 전환 도구가 필요합니다.');
      }
      for (const table of ['schedules', 'reports']) {
        if (!tables.has(table)) throw Error('Aletheia DB를 확인할 수 없습니다.');
        const count = db.prepare('SELECT count(*) AS n FROM ' + table).get().n;
        console.log(table === 'schedules' ? '일정' : '리포트', count, '건');
      }
      // Inbound task attachments remain on the sender's PC.
      for (const table of ['attachments', 'task_request_attachments']) {
        if (!tables.has(table)) continue;
        const filter =
          table === 'attachments'
            ? ''
            : " AND task_request_id IN (SELECT id FROM task_requests WHERE direction='outbound')";
        for (const { path: name } of db
          .prepare('SELECT path FROM ' + table + " WHERE kind='upload'" + filter)
          .iterate()) {
          const dir = path.join(stage, 'uploads');
          const file = path.resolve(dir, name);
          if (
            !file.startsWith(dir + path.sep) ||
            !fs.statSync(file, { throwIfNoEntry: false })?.isFile()
          )
            throw Error('DB에 등록된 첨부파일이 없습니다. 원본 uploads 폴더를 확인하세요. ' + name);
        }
      }
    } finally {
      db.close();
    }
  }
}

async function migrate(root, target, version, install) {
  ensureUnused(target);
  if (
    !fs.existsSync(path.join(root, 'package.json')) ||
    JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name !== 'project-planner' ||
    !fs.existsSync(path.join(root, 'data', 'planner.db'))
  )
    throw Error('전환 파일을 기존 Aletheia 폴더의 package.json 옆에 놓고 실행하세요.');
  const base = path.dirname(target);
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const parent = fs.realpathSync(base);
  for (const dir of ['data', 'uploads']) {
    const src = path.join(fs.realpathSync(root), dir);
    const relative = path.relative(src, parent);
    if (!relative || (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..'))
      throw Error('저장 폴더가 겹칩니다.');
  }
  const before = inventory(root);
  const temp = fs.mkdtempSync(path.join(parent, '.aletheia-migrate-'));
  const stage = path.join(temp, 'app');
  try {
    fs.mkdirSync(stage, { mode: 0o700 });
    console.log('기존 데이터와 첨부파일을 복사하고 검사합니다.');
    for (const [rel, info] of before) {
      const src = path.join(root, rel),
        dst = path.join(stage, rel);
      if (info === null) fs.mkdirSync(dst, { mode: 0o700 });
      else {
        fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(dst, 0o600);
        if ((await digest(src)) !== (await digest(dst))) throw Error('복사 검증 실패 · ' + rel);
      }
    }
    validate(stage, version);
    await install(stage, temp);
    const after = inventory(root);
    if (before.size !== after.size || [...before].some(([file, stamp]) => after.get(file) !== stamp))
      throw Error('복사 중 원본이 변경됐습니다. 기존 서버를 종료하고 다시 실행하세요.');
    ensureUnused(target);
    fs.renameSync(stage, target);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error('실행 실패 · ' + command);
}

async function install(release, stage, temp) {
  const { version, name, sha256, platform } = release;
  const windows = platform === 'win32';
  const file = windows ? path.join(stage, 'Aletheia.exe') : path.join(temp, name);
  if (fs.existsSync(name)) fs.copyFileSync(name, file, fs.constants.COPYFILE_EXCL);
  else {
    console.log('GitHub에서 다운로드 중 · ' + name + ' ' + version);
    const url = 'https://github.com/ksh900222/aletheia/releases/download/v' + version + '/' + name;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(300000) });
      if (!response.ok) throw Error('HTTP ' + response.status);
      await pipeline(response.body, fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }));
    } catch (err) {
      throw Error(
        '다운로드 실패 · ' + err.message + '\n' + url + ' 파일을 전환 도구 옆에 놓고 다시 실행하세요.'
      );
    }
  }
  if ((await digest(file)) !== sha256)
    throw Error(name + ' 검증 실패. 같은 릴리스에서 파일을 다시 받으세요.');
  if (!windows) {
    console.log('Ubuntu 패키지 설치에만 관리자 인증을 사용합니다.');
    run('/usr/bin/sudo', ['/usr/bin/dpkg', '--refuse-downgrade', '-i', file]);
  }
}

function shortcut(exe) {
  const script = `
    $ErrorActionPreference='Stop'
    $shell=New-Object -ComObject WScript.Shell
    foreach ($folder in @('Programs','DesktopDirectory')) {
      $dir=[Environment]::GetFolderPath($folder)
      if (!$dir) { continue }
      $file=Join-Path $dir 'Aletheia.lnk'
      if (Test-Path -LiteralPath $file) { Write-Warning $file; continue }
      $link=$shell.CreateShortcut($file)
      # WScript.Shell rejects paths outside the system ANSI code page.
      $link.TargetPath='%LOCALAPPDATA%\\Aletheia\\Aletheia.exe'
      $link.WorkingDirectory='%LOCALAPPDATA%\\Aletheia'
      $link.Save()
    }`;
  try {
    run(path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      script,
    ]);
  } catch {
    console.warn('바로가기 생성 실패. 다음 실행 파일을 사용하세요. ' + exe);
  }
}

async function reserve(port) {
  // Windows can allow a wildcard listener beside an existing loopback-only server.
  // Check both bindings before reading anything from a potentially live installation.
  async function bind(address) {
    const guard = net.createServer((socket) => socket.destroy());
    return new Promise((resolve, reject) => {
      guard.once('error', () =>
        reject(Error(port + '번 포트를 열 수 없습니다. npm start를 실행한 창에서 Ctrl+C로 종료하세요.'))
      );
      guard.listen(port, address, () => resolve(guard));
    });
  }
  const local = await bind('127.0.0.1');
  await new Promise((resolve) => local.close(resolve));
  return bind('0.0.0.0');
}

async function main(release) {
  const env = process.env;
  if (process.arch !== 'x64' || process.platform !== release.platform)
    throw Error('운영체제와 CPU에 맞는 전환 파일을 사용하세요.');
  if (process.getuid?.() === 0) throw Error('sudo 없이 평소 계정에서 실행하세요.');
  if (
    [
      'ALETHEIA_HOME',
      'TEAM_SETTINGS_JSON',
      'TEAM_PEERS_DB',
      'TEAM_PEERS_CSV',
      'ALETHEIA_TEST_MEMORY',
      'ALETHEIA_TEST_UPLOADS',
    ].some((k) => env[k])
  )
    throw Error('저장 경로를 변경한 설치입니다. 원본과 대상 위치를 직접 확인하세요.');
  const target = destination(process.platform, env, os.homedir());
  ensureUnused(target);
  const port = Number(env.PORT) || 3000;
  const guard = await reserve(port);
  try {
    await migrate(process.cwd(), target, release.version, (stage, temp) =>
      install(release, stage, temp)
    );
  } finally {
    await new Promise((resolve) => guard.close(resolve));
  }
  console.log(
    '이전 완료 · ' + target + '\n기존 폴더는 백업으로 보관하고 앞으로 데스크톱 앱만 실행하세요.'
  );
  const windows = process.platform === 'win32';
  const exe = windows ? path.join(target, 'Aletheia.exe') : '/usr/bin/aletheia';
  if (windows) shortcut(exe);
  console.log('앱 시작 중 · ' + exe);
  run(exe, [], { cwd: target });
}

module.exports = { main, migrate, destination, install, reserve };
