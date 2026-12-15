// Pass the local executable (not the .deb container) to smoke-test a built release.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const run = require('node:util').promisify(execFile);
const wait = require('node:timers/promises').setTimeout;

(async () => {
  const app = path.resolve(process.argv[2]);
  const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'Aletheia desktop 한글 '));
  const env = { ...process.env, ALETHEIA_HOME: home, ALETHEIA_NO_BROWSER: '1', ALETHEIA_OFFLINE: '1' };
  for (const k of [
    'ALETHEIA_TEST_MEMORY',
    'ALETHEIA_TEST_UPLOADS',
    'TEAM_PEERS_DB',
    'TEAM_SETTINGS_JSON',
    'TEAM_PEERS_CSV',
    'TEAM_SELF_NAME',
    'NODE_PATH',
    'NODE_OPTIONS',
  ])
    delete env[k];
  const launch = () => run(app, [], { env, timeout: 90000 });
  const log = () => fs.readFileSync(path.join(home, 'desktop.log'), 'utf8');
  let url, browser;
  const stop = async () => {
    if (!url) return;
    await fetch(url + '/api/desktop/quit', {
      method: 'POST',
      headers: { Origin: url, 'X-Aletheia': 'quit' },
    }).catch(() => {});
    await wait(350);
  };
  try {
    await launch();
    url = 'http://127.0.0.1:' + fs.readFileSync(path.join(home, '.desktop-port'), 'utf8');
    assert.ok(log().includes('READY ' + url));
    const call = async (route, body) => {
      const r = await fetch(
        url + '/api/' + route,
        body
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }
          : {}
      );
      assert.ok(r.ok, route + ' ' + r.status);
      return r;
    };
    await call('categories', { name: '업무' });
    await call('schedules', {
      title: '오프라인 설치',
      category_id: 1,
      planned_start: '2026-12-16',
      planned_end: '2026-12-17',
    });
    await call('work/admin/backup', {});
    assert.equal((await (await call('work/excel')).arrayBuffer()).byteLength > 200, true);
    await launch();
    assert.ok(log().includes('REOPEN ' + url));
    browser = await chromium.launch();
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.route('**/*', (r) => (r.request().url().startsWith(url) ? r.continue() : r.abort()));
    await page.goto(url);
    await page.waitForSelector('#work-link:visible');
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: '앱 종료' }).click();
    await page.getByText('Aletheia를 종료했습니다.', { exact: false }).waitFor();
    await browser.close();
    browser = null;
    await wait(400);
    await assert.rejects(fetch(url + '/api/health'));
    await launch();
    assert.equal((await (await call('schedules')).json())[0].title, '오프라인 설치');
    assert.equal(fs.readdirSync(path.join(home, 'runtime')).length, 1);
    assert.equal((await (await call('work/admin')).json()).backups.items.length, 1);
    console.log(
      'Desktop binary passed: offline setup, reuse, database, backup, Excel, browser quit and restart'
    );
  } catch (err) {
    if (fs.existsSync(path.join(home, 'desktop.log'))) console.error(log());
    throw err;
  } finally {
    if (browser) await browser.close();
    await stop();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
