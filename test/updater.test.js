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
    write(local, 'app', 'mine');
    assert.equal(update(local, verify, /source$/), false);
    assert.equal(read('app'), 'mine');
  }
);
