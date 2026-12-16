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
    const model = require('../../src/projects/model');
    const { id } = model.save({ title: 'abc', alias: '담당자' });
    const extra = model.save({ title: 'VnV', alias: '담당자' });
    const frozen = model.save({ title: '동결된 프로젝트', alias: '담당자' });
    db.prepare('INSERT INTO project_freezes VALUES(?,?,?,?)').run(
      frozen.id,
      '2026-01-01',
      '{}',
      JSON.stringify({ captured: '2026-01-01', members: [], rows: [], privateRows: [] })
    );
    db.exec(`INSERT INTO reports(report_date,body) VALUES('2026-12-16','리포트 내용');
   INSERT INTO local_reports VALUES(1,${id});
   INSERT INTO attachments(report_id,kind,path,display_name) VALUES(1,'upload','example','자료.txt');`);
    fs.writeFileSync(path.join(root, 'example'), 'downloaded');
    await owner.goto(base);
    await owner.click('#projects-link');
    await owner.click('[data-key=admin]');
    await owner.fill('input[name="name"]', 'reader');
    await owner.fill('input[name="password"]', 'test-pass-for-viewer');
    const picker = owner.locator('.account-projects');
    const toggle = picker.locator('summary');
    const first = picker.locator('input[value="' + id + '"]');
    const second = picker.locator('input[value="' + extra.id + '"]');
    assert.equal(await toggle.innerText(), '공개할 프로젝트');
    assert.equal(await first.isVisible(), false);
    await toggle.click();
    assert.equal(await picker.locator('input').count(), 2);
    await first.check();
    await second.check();
    assert.equal(await toggle.innerText(), 'abc 외 1개');
    await owner.keyboard.press('Escape');
    assert.equal(await first.isVisible(), false);
    await owner.click('form button.main');
    await owner.getByText('abc, VnV', { exact: true }).waitFor();
    await owner.setViewportSize({ width: 380, height: 760 });
    await owner.fill('input[name="name"]', 'reader');
    await owner.fill('input[name="password"]', 'test-pass-for-viewer');
    await toggle.click();
    await first.check();
    await second.check();
    await second.uncheck();
    assert.equal(await toggle.innerText(), 'abc');
    const bounds = await picker.locator('[role=group]').boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 380);
    await owner.click('input[name="name"]');
    assert.equal(await first.isVisible(), false);
    const saved = owner.waitForResponse((r) => r.url().endsWith('/api/work/admin/account'));
    await owner.click('form button.main');
    assert.ok((await saved).ok());
    await owner.getByRole('cell', { name: 'abc', exact: true }).waitFor();
    // The editor's private machine details never travel in a viewer snapshot.
    db.prepare('INSERT INTO personal_profile VALUES(1,?,?,?,0,0)').run(
      'a'.repeat(32),
      '담당자',
      'local'
    );
    require('../../src/projects/personalReports').store(1, '리포트 내용', [
      { at: Date.now(), slot: 0, text: '리포트 내용' },
    ]);
    const report = await (await owner.request.get(base + '/api/reports/1')).json();
    assert.equal(report.personalSources[0].machine.hostname, os.hostname());
    // Simulate the remote browser on loopback with the same isolated server.
    require('../../src/team/peerWatcher').getLocalIPs = () => new Set();
    await viewer.goto(base);
    await viewer.fill('input[name=name]', 'reader');
    await viewer.fill('input[name=password]', 'test-pass-for-viewer');
    await viewer.click('form button');
    await viewer.waitForSelector('article');
    assert.equal(await viewer.innerText('#projects'), 'abc');
    assert.match(await viewer.innerText('#content'), /리포트 내용/);
    const visible = await (await viewer.request.get(base + '/view/' + id)).text();
    assert.doesNotMatch(visible, /personalSources|hostname/);
    assert.equal(visible.includes(report.personalSources[0].machine.id), false);
    for (const url of ['/api/reports/1', '/api/work/projects/devices'])
      assert.equal((await viewer.request.get(base + url)).status(), 403);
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
