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
    await page.waitForSelector('.topbar #ep-link');
    assert.equal(await page.locator('#home-sidebar #ep-link').count(), 0);
    assert.equal(await page.innerText('#ep-link'), '내 근무표');
    if (process.env.EP_HOME_SCREENSHOT)
      await page.locator('.topbar').screenshot({ path: process.env.EP_HOME_SCREENSHOT });
    // 15:00 UTC is already the next day in Korea, regardless of the browser timezone.
    await page.clock.setFixedTime(new Date('2026-04-05T15:01:00Z'));
    async function selected(day) {
      await page.locator('#grid button[aria-pressed="true"][value="' + day + '"]').waitFor();
      assert.equal(await page.locator('#grid button[aria-pressed="true"]').count(), 1);
      assert.equal(await page.inputValue('#month'), day.slice(0, 7));
      const [, m, d] = day.split('-').map(Number);
      assert.ok((await page.innerText('#detail h2')).startsWith(m + '월 ' + d + '일 '));
    }
    await page.click('#ep-link');
    await page.click('#connect');
    await page.getByText('읽기 전용으로 연결했습니다.').waitFor();
    await require('./ep-reminders.cjs')(browser,base);
    await page.click('#settings');
    await selected('2026-04-06');
    await page.click('#prev');
    await selected('2026-03-01');
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    );
    await selected('2026-04-06');
    await page.click('[value="2026-04-07"]');
    await page.click('#reload');
    await selected('2026-04-07');
    await page.clock.setFixedTime(new Date('2026-04-30T15:01:00Z'));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await selected('2026-05-01');
    await page.click('.app-brand');
    await page.clock.setFixedTime(new Date('2026-04-11T15:01:00Z'));
    await page.click('#ep-link');
    await selected('2026-04-12');
    assert.match(await page.innerText('#detail'), /표시할 기록이 없습니다/);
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
    assert.equal(await page.innerText('#detail .attendance'), '근무');
    if (process.env.EP_TIMELINE_SCREENSHOT)
      await page.locator('#detail').screenshot({ path: process.env.EP_TIMELINE_SCREENSHOT });
    assert.equal(await page.innerText('.day-work strong'), '08:00 – 17:30');
    assert.match(await page.innerText('.work-summary'), /외출 제외 8시간 30분/);
    // The nine-hour registration already includes one hour of rest. Outings count toward the span.
    assert.match(await page.innerText('.day-work'), /사내 체류 · 외출 포함[\s\S]*9시간 30분/);
    assert.equal(await page.innerText('.stay-comparison.stay-warning b'), '30분 초과');
    const selectedAlert = page.locator('#grid [aria-pressed=true] .stay-warning');
    assert.equal(await selectedAlert.innerText(), '30분 초과');
    assert.match(await selectedAlert.getAttribute('title'), /필요 체류시간 9시간 대비 30분 초과/);
    async function reloadDay() {
      const previous = await page.locator('#detail h2').elementHandle();
      await page.click('#reload');
      await previous.waitForElementState('hidden');
      await selected('2026-04-06');
    }
    const registration = external.prepare(
      "UPDATE records SET start_at=?, end_at=?, minutes=? WHERE id=8"
    );
    for (const [end, minutes, work, rest, required] of [
      ['12:29', 239, '3시간 59분', '0분', '3시간 59분'],
      ['13:00', 270, '4시간', '30분', '4시간 30분'],
      ['16:30', 480, '7시간 30분', '30분', '8시간'],
      ['16:59', 509, '7시간 59분', '30분', '8시간 29분'],
      ['17:30', 480, '8시간', '1시간', '9시간'],
      ['17:30', 540, '8시간', '1시간', '9시간'],
      ['21:29', 779, '11시간 59분', '1시간', '12시간 59분'],
      ['22:00', 810, '12시간', '1시간 30분', '13시간 30분'],
    ]) {
      registration.run('2026-04-06 08:30:00+09:00', '2026-04-06 ' + end + ':00+09:00', minutes);
      await reloadDay();
      assert.equal(await page.innerText('.stay-target span'), '필요 체류시간 ' + required);
      assert.equal(await page.innerText('.stay-target small'), '순근무 ' + work + ' + 휴게 ' + rest);
      if (end === '17:30') {
        external.exec("UPDATE records SET start_at='2026-04-06 08:30:00+09:00' WHERE id=15");
        await reloadDay();
        assert.equal(await page.innerText('.stay-comparison b'), '일치');
        assert.equal(await selectedAlert.count(), 0);
        if (process.env.EP_REST_SCREENSHOT)
          await page.locator('#detail').screenshot({ path: process.env.EP_REST_SCREENSHOT });
        external.exec("UPDATE records SET start_at='2026-04-06 08:00:00+09:00' WHERE id=15");
      }
    }
    registration.run('2026-04-06 08:00:00+09:00', '2026-04-06 17:00:00+09:00', 540);
    for (const [end, label, warn] of [
      ['16:59:59', '1초 부족', true],
      ['17:00:00', '일치', false],
      ['17:09:59', '9분 59초 초과', false],
      ['17:10:00', '10분 초과', true],
      ['17:30:00', '30분 초과', true],
    ]) {
      external
        .prepare('UPDATE records SET start_at=? WHERE id=18')
        .run('2026-04-06 ' + end + '+09:00');
      await reloadDay();
      assert.equal(await page.innerText('.stay-comparison b'), label);
      assert.equal(await page.locator('.stay-comparison.stay-warning').count(), Number(warn));
      assert.equal(await selectedAlert.count(), Number(warn));
    }
    assert.deepEqual(await page.locator('.entry-time').allTextContents(), [
      '08:00',
      '08:00',
      '10:00–11:00',
      '12:00–13:00',
      '17:00',
      '17:30',
    ]);
    assert.deepEqual(await page.locator('.entry.shift b').allTextContents(), [
      'EP 근무 시작', 'EP 근무 종료',
    ]);
    assert.equal(await page.locator('.in-shift.event, .in-shift.away').count(), 2);
    assert.equal(await page.locator('.entry.gate:last-child.in-shift').count(), 0);
    assert.equal(await page.locator('.shift-open + .gate.in-shift').count(), 1);
    assert.equal(await page.locator('.entry.shift[data-exact]').count(), 0);
    assert.equal(await page.innerText('.timeline-heading small'), '근무 1구간 · 외출 1회 · 일정 1건');
    async function hoverTime(selector, expected) {
      const target = page.locator(selector);
      await target.hover();
      assert.equal(
        await target.evaluate((el) => getComputedStyle(el, '::after').content),
        JSON.stringify(expected)
      );
    }
    await hoverTime('.day-work strong', '08:00:00 – 17:30:00');
    await hoverTime('.work-track .away', '외출 12:00:00 – 13:00:00');
    await hoverTime('.entry.away', '12:00:00 – 13:00:00');
    if (process.env.EP_HOVER_SCREENSHOT)
      await page.locator('#detail').screenshot({ path: process.env.EP_HOVER_SCREENSHOT });
    await hoverTime('.entry.gate:last-child', '17:30:00');
    await page.hover('.entry.event');
    assert.equal(
      await page.locator('.entry.away').evaluate((el) => getComputedStyle(el, '::after').content),
      'none'
    );
    await page.click('[value="2026-04-07"]');
    assert.equal(await page.innerText('.stay-comparison.stay-warning b'), '1시간 초과');
    assert.equal(await selectedAlert.innerText(), '1시간 초과');
    assert.equal(await page.innerText('.stay-target small'), '순근무 7시간 30분 + 휴게 30분');
    assert.equal(await page.locator('.work-track span').count(), 5);
    assert.equal(await page.locator('.entry.away').count(), 2);
    assert.match(await page.innerText('.work-summary'), /외출 제외 7시간 45분/);
    const widths = await page
      .locator('.work-track .away')
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().width));
    assert(Math.abs(widths[1] - 4 * widths[0]) < 1);
    external.exec("UPDATE records SET start_at='2026-04-08 08:00:37+09:00' WHERE id=25");
    await page.click('#reload');
    await page.click('[value="2026-04-08"]');
    await hoverTime('.entry.gate', '08:00:37');
    await hoverTime('.day-work strong', '08:00:37 · 퇴장 미확인');
    assert.match(await page.innerText('#detail'), /최종 퇴장 미확인/);
    assert.equal(await page.locator('.work-track').count(), 0);
    assert.equal(await page.locator('.entry.away').count(), 1);
    assert.doesNotMatch(await page.innerText('#detail'), /외출 제외/);
    assert.equal(await page.locator('.stay-comparison').count(), 0);
    assert.equal(await selectedAlert.count(), 0);
    await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
    await page.setViewportSize({ width: 360, height: 760 });
    await page.click('[value="2026-04-10"]');
    assert.equal(await page.innerText('.entry-time'), '종일');
    assert.match(await page.innerText('#detail'), /출입 기록 없음/);
    await page.click('[value="2026-04-06"]');
    assert.equal(await selectedAlert.innerText(), '초과');
    assert.equal(await page.innerText('.stay-comparison.stay-warning b'), '30분 초과');
    assert(await page.locator('#detail').evaluate((el) => el.scrollWidth === el.clientWidth));
    if (process.env.EP_MOBILE_SCREENSHOT)
      await page.locator('#detail').screenshot({ path: process.env.EP_MOBILE_SCREENSHOT });
    await page.setViewportSize({ width: 1420, height: 960 });
    await page.click('[value="2026-04-11"]');
    assert.match(await page.innerText('#detail'), /이전 기록/);
    assert.equal(await page.innerText('.shift-open .entry-time'), '09:00');
    assert.equal(await page.innerText('.shift-close .entry-time'), '12:00');
    assert.match(await page.innerText('.shift-open b'), /이전 기록/);
    assert.equal(await page.locator('.stay-comparison').count(), 0);
    assert.equal(await page.locator('.stay-target').count(), 0);
    const shift = external.prepare(
      "INSERT INTO records (source, day, kind, source_id, start_at, end_at, minutes, recorded_at) " +
      "VALUES ('ep:202604','2026-04-13','work',?,?,?,?,'2026-04-01')"
    );
    shift.run('pm', '2026-04-13 13:00:00+09:00', '2026-04-13 18:00:00+09:00', 300);
    shift.run('am', '2026-04-13 09:00:00+09:00', '2026-04-13 12:00:00+09:00', 180);
    external.exec("INSERT INTO records (source,day,kind,source_id,start_at,end_at,title,recorded_at) " +
      "VALUES ('ep:202604','2026-04-13','event','break','2026-04-13 12:00:00+09:00'," +
      "'2026-04-13 12:40:00+09:00','점심','2026-04-01')");
    external.exec("UPDATE records SET title='새 시간표' WHERE id=11");
    await page.click('#reload');
    await page
      .getByText(/새 시간표/)
      .first()
      .waitFor();
    external.exec("UPDATE records SET title='예시 회의 <A>' WHERE id=11");
    async function splitShifts() {
      await page.click('[value="2026-04-13"]');
      assert.deepEqual(await page.locator('.entry.shift .entry-time').allTextContents(), [
        '09:00', '12:00', '13:00', '18:00',
      ]);
      assert.equal(await page.innerText('.timeline-heading small'), '근무 2구간 · 일정 1건');
      assert.equal(await page.locator('.shift-close + .event:not(.in-shift) + .shift-open').count(), 1);
      assert.equal(await page.locator('.entry.gate, .entry.away').count(), 0);
    }
    await splitShifts();
    assert.equal(await page.innerText('.stay-target span'), '필요 체류시간 9시간');
    assert.equal(await page.locator('.stay-comparison').count(), 0);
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
    await selected('2026-04-12');
    await page.click('#next');
    await selected('2026-05-01');
    await page.selectOption('#source', 'personal-' + ownId);
    await selected('2026-04-12');
    await april();
    online = false;
    await page.click('#reload');
    await page
      .locator('#notice')
      .getByText(/오프라인 · 마지막으로 받은 근무표/)
      .waitFor();
    assert.match(await page.innerText('#detail'), /최초 입장/);
    assert.equal(await page.innerText('.shift-open .entry-time'), '08:00');
    assert.equal(await page.innerText('.shift-close .entry-time'), '17:00');
    assert.equal(await page.innerText('.stay-comparison.stay-warning b'), '30분 초과');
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
    external.exec("UPDATE records SET title='출장 (비공개 출장지)' WHERE id=3");
    require('../../src/team/peerWatcher').getLocalIPs = () => new Set();
    await page.goto(base);
    await page.fill('input[name=name]', 'reader');
    await page.fill('input[name=password]', 'pass-reader-ep-1234');
    await page.click('form button');
    await page.click('#ep');
    await selected('2026-04-12');
    await page.setViewportSize({ width: 380, height: 760 });
    await april();
    assert.equal(await page.innerText('.day-work strong'), '08:00 – 17:00');
    assert.equal(await page.locator('.day-timeline .entry').count(), 3);
    assert.equal(await page.locator('.shift-open + .event.in-shift + .shift-close').count(), 1);
    assert.equal(await page.locator('#detail [data-exact]').count(), 0);
    assert.equal(await page.locator('#detail .work-track').count(), 0);
    assert.equal(await page.innerText('#detail .attendance'), '근무');
    assert.equal(await page.locator('.stay-target').count(), 0);
    await splitShifts();
    assert.equal(await page.locator('.stay-target').count(), 0);
    await page.click('[value="2026-04-11"]');
    assert.equal(await page.locator('.entry.shift').count(), 0);
    for (const [date, label] of [['10', '휴가'], ['08', '출장']]) {
      const cell = page.locator('#grid [value="2026-04-' + date + '"]');
      assert.equal(await cell.locator('.day-status').innerText(), label);
      await cell.click();
      assert.equal(await page.innerText('#detail .attendance'), label);
    }
    assert.equal(await page.locator('.stay-comparison, .stay-warning').count(), 0);
    assert.doesNotMatch(await page.innerText('body'), /출입|외출|실근무|비공개|체류|17:30/);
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
