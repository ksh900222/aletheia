const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-viewer-'));
Object.assign(process.env, {
  ALETHEIA_HOME: root,
  ALETHEIA_TEST_MEMORY: '1',
  ALETHEIA_TEST_UPLOADS: root,
  TEAM_SETTINGS_JSON: path.join(root, 'settings.json'),
});
delete process.env.ALETHEIA_LEGACY_TEAM;
fs.writeFileSync(process.env.TEAM_SETTINGS_JSON, '{}');
const db = require('../../src/db'),
  app = require('../../src/server');
const server = app.listen(0, '127.0.0.1');
(async () => {
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    browser = await chromium.launch();
    const owner = await browser.newPage();
    const viewer = await browser.newPage({ viewport: { width: 380, height: 760 } });
    const errors = [];
    for (const p of [owner, viewer]) {
      p.setDefaultTimeout(6000);
      p.on('pageerror', (e) => errors.push(e.message));
      await p.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()));
    }
    const { id } = require('../../src/projects/model').save({ title: 'abc', alias: '담당자', ids: [] });
    db.exec(`INSERT INTO reports(report_date,body) VALUES('2026-12-16','리포트 내용');
   INSERT INTO local_reports VALUES(1,${id});
   INSERT INTO attachments(report_id,kind,path,display_name) VALUES(1,'upload','example','자료.txt');`);
    fs.writeFileSync(path.join(root, 'example'), 'downloaded');
    await owner.goto(base);
    await owner.click('#projects-link');
    await owner.click('[data-key=admin]');
    await owner.fill('input[name="name"]', 'reader');
    await owner.fill('input[name="password"]', 'test-pass-for-viewer');
    await owner.check('input[name="projects"]');
    await owner.click('form button.main');
    await owner.waitForSelector('button[data-op=revoke]');
    // Simulate the remote browser on loopback with the same isolated server.
    require('../../src/team/peerWatcher').getLocalIPs = () => new Set();
    await viewer.goto(base);
    await viewer.fill('input[name=name]', 'reader');
    await viewer.fill('input[name=password]', 'test-pass-for-viewer');
    await viewer.click('form button');
    await viewer.waitForSelector('article');
    assert.equal(await viewer.innerText('#projects'), 'abc');
    assert.match(await viewer.innerText('#content'), /리포트 내용/);
    const [file] = await Promise.all([viewer.waitForEvent('download'), viewer.click('article a')]);
    assert.equal(fs.readFileSync(await file.path(), 'utf8'), 'downloaded');
    await viewer.fill('textarea', '확인했습니다.');
    await viewer.click('article button');
    await viewer.getByText('reader · 확인했습니다.').waitFor();
    await viewer.click('#logout');
    await viewer.waitForURL('**/login.html');
    assert.deepEqual(errors, []);
    console.log(
      'LAN browser passed: owner account setup, scoped mobile login, attachment, comment and logout'
    );
  } finally {
    await browser?.close();
    server.closeAllConnections();
    server.close();
    db.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
