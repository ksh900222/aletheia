// Run two independent servers, each with its own SQLite DB. Both the planner
// and the encrypted feed are restricted to ephemeral loopback ports here.
const { fork } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
if (process.argv[2] === 'member') {
  const home = process.argv[3];
  Object.assign(process.env, {
    ALETHEIA_TEST_MEMORY: '1',
    ALETHEIA_HOME: home,
    ALETHEIA_TEST_UPLOADS: home,
    TEAM_SETTINGS_JSON: path.join(home, 'settings.json'),
  });
  fs.writeFileSync(process.env.TEAM_SETTINGS_JSON, '{}');
  const net = require('../../src/projects/transport');
  const original = net.serve,
    read = net.read;
  net.addresses = () => ['127.0.0.1'];
  net.serve = (fn) => {
    const s = original(fn),
      listen = s.listen.bind(s);
    s.listen = (port, ip, cb) =>
      listen(0, '127.0.0.1', () => {
        process.send(s.address().port);
        cb();
      });
    return s;
  };
  const peerPort = +process.argv[4];
  net.read = (code) => {
    assert.ok(peerPort);
    return read(code, peerPort);
  };
  const app = require('../../src/server');
  const server = app.listen(0, '127.0.0.1', () => process.send(server.address().port));
  process.on('disconnect', () => process.exit(0));
} else {
  const { chromium } = require('playwright');
  const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aletheia-peers-'));
  const children = [],
    errors = [];
  let browser;
  async function member(name, port = 0) {
    const dir = path.join(temp, name);
    fs.mkdirSync(dir);
    const child = fork(__filename, ['member', dir, String(port)], { silent: true });
    child.stderr.pipe(process.stderr);
    children.push(child);
    const base = 'http://127.0.0.1:' + (await once(child, 'message'))[0];
    const p = await browser.newPage({ viewport: { width: 1440, height: 980 } });
    p.setDefaultTimeout(5500);
    p.on('pageerror', (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    p.on('dialog', (d) => d.accept());
    await p.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()));
    const post = async (route, data) => {
      const result = await p.request.post(base + '/api/' + route, { data });
      assert.ok(result.ok(), await result.text());
    };
    const day = (n) => new Date(Date.now() + 9 * 3600000 + 86400000 * n).toISOString().slice(0, 10);
    await post('categories', { name: '검증 프로젝트' });
    for (const title of [name === '설계' ? '부품 설계' : '시제품 시험', '공유하지 않을 개인 일정']) {
      await post('schedules', { title, category_id: 1, planned_start: day(0), planned_end: day(3) });
    }
    await p.goto(base);
    await p.click('#projects-link');
    await p.fill('#project-editor [name=title]', '시제품 개발');
    await p.fill('#project-editor [name=alias]', name);
    await p.check('#project-editor [name=items][value="1"]');
    await p.click('#project-editor button');
    await p.waitForSelector('#issue');
    return { child, p, base };
  }
  (async () => {
    browser = await chromium.launch();
    const a = await member('설계');
    const opened = once(a.child, 'message');
    await a.p.fill('#issue [name=label]', '시험 담당');
    await a.p.click('#issue button');
    await a.p.waitForSelector('#grant-code input');
    const b = await member('검증', (await opened)[0]);
    const p = b.p;
    await p.fill('#join input', await a.p.inputValue('#grant-code input'));
    await p.click('#join button');
    await p.waitForSelector('#net-people .ok');
    assert.equal(await p.locator('#net-timeline tbody tr').count(), 2);
    assert.doesNotMatch(await p.innerText('#net-timeline'), /공유하지/);
    await p.selectOption('#add-edge [name=remote]', { index: 1 });
    await p.selectOption('#add-edge [name=local]', '1');
    await p.click('#add-edge button');
    await p.waitForSelector('[data-op=preview]');
    if (process.env.PROJECT_PREVIEW) await p.screenshot({ path: process.env.PROJECT_PREVIEW });
    await p.click('[data-op=keep]');
    await p.click('[data-op=reopen]');
    const start = async (x) =>
      (await (await x.p.request.get(x.base + '/api/schedules/1')).json()).planned_start;
    const old = await start(b);
    await p.click('[data-op=preview]');
    await p.waitForSelector('[data-op=apply]');
    assert.equal(await start(b), old);
    await p.click('[data-op=apply]');
    await p.waitForFunction(() =>
      document.querySelector('#edge-list')?.textContent.includes('변경 필요 없음')
    );
    assert.notEqual(await start(b), old);
    assert.equal(await start(a), old);
    await p.click('#analyze');
    await p.waitForSelector('#to-links');
    assert.equal(await p.locator('#drill tbody tr').count(), 2);
    await p.click('#to-links');
    await p.setViewportSize({ width: 390, height: 810 });
    await p.waitForSelector('#net-people .ok');
    assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth + 1));
    await a.p.click('[data-stop]');
    await a.p.waitForFunction(
      () => document.querySelector('#issue') && !document.querySelector('[data-stop]')
    );
    await p.click('#update-links');
    await p.waitForSelector('#net-people .warn');
    assert.equal(await p.locator('#net-timeline tbody tr').count(), 1);
    await p.click('[data-disconnect]');
    await p.waitForFunction(
      () => document.querySelector('#net-people') && !document.querySelector('[data-disconnect]')
    );
    assert.deepEqual(errors, []);
    console.log(
      'Two desktops passed: sharing scope, member timeline, preview, keep, reopen, consent, owner isolation, dashboard, mobile, stop and disconnect'
    );
  })()
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(async () => {
      await browser?.close();
      for (const child of children) child.kill();
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
    });
}
