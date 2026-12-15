const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { bind } = require('../src/desktop');

test(
  'desktop avoids other servers, reuses a running app and preserves data on restart',
  { timeout: 30000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'Aletheia 예시 '));
    const other = http.createServer((req, res) => res.end('other'));
    const running = new Set();
    t.after(async () => {
      for (const child of running) child.kill();
      other.close();
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    });
    assert.ok(await bind(other, 0));
    const unrelated = other.address().port;
    fs.writeFileSync(path.join(root, '.desktop-port'), String(unrelated));
    const env = { ...process.env, ALETHEIA_HOME: root, ALETHEIA_NO_BROWSER: '1', ALETHEIA_OFFLINE: '1' };
    for (const name of [
      'ALETHEIA_TEST_MEMORY',
      'ALETHEIA_TEST_UPLOADS',
      'TEAM_SETTINGS_JSON',
      'TEAM_PEERS_DB',
      'TEAM_PEERS_CSV',
      'TEAM_SELF_NAME',
      'ALETHEIA_ACK',
    ])
      delete env[name];
    async function start() {
      const child = spawn(
        process.execPath,
        ['-e', 'require(process.argv[1]).launch({ephemeral:true})', require.resolve('../src/desktop')],
        {
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      running.add(child);
      const exit = once(child, 'exit').then(([code]) => {
        running.delete(child);
        return code;
      });
      let output = '';
      child.stdout.on('data', (b) => {
        output += b;
      });
      child.stderr.on('data', (b) => {
        output += b;
      });
      for (let i = 0; i < 500; i++) {
        const match = output.match(/(READY|REOPEN) (http:\/\/127\.0\.0\.1:\d+)\r?\n/);
        if (match) return { kind: match[1], url: match[2], exit };
        if (child.exitCode !== null) break;
        await wait(20);
      }
      throw Error(
        'desktop startup failed · exit=' + child.exitCode + ' · ' + (output || 'no output after 10s')
      );
    }
    const first = await start();
    assert.equal(first.kind, 'READY');
    const { url } = first;
    assert.notEqual(url, 'http://127.0.0.1:' + unrelated);
    const quit = async (proc) => {
      const res = await fetch(url + '/api/desktop/quit', {
        method: 'POST',
        headers: { Origin: url, 'X-Aletheia': 'quit' },
      });
      assert.equal(res.status, 204);
      assert.equal(await proc.exit, 0);
    };
    assert.equal((await (await fetch(url + '/api/auth/me')).json()).desktop, true);
    assert.equal((await fetch(url + '/api/desktop/quit', { method: 'POST' })).status, 403);
    const add = await fetch(url + '/api/categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '보존 확인' }),
    });
    assert.equal(add.status, 201);
    assert.ok(fs.existsSync(path.join(root, 'data', 'planner.db')));
    const again = await start();
    assert.equal(again.kind, 'REOPEN');
    assert.equal(again.url, url);
    assert.equal(await again.exit, 0);
    await quit(first);
    const next = await start();
    assert.equal(next.url, url);
    assert.equal((await (await fetch(url + '/api/categories')).json())[0].name, '보존 확인');
    await quit(next);
  }
);
