'use strict';
const assert = require('node:assert/strict');
const reminders = require('../../src/ep/reminders');

module.exports = async function checkReminders(browser, base) {
  // Feed the actual owner route from the demo database at a controlled Korean time.
  const list = reminders.list;
  const before = Date.parse('2026-04-06T09:49:57+09:00');
  const urgent = Date.parse('2026-04-06T09:58:00+09:00');
  let now = before;
  reminders.list = () => list(now);
  const context = await browser.newContext({
    viewport: { width: 1170, height: 780 },
    timezoneId: 'UTC',
  });
  const errors = [];
  context.on('page', (page) => page.on('pageerror', (err) => errors.push(err.message)));
  context.setDefaultTimeout(6000);
  await context.route('**/*', (r) =>
    r.request().url().startsWith(base) ? r.continue() : r.abort()
  );
  try {
    const page = await context.newPage();
    await page.clock.install({ time: new Date(before) });
    const notice = page.locator('#ep-reminders .notice');
    await page.goto(base);
    await page.waitForSelector('#ep-link');
    assert.equal(await notice.count(), 0);
    await page.clock.fastForward(3200);
    await notice.waitFor();
    assert.equal(await notice.locator('.when').innerText(), '회의 시작 10분 전');
    assert.equal(await notice.locator('h3').innerText(), '예시 회의 <A>');
    assert.equal(await notice.locator('a').count(), 0);
    assert.match(await notice.locator('.details').innerText(), /10:00–11:00[\s\S]*가상 회의실/);
    const saved = await page.evaluate(() => localStorage.getItem('aletheia.ep.alert.times'));
    assert.doesNotMatch(saved, /가상|회의/);
    if (process.env.EP_ALERT_DEMO) {
      await page.waitForTimeout(650);
      await page.screenshot({ path: process.env.EP_ALERT_DEMO + '/home-alert.png' });
    }
    for (const path of ['/work.html#devices', '/work.html#projects', '/ep.html', '/company.html']) {
      await page.goto(base + path);
      await notice.waitFor();
      assert.equal(
        await page.evaluate(() => localStorage.getItem('aletheia.ep.alert.times')),
        saved
      );
    }
    await notice.locator('button').click();
    await notice.waitFor({ state: 'detached' });
    await page.goto(base);
    await page.waitForSelector('#ep-link');
    await page.waitForFunction(() => typeof openReportModal === 'function' && state.canWrite);
    await page.evaluate(() => openReportModal(null));
    await page.fill('#report-body', '작성 중인 리포트');
    assert.equal(await notice.count(), 0);
    now = urgent;
    await page.clock.setFixedTime(new Date(now));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await notice.waitFor();
    assert.equal(await notice.locator('.when').innerText(), '회의 시작 2분 전');
    assert.equal(
      await notice.evaluate((e) => getComputedStyle(e, '::before').animationIterationCount),
      'infinite'
    );
    assert.equal(
      await notice.locator('.shine').evaluate((e) => getComputedStyle(e).animationIterationCount),
      'infinite'
    );
    const expiry = urgent + 7 * 60000;
    assert.ok(
      await page.evaluate(
        (end) =>
          Object.values(JSON.parse(localStorage.getItem('aletheia.ep.alert.times'))).includes(end),
        expiry
      )
    );
    assert.equal(await page.evaluate(() => document.activeElement.id), 'report-body');
    assert.equal(await page.inputValue('#report-body'), '작성 중인 리포트');
    if (process.env.EP_ALERT_DEMO) {
      await page.waitForTimeout(1200);
      await page.screenshot({ path: process.env.EP_ALERT_DEMO + '/report-alert.png' });
    }
    for (const [offset, label] of [
      [60000, '회의 시작 1분 전'],
      [120000, '회의 시작'],
      [180000, '회의 시작 1분 경과'],
      [360000, '회의 시작 4분 경과'],
    ]) {
      now = urgent + offset;
      await page.clock.setFixedTime(new Date(now));
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await notice.getByText(label, { exact: true }).waitFor();
      assert.equal(await notice.count(), 1);
    }
    const other = await context.newPage();
    await other.setViewportSize({ width: 360, height: 760 });
    await other.emulateMedia({ reducedMotion: 'reduce' });
    await other.goto(base + '/work.html');
    const mobile = other.locator('#ep-reminders .notice');
    await mobile.waitFor();
    await notice.waitFor({ state: 'detached' });
    const rect = await mobile.boundingBox();
    assert(rect.x >= 0 && rect.x + rect.width <= 360 && rect.y + rect.height <= 760);
    assert.equal(await mobile.evaluate((e) => getComputedStyle(e).animationName), 'none');
    assert.equal(await mobile.locator('.when').innerText(), '회의 시작 4분 경과');
    assert.equal(await mobile.evaluate((e) => e.style.getPropertyValue('--delay')), '-360000ms');
    now = expiry - 1000;
    await other.clock.setFixedTime(new Date(now));
    await other.reload();
    await mobile.waitFor();
    assert.equal(await mobile.evaluate((e) => e.style.getPropertyValue('--delay')), '-419000ms');
    now = expiry;
    await other.clock.fastForward(1000);
    await mobile.waitFor({ state: 'detached' });
    // Simultaneous schedules stack. Updating or withdrawing the source removes stale cards.
    reminders.list = () =>
      ['다른 회의', '장소 없는 일정'].map((title, index) => ({
        ...list(before)[0],
        id: String(index),
        title,
        place: '',
      }));
    await other.clock.setFixedTime(new Date(urgent + 20000));
    await other.evaluate(() => window.dispatchEvent(new Event('ep-source-changed')));
    await mobile.nth(1).waitFor();
    assert.equal(await mobile.count(), 2);
    assert.match(await mobile.first().innerText(), /장소 미등록/);
    await mobile.first().locator('button').click();
    assert.equal(await mobile.count(), 1);
    await other.clock.setFixedTime(new Date(urgent + 240000));
    await other.reload();
    await mobile.first().waitFor();
    assert.equal(await mobile.count(), 1);
    assert.equal(await mobile.first().locator('h3').innerText(), '장소 없는 일정');
    reminders.list = () => [];
    await other.evaluate(() => window.dispatchEvent(new Event('ep-source-changed')));
    await mobile.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    console.log(
      'EP reminders passed: timed delivery, navigation, dismissal, editor focus, tabs, reduced motion'
    );
  } finally {
    reminders.list = list;
    await context.close();
  }
};
