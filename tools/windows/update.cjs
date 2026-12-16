const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const official = /^(?:https:\/\/github\.com\/|git@github\.com:)ksh900222\/aletheia(?:\.git)?$/i;

// Use only Node built-ins here. The first-run launcher also runs in a 0.1.0 checkout.
const legacyFiles = new Set([
  'data/team_peers.csv',
  ...['', '-wal', '-shm'].map((s) => 'backup/20260506_140025/planner.db' + s),
]);
function snapshot(root, revision) {
  const out = fs.mkdtempSync(path.join(path.dirname(root), 'Aletheia-backup-'));
  const hash = (file) => {
    const h = require('node:crypto').createHash('sha256');
    const fd = fs.openSync(file, 'r'),
      buf = Buffer.alloc(1024 * 1024);
    try {
      let n;
      while ((n = fs.readSync(fd, buf, 0, buf.length, null))) h.update(buf.subarray(0, n));
      return h.digest('hex');
    } finally {
      fs.closeSync(fd);
    }
  };
  const files = [];
  function copy(rel) {
    const src = path.join(root, rel),
      dest = path.join(out, rel);
    const stat = fs.lstatSync(src);
    if (stat.isDirectory()) {
      fs.mkdirSync(dest, { mode: 0o700 });
      for (const name of fs.readdirSync(src)) copy(path.join(rel, name));
    } else if (stat.isFile()) {
      fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
      const digest = hash(dest);
      if (digest !== hash(src)) throw Error('백업 검사 실패: ' + rel);
      files.push([rel, digest]);
    } else throw Error('일반 파일과 폴더만 백업할 수 있습니다: ' + rel);
  }
  for (const rel of ['data', 'uploads', 'backup']) if (fs.existsSync(path.join(root, rel))) copy(rel);
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ revision, files }), {
    mode: 0o600,
  });
  console.log('[update] 백업 검증 완료', out);
  return out;
}

function update(root, verify, allowed = official, first = false) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      timeout: 90000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }).trimEnd();
  const skip = (message) => {
    console.warn('[update] ' + message);
    return false;
  };
  // Git-tracked edits (including the index) always stop promotion. For new
  // paths check the filesystem too, including ignored files and symlink parents.
  const dirty = () => git('status', '--porcelain', '--untracked-files=no');
  function conflict(addedPaths) {
    for (const rel of addedPaths) {
      const parts = rel.split('/');
      let current = root;
      for (const [i, part] of parts.entries()) {
        current = path.join(current, part);
        const entry = fs.lstatSync(current, { throwIfNoEntry: false });
        if (!entry) break;
        if (!entry.isDirectory() || i === parts.length - 1) return parts.slice(0, i + 1).join('/');
      }
    }
  }
  let additions;
  const checkLocal = () => {
    const branch = git('branch', '--show-current');
    if (branch !== 'main')
      return '현재 브랜치 ' + (branch || '(분리된 HEAD)') + ' · 공식 main에서 실행하세요.';
    const edits = dirty();
    if (edits) return 'Git에서 관리하는 파일이 변경되었습니다. git status -sb 로 확인하세요.\n' + edits;
    const collision = additions && conflict(additions);
    if (collision)
      return (
        '새 버전과 경로가 겹칩니다. 해당 항목만 설치 폴더 밖에 보관한 뒤 다시 실행하세요.\n' + collision
      );
  };
  let hash, old, removed;
  try {
    const reason = checkLocal();
    if (reason) return skip(reason);
    if (!allowed.test(git('remote', 'get-url', 'origin'))) return skip('공식 저장소가 아닙니다.');
    git('fetch', '--no-tags', 'origin', 'refs/heads/main');
    hash = git('rev-parse', 'FETCH_HEAD');
    old = git('rev-parse', 'HEAD');
    if (hash === old) return skip('이미 최신 버전입니다.');
    if (fs.existsSync(path.join(process.env.ALETHEIA_HOME || root, 'data/vault/pending')))
      return skip('예약된 백업 복원을 먼저 진행합니다.');
    git('merge-base', '--is-ancestor', 'HEAD', hash);
    additions = git('diff', '--no-renames', '--diff-filter=A', '--name-only', '-z', old, hash)
      .split('\0')
      .filter(Boolean);
    const collision = checkLocal();
    if (collision) return skip(collision);
    const changes = git(
      'diff',
      '--no-renames',
      '--name-status',
      'HEAD',
      hash,
      '--',
      'data',
      'uploads',
      'backup',
      '.env'
    );
    removed = changes
      ? changes.split('\n').map((line) => (line.startsWith('D\t') ? line.slice(2) : null))
      : [];
    if (removed.some((rel) => !first || !legacyFiles.has(rel)))
      return skip('데이터 경로 변경은 수동 업데이트가 필요합니다.');
  } catch {
    return skip('원격 업데이트를 확인하지 못해 현재 버전으로 시작합니다.');
  }
  // Test the candidate in isolation before touching the running installation.
  const temp = fs.mkdtempSync(path.join(path.dirname(root), '.aletheia-check-'));
  const modules = path.join(root, 'node_modules'),
    previous = temp + '-previous';
  const built = path.join(temp, 'node_modules');
  let added = false;
  try {
    git('worktree', 'add', '--detach', temp, hash);
    added = true;
    try {
      verify(temp);
    } catch {
      return skip('새 버전 검증에 실패해 기존 버전을 유지합니다.');
    }
    const afterInstall = checkLocal();
    if (afterInstall) return skip(afterInstall);
    if (!fs.existsSync(built) || git('rev-parse', 'HEAD') !== old)
      return skip('설치 중 파일 변경을 감지했습니다.');
    const home = path.resolve(process.env.ALETHEIA_HOME || root);
    const existing = fs.existsSync(path.join(home, 'data/planner.db'));
    if (!first && existing && !fs.existsSync(path.join(temp, 'src/upgrade.js')))
      return skip('새 버전에 DB 검증 절차가 없습니다.');
    if (first && !fs.existsSync(path.join(temp, 'src/upgrade.js')))
      return skip('아직 새 업데이트 버전이 배포되지 않았습니다.');
    const saved = first ? snapshot(root, old) : null;
    const afterBackup = checkLocal();
    if (afterBackup) return skip(afterBackup);
    if (git('rev-parse', 'HEAD') !== old) return skip('백업 중 파일 변경을 감지했습니다.');
    if (fs.existsSync(modules)) fs.renameSync(modules, previous);
    try {
      fs.renameSync(built, modules);
      git('merge', '--ff-only', '--no-overwrite-ignore', hash);
      // These legacy paths are now ignored. Keep the original local copies in place.
      for (const rel of removed) {
        const file = path.join(root, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.copyFileSync(path.join(saved, rel), file, fs.constants.COPYFILE_EXCL);
      }
      if (existing) {
        // No server or network. SQLite rolls the migration back before code is reverted.
        execFileSync(process.execPath, ['src/db.js'], {
          cwd: root,
          stdio: 'inherit',
          env: { ...process.env, ALETHEIA_HOME: home, ALETHEIA_TEST_MEMORY: '0' },
        });
      }
    } catch (error) {
      const promoted = git('rev-parse', 'HEAD') === hash;
      if (promoted) {
        if (git('branch', '--show-current') !== 'main' || dirty() || error.signal)
          throw Error('자동 복구 중 변경 또는 실행 중단 감지. 보존한 모듈: ' + previous, {
            cause: error,
          });
        git('reset', '--keep', old);
      }
      if (!fs.existsSync(built) && fs.existsSync(modules)) fs.renameSync(modules, built);
      if (fs.existsSync(previous)) fs.renameSync(previous, modules);
      if (promoted) return skip('DB 업데이트 실패로 이전 코드와 의존성을 복구했습니다.');
      throw error;
    }
    fs.rmSync(previous, { recursive: true, force: true });
    console.log('[update] ' + hash);
    return true;
  } finally {
    if (added) git('worktree', 'remove', '--force', temp);
    else fs.rmSync(temp, { recursive: true, force: true });
  }
}
function verifyCandidate(cwd) {
  for (const step of ['ci', 'test']) {
    const cli = process.env.npm_execpath;
    const win = process.platform === 'win32';
    const exe = cli ? process.execPath : win ? 'cmd.exe' : 'npm';
    const args = cli ? [cli, step] : win ? ['/d', '/c', 'npm', step] : [step];
    execFileSync(exe, args, {
      cwd,
      stdio: 'inherit',
      env: { ...process.env, ALETHEIA_HOME: cwd, ALETHEIA_AUTO_UPDATE: '0' },
    });
  }
}

async function run(root, first) {
  if (
    first &&
    (process.env.ALETHEIA_HOME ||
      process.env.TEAM_PEERS_DB ||
      process.env.TEAM_SETTINGS_JSON ||
      process.env.TEAM_PEERS_CSV)
  )
    throw Error('첫 업데이트 도구는 기본 데이터 경로만 지원합니다.');
  if (
    first &&
    (!fs.existsSync(path.join(root, '.git')) || !fs.existsSync(path.join(root, 'src/server.js')))
  )
    throw Error('파일을 기존 Aletheia 폴더(package.json 옆)에 놓고 실행하세요.');
  const port = Number(process.env.PORT) || 3000;
  const guard = require('node:net').createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    guard.once('error', () => reject(Error(port + ' 포트 사용 중. 서버를 종료한 뒤 다시 실행하세요.')));
    guard.listen(port, '127.0.0.1', resolve);
  });
  try {
    console.log('[update] GitHub main 확인 중');
    const changed = update(root, verifyCandidate, official, first);
    if (!changed && first && fs.existsSync(path.join(root, 'src/upgrade.js')))
      console.log('[update] 현재 설치된 버전을 실행합니다.');
  } finally {
    await new Promise((resolve) => guard.close(resolve));
  }
  if (!first) return;
  if (!fs.existsSync(path.join(root, 'src/upgrade.js')))
    throw Error('첫 업데이트가 적용되지 않았습니다. 기존 설치를 유지합니다.');
  // Run the normal entry point, including pending restore handling. No second fetch.
  const child = require('node:child_process').spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, HOST: process.env.HOST || '0.0.0.0', ALETHEIA_OPEN_BROWSER: '1' },
  });
  child.on('exit', (code) => {
    process.exitCode = code ?? 1;
  });
}

if (require.main === module) {
  if (
    process.argv.includes('--if-enabled') &&
    (process.env.ALETHEIA_AUTO_UPDATE === '0' || process.env.ALETHEIA_OFFLINE === '1')
  )
    process.exit(0);
  run(path.resolve(__dirname, '../..'), false).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
module.exports = update;
