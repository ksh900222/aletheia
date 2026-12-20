'use strict';
const { chromium } = require('playwright');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-ep-'));
Object.assign(process.env, {
  ALETHEIA_TEST_MEMORY: '1',
  ALETHEIA_HOME: root,
  ALETHEIA_TEST_UPLOADS: root,
  TEAM_SETTINGS_JSON: path.join(root, 'settings.json'),
  ALETHEIA_EP_DB: path.join(root, 'ep_demo.sqlite3'),
});
delete process.env.ALETHEIA_LEGACY_TEAM;
fs.writeFileSync(process.env.TEAM_SETTINGS_JSON, '{}');
const external = new (require('better-sqlite3'))(process.env.ALETHEIA_EP_DB);
external.exec(fs.readFileSync(path.join(__dirname, '../../test/fixtures/ep-demo.sql'), 'utf8'));
const app = require('../../src/server'),
  db = require('../../src/db');
const server = app.listen(0, '127.0.0.1');
(async () => {
  let browser;
  try {
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const { id } = require('../../src/projects/model').save({ title: 'VnV', alias: '예시' });
    await require('../../src/work/access').upsert('reader', 'pass-reader-ep-1234', 'read', [id]);
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1420, height: 960 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await page.route('**/*', (r) =>
      r.request().url().startsWith(base) ? r.continue() : r.abort()
    );
    await page.goto(base);
    await page.click('#ep-link');
    await page.click('#connect');
    await page.getByText('읽기 전용으로 연결했습니다.').waitFor();
    await page.click('#settings');
    async function april() {
      await page.fill('#month', '2026-04');
      await page.click('[value="2026-04-06"]');
      assert.equal(await page.locator('#grid button').count(), 30);
      assert.match(await page.innerText('#detail'), /예시 회의 <A>/);
    }
    await april();
    assert.match(await page.innerText('#totals'), /17시간 0분[\s\S]*18시간 30분[\s\S]*16시간 15분/);
    if (process.env.EP_DEMO_SCREENSHOT) {
      await page.locator('h1').evaluate((el) => el.append(' · 예시 데이터'));
      await page.screenshot({ path: process.env.EP_DEMO_SCREENSHOT, fullPage: true });
    }
    await page.click('[value="2026-04-08"]');
    assert.match(await page.innerText('#detail'), /최종 퇴장 미확인/);
    await page.click('[value="2026-04-11"]');
    assert.match(await page.innerText('#detail'), /이전 기록/);
    external.exec("UPDATE records SET title='새 시간표' WHERE id=11");
    await page.click('#reload');
    await page
      .getByText(/새 시간표/)
      .first()
      .waitFor();
    external.exec("UPDATE records SET title='예시 회의 <A>' WHERE id=11");
    // Model another approved PC going offline, then returning with fresh records.
    const net = require('../../src/projects/transport');
    const peer = net.identity(path.join(root, 'own-peer.pem'));
    const ownId = net.hex(16);
    db.prepare("INSERT INTO personal_profile VALUES(1,?,'owner',?,0,1)").run(net.hex(16), peer.pub);
    db.prepare(
      "INSERT INTO personal_devices VALUES(?,?,'127.0.0.1','owner','approved',0,1,'child')"
    ).run(ownId, peer.pub);
    const original = net.request;
    let online = true;
    net.request = async (keys, d, body) => {
      assert.equal(body.part, 'ep');
      if (!online) throw new DOMException('timed out', 'TimeoutError');
      return require('../../src/ep/source').personalMonth(body.month);
    };
    await page.reload();
    await page.selectOption('#source', 'personal-' + ownId);
    await april();
    online = false;
    await page.click('#reload');
    await page
      .locator('#notice')
      .getByText(/오프라인 · 마지막으로 받은 근무표/)
      .waitFor();
    assert.match(await page.innerText('#detail'), /최초 입장/);
    online = true;
    external.exec("UPDATE records SET title='온라인 갱신' WHERE id=11");
    await page.click('#reload');
    await page
      .locator('#detail')
      .getByText(/온라인 갱신/)
      .waitFor();
    assert.doesNotMatch(await page.innerText('#notice'), /오프라인/);
    external.exec("UPDATE records SET title='예시 회의 <A>' WHERE id=11");
    net.request = original;
    require('../../src/team/peerWatcher').getLocalIPs = () => new Set();
    await page.goto(base);
    await page.fill('input[name=name]', 'reader');
    await page.fill('input[name=password]', 'pass-reader-ep-1234');
    await page.click('form button');
    await page.click('#ep');
    await page.setViewportSize({ width: 380, height: 760 });
    await april();
    assert.doesNotMatch(await page.innerText('body'), /출입|외출|실근무|근태|17:30/);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await require('../../src/ep/source').configure('disconnect');
    await page.click('#reload');
    await page.getByText('공개된 EP 근무표가 없습니다.').waitFor();
    assert.equal(await page.innerText('#grid'), '');
    assert.deepEqual(errors, []);
    console.log('EP owner and viewer passed');
  } finally {
    await browser?.close();
    server.close();
    external.close();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
