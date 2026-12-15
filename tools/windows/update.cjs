const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const official = /^(?:https:\/\/github\.com\/|git@github\.com:)ksh900222\/aletheia(?:\.git)?$/i;
function update(root, verify, allowed = official) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      timeout: 90000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }).trim();
  const skip = (message) => {
    console.warn('[update] ' + message);
    return false;
  };
  let hash, old;
  try {
    if (git('branch', '--show-current') !== 'main' || git('status', '--porcelain'))
      return skip('main 브랜치의 깨끗한 작업 폴더에서만 업데이트합니다.');
    if (!allowed.test(git('remote', 'get-url', 'origin'))) return skip('공식 저장소가 아닙니다.');
    git('fetch', '--no-tags', 'origin', 'refs/heads/main');
    hash = git('rev-parse', 'FETCH_HEAD');
    old = git('rev-parse', 'HEAD');
    if (hash === old) return false;
    if (fs.existsSync(path.join(process.env.ALETHEIA_HOME || root, 'data/vault/pending')))
      return skip('예약된 백업 복원을 먼저 진행합니다.');
    git('merge-base', '--is-ancestor', 'HEAD', hash);
    if (git('diff', '--name-only', 'HEAD', hash, '--', 'data', 'uploads', 'backup', '.env'))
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
    if (
      !fs.existsSync(built) ||
      git('status', '--porcelain') ||
      git('rev-parse', 'HEAD') !== old ||
      git('branch', '--show-current') !== 'main'
    )
      return skip('설치 중 파일 변경을 감지했습니다.');
    const home = path.resolve(process.env.ALETHEIA_HOME || root);
    const existing = fs.existsSync(path.join(home, 'data/planner.db'));
    if (existing && !fs.existsSync(path.join(temp, 'src/upgrade.js')))
      return skip('새 버전에 DB 검증 절차가 없습니다.');
    if (fs.existsSync(modules)) fs.renameSync(modules, previous);
    try {
      fs.renameSync(built, modules);
      git('merge', '--ff-only', '--no-overwrite-ignore', hash);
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
        if (git('branch', '--show-current') !== 'main' || git('status', '--porcelain') || error.signal)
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
if (require.main === module) {
  if (process.argv.includes('--if-enabled') && process.env.ALETHEIA_AUTO_UPDATE !== '1') process.exit(0);
  if (!process.env.npm_execpath) throw Error('npm run update-on-start 로 실행하세요.');
  update(path.resolve(__dirname, '../..'), (cwd) => {
    for (const step of ['ci', 'test'])
      execFileSync(process.execPath, [process.env.npm_execpath, step], {
        cwd,
        stdio: 'inherit',
        env: { ...process.env, ALETHEIA_HOME: cwd, ALETHEIA_AUTO_UPDATE: '0' },
      });
  });
}
module.exports = update;
