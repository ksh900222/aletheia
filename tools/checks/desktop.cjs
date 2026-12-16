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
    const working = fs.readFileSync(path.join(home, '.last-good'), 'utf8');
    assert.match(working, /^[a-f0-9]{20}$/);
    assert.ok(fs.existsSync(path.join(home, 'runtime', working, '.ready')));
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
    const lan = Object.values(require('node:os').networkInterfaces())
      .flat()
      .find((n) => n.family === 'IPv4' && !n.internal);
    if (lan) {
      const local = await fetch(url.replace('127.0.0.1', lan.address) + '/api/auth/me');
      assert.equal(local.status, 200);
      assert.equal((await local.json()).isOwner, true);
      console.log('Desktop LAN address passed');
    }
    await call('categories', { name: '업무' });
    await call('schedules', {
      title: '오프라인 설치',
      category_id: 1,
      planned_start: '2026-12-16',
      planned_end: '2026-12-17',
    });
    assert.equal((await (await call('work/admin')).json()).autoUpdate, true);
    await call('work/admin/updates', { id: 'off' });
    assert.ok(fs.existsSync(path.join(home, '.updates-disabled')));
    await call('work/admin/updates', { id: 'on' });
    assert.ok(!fs.existsSync(path.join(home, '.updates-disabled')));
    await call('work/admin/backup', {});
    assert.equal((await (await call('work/excel')).arrayBuffer()).byteLength > 200, true);
    await launch();
    assert.ok(log().includes('REOPEN ' + url));
    browser = await chromium.launch();
    // Exercise the real browser clipboard only on a disposable CI runner.
    if (process.env.CI === 'true' && lan) {
      const remote = await browser.newPage();
      remote.setDefaultTimeout(10000);
      const origin = url.replace('127.0.0.1', lan.address);
      const example = 'AL2:clipboard-test:' + '1234567890'.repeat(14);
      const expires = Date.now() + 600000;
      const network = { addresses: [lan.address], devices: [], projects: [], expires };
      await remote.route('**/*', (r) => {
        const u = new URL(r.request().url());
        if (u.origin !== origin) return r.abort();
        if (u.pathname === '/api/work/projects/invite')
          return r.fulfill({ json: { code: example, expires } });
        if (['/api/work/projects', '/api/work/projects/devices'].includes(u.pathname))
          return r.fulfill({ json: network });
        return r.continue();
      });
      await remote.goto(origin + '/work.html#devices');
      assert.equal(await remote.evaluate(() => !!navigator.clipboard), false);
      await remote.fill('#issue [name=name]', '검증');
      await remote.click('#issue button');
      await remote.click('#grant-code button');
      await remote.getByText('연결 코드를 복사했습니다.').waitFor();
      const recipient = remote.locator('#join [name=code]');
      await recipient.press('Control+v');
      assert.ok((await recipient.inputValue()) === example, 'Full code should paste on the LAN page');
      console.log('LAN copy and paste passed with the Clipboard API unavailable');
      await remote.close();
    }
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.route('**/*', (r) => (r.request().url().startsWith(url) ? r.continue() : r.abort()));
    await page.goto(url);
    await page.waitForSelector('.topbar #work-link:visible');
    assert.equal(await page.innerText('#find-btn'), '검색');
    assert.equal(await page.locator('.layout-tools input[type=range]').count(), 0);
    for (const key of ['Control+k', 'Meta+k']) {
      await page.keyboard.press(key);
      await page.waitForSelector('#finder[open]');
      await page.keyboard.press('Escape');
    }
    const divider = page.getByRole('separator', { name: '사이드바 너비' });
    const sidebarWidth = async () => (await page.locator('.sidebar').boundingBox()).width;
    async function resizeSidebar(dx, expected) {
      const { x, y, width, height } = await divider.boundingBox();
      const cx = x + width / 2, cy = y + height / 2;
      assert.equal(cx, await sidebarWidth());
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + dx, cy + 20, { steps: 4 });
      assert.equal(await sidebarWidth(), expected);
      await page.mouse.up();
      assert.equal(await divider.getAttribute('aria-valuenow'), String(expected));
    }
    await resizeSidebar(90, 370);
    await page.reload();
    assert.equal(await sidebarWidth(), 370);
    await resizeSidebar(-200, 210);
    await resizeSidebar(300, 440);
    await divider.press('ArrowLeft');
    assert.equal(await sidebarWidth(), 430);
    await page.setViewportSize({ width: 390, height: 780 });
    await page.waitForFunction(() => document.querySelector('.sidebar').offsetWidth < 390);
    await page.setViewportSize({ width: 1280, height: 760 });
    await page.waitForFunction(() => document.querySelector('.sidebar').offsetWidth === 430);
    await resizeSidebar(-150, 280);
    console.log('Home search shortcuts, divider drag, bounds and remembered width passed');
    const navigation = page.locator('.topbar .project-nav a:visible');
    assert.deepEqual(await navigation.allTextContents(), ['연결 관리', '프로젝트', '프로젝트 분석']);
    async function brand() {
      const mark = page.locator('header .app-brand');
      assert.equal(await mark.locator('img').count(), 0);
      const icon = page.locator('link[rel=icon]');
      assert.equal(await icon.getAttribute('href'), '/favicon.jpeg');
      await icon.evaluate(async (link) => {
        const image = new Image();
        image.src = link.href;
        await image.decode();
      });
      return mark.evaluate((el) => {
        const css = getComputedStyle(el);
        return [el.innerText, css.fontFamily, css.fontSize, css.fontWeight,
          css.letterSpacing, css.textTransform, css.color, el.getBoundingClientRect().left];
      });
    }
    const homeBrand = await brand();
    for (const link of ['#devices-link', '#projects-link', '#work-link']) {
      await page.click(link);
      await page.waitForSelector('#nav button');
      assert.deepEqual(await page.locator('#nav button').allTextContents(), [
        '연결 관리', '프로젝트', '프로젝트 분석', '관리·복원',
      ]);
      assert.deepEqual(await brand(), homeBrand);
      await page.click('header a.app-brand');
      await page.waitForSelector('.topbar #work-link:visible');
    }
    console.log('Matching wordmark, tab favicon and home navigation passed');
    for (const width of [380, 1280]) {
      await page.setViewportSize({ width, height: 760 });
      assert.ok(await page.evaluate(() => {
        const header = document.querySelector('.topbar');
        const main = document.querySelector('.layout').getBoundingClientRect();
        return header.scrollWidth <= innerWidth && main.top >= header.getBoundingClientRect().bottom &&
          main.bottom <= innerHeight + 1;
      }));
    }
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
    await stop();

    // Exercise a rejected upgrade only in the disposable runtime. The launcher
    // must run the last healthy release with the original DB after rollback.
    const next = path.join(
      home,
      'runtime',
      working === 'a'.repeat(20) ? 'b'.repeat(20) : 'a'.repeat(20)
    );
    // Mirror only regular runtime files for the rollback fixture. The Windows
    // runner can terminate inside recursive cpSync on the packaged dependency tree.
    function copyRuntime(src, dest) {
      fs.mkdirSync(dest);
      for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const from = path.join(src, entry.name);
        const to = path.join(dest, entry.name);
        if (entry.isDirectory()) copyRuntime(from, to);
        else {
          assert.ok(entry.isFile());
          fs.copyFileSync(from, to);
        }
      }
    }
    console.log('Checking rollback in a disposable runtime');
    copyRuntime(path.join(home, 'runtime', working), next);
    console.log('Runtime fixture ready');
    const pkgPath = path.join(next, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const version = pkg.version;
    pkg.version = '999.0.0';
    fs.writeFileSync(pkgPath, JSON.stringify(pkg));
    fs.appendFileSync(
      path.join(next, 'src/projects/schema.js'),
      "\nconst install = module.exports; module.exports = db => { install(db); db.exec('DELETE FROM schedules'); };\n"
    );
    const node = path.join(next, process.platform === 'win32' ? 'node.exe' : 'node');
    const recovering = run(node, ['src/desktop.js'], { cwd: next, env, timeout: 30000 });
    recovering.catch(() => {});
    let recovered;
    for (let i = 0; i < 150; i++) {
      recovered = await fetch(url + '/api/auth/me')
        .then((r) => r.json())
        .catch(() => null);
      if (recovered?.recovered) break;
      await wait(100);
    }
    assert.ok(recovered?.recovered);
    assert.equal(recovered.version, version);
    assert.equal((await (await call('schedules')).json())[0].title, '오프라인 설치');
    assert.equal((await (await call('work/admin')).json()).backups.items[0].upgradeTo, pkg.version);
    await stop();
    await recovering;
    console.log(
      'Desktop binary passed: offline setup, reuse, database, backup, Excel, quit, restart and failed upgrade recovery'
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
