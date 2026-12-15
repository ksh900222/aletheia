const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');
const update = require('../tools/windows/update.cjs');
test(
  'updater tests candidate, skips failed builds and dirty working trees, preserves data',
  { skip: spawnSync('git', ['--version']).status !== 0 },
  (t) => {
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aletheia-update-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const source = path.join(root, 'source'),
      local = path.join(root, 'local');
    const originalHome = process.env.ALETHEIA_HOME;
    process.env.ALETHEIA_HOME = local;
    t.after(() => {
      if (originalHome === undefined) delete process.env.ALETHEIA_HOME;
      else process.env.ALETHEIA_HOME = originalHome;
    });
    const git = (cwd, ...args) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.invalid',
          '-c',
          'commit.gpgsign=false',
          ...args,
        ],
        { cwd, stdio: 'pipe' }
      );
    git(root, 'init', '-b', 'main', source);
    const write = (dir, file, text) => fs.writeFileSync(path.join(dir, file), text);
    const read = (file) => fs.readFileSync(path.join(local, file), 'utf8');
    write(source, '.gitignore', 'node_modules/\ndata/\n');
    write(source, 'app', 'old');
    git(source, 'add', '.');
    git(source, 'commit', '-m', 'first');
    git(root, 'clone', source, local);
    fs.mkdirSync(path.join(local, 'data'));
    write(local, 'data/file', 'user');
    fs.mkdirSync(path.join(local, 'node_modules'));
    write(local, 'node_modules/file', 'old');
    write(source, 'app', 'next');
    git(source, 'commit', '-am', 'second');
    assert.equal(
      update(
        local,
        () => {
          throw Error('candidate failed');
        },
        /source$/
      ),
      false
    );
    assert.equal(read('app'), 'old');
    assert.equal(read('node_modules/file'), 'old');
    const verify = (dir) => {
      fs.mkdirSync(path.join(dir, 'node_modules'));
      write(dir, 'node_modules/file', 'new');
    };
    assert.equal(update(local, verify, /source$/), true);
    assert.equal(read('node_modules/file'), 'new');
    assert.equal(read('app'), 'next');
    assert.equal(read('data/file'), 'user');
    write(local, 'node_modules/file', 'working');
    write(local, 'data/planner.db', 'original');
    fs.mkdirSync(path.join(source, 'src'));
    write(source, 'src/db.js', 'process.exit(1)');
    write(source, 'src/upgrade.js', '// validation');
    write(source, 'app', 'broken');
    git(source, 'add', '.');
    git(source, 'commit', '-m', 'failed migration');
    const prior = git(local, 'rev-parse', 'HEAD').toString();
    assert.equal(update(local, verify, /source$/), false);
    assert.equal(git(local, 'rev-parse', 'HEAD').toString(), prior);
    assert.equal(read('app'), 'next');
    assert.equal(read('node_modules/file'), 'working');
    assert.equal(read('data/planner.db'), 'original');
    write(source, 'app', 'fixed');
    write(source, 'src/db.js', 'process.exit(0)');
    git(source, 'commit', '-am', 'successful migration');
    assert.equal(update(local, verify, /source$/), true);
    assert.equal(read('app'), 'fixed');
    assert.equal(read('node_modules/file'), 'new');
    write(local, 'app', 'mine');
    assert.equal(update(local, verify, /source$/), false);
    assert.equal(read('app'), 'mine');
  }
);

test(
  'first-run backup protects Git-tracked data on both rollback and successful promotion',
  { skip: spawnSync('git', ['--version']).status !== 0 },
  (t) => {
    const base = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'first upgrade '));
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const src = path.join(base, 'source'),
      local = path.join(base, 'local');
    const savedHome = process.env.ALETHEIA_HOME;
    process.env.ALETHEIA_HOME = local;
    t.after(() => {
      if (savedHome === undefined) delete process.env.ALETHEIA_HOME;
      else process.env.ALETHEIA_HOME = savedHome;
    });
    const git = (cwd, ...args) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.invalid',
          '-c',
          'commit.gpgsign=false',
          ...args,
        ],
        { cwd, stdio: 'pipe' }
      );
    git(base, 'init', '-b', 'main', src);
    const put = (dir, rel, value) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), value);
    };
    const csv = 'data/team_peers.csv',
      archive = 'backup/20260506_140025/planner.db';
    put(src, '.gitignore', 'node_modules/\ndata/\nbackup/\nuploads/\n');
    put(src, csv, 'team');
    put(src, archive, 'old');
    git(src, 'add', '-f', '.');
    git(src, 'commit', '-m', 'legacy');
    git(base, 'clone', src, local);
    put(local, 'data/planner.db', 'sqlite');
    put(local, 'uploads/한글', 'sample');
    put(local, 'Update-Aletheia.command', 'script');
    git(src, 'rm', csv, archive);
    put(src, 'src/upgrade.js', '// upgrade');
    put(src, 'src/db.js', 'process.exit(1)');
    git(src, 'add', '.');
    git(src, 'commit', '-m', 'broken');
    const perform = () => update(local, (dir) => put(dir, 'node_modules/new', '1'), /source$/, true);
    const personal = ['note.py', '근무 시간.xlsx', 'public/app.js.bak', 'src/server.js.bak-10_115'];
    for (const file of personal) put(local, file, 'mine');
    const checkPersonal = () => {
      for (const file of personal) assert.equal(fs.readFileSync(path.join(local, file), 'utf8'), 'mine');
    };
    put(local, 'src/upgrade.js', 'personal');
    assert.equal(perform(), false);
    assert.equal(fs.readFileSync(path.join(local, 'src/upgrade.js'), 'utf8'), 'personal');
    assert.ok(!fs.readdirSync(base).some((f) => f.startsWith('Aletheia-backup-')));
    fs.unlinkSync(path.join(local, 'src/upgrade.js'));
    assert.equal(perform(), false);
    checkPersonal();
    assert.ok(!fs.existsSync(path.join(local, 'src/upgrade.js')));
    assert.equal(fs.readFileSync(path.join(local, csv), 'utf8'), 'team');
    put(src, 'src/db.js', 'process.exit(0)');
    git(src, 'commit', '-am', 'fixed');
    assert.equal(perform(), true);
    checkPersonal();
    const copies = fs.readdirSync(base).filter((f) => f.startsWith('Aletheia-backup-'));
    assert.equal(copies.length, 2);
    for (const folder of [local, ...copies.map((f) => path.join(base, f))]) {
      for (const [file, value] of [
        [csv, 'team'],
        [archive, 'old'],
        ['uploads/한글', 'sample'],
        ['data/planner.db', 'sqlite'],
      ])
        assert.equal(fs.readFileSync(path.join(folder, file), 'utf8'), value);
    }
  }
);
