const assert = require('node:assert/strict');
const fs = require('node:fs');
const db = require('../../src/db');

module.exports = async function checkReportLinks(browser, base, temp, today) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [], dialogs = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', err => errors.push(err.message));
  page.on('dialog', async d => {
    dialogs.push(d.message());
    await d.accept();
  });
  await page.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
  const post = async (route, data, project) => {
    const headers = project ? { 'X-Aletheia-Project': String(project) } : {};
    const response = await page.request.post(base + '/api/' + route, { data, headers });
    assert.ok(response.ok(), route + ' ' + response.status());
    return response.json();
  };
  const project = async title => (await post('work/projects/save', { title, alias: '나' })).id;
  const category = async (id, name) => (await post('categories', { name }, id)).id;
  const schedule = async (category_id, title) =>
    (await post('schedules', { category_id, title, planned_start: today, planned_end: today })).schedule.id;
  const vnv = await project('VnV'), lab = await project('Lab');
  const c = await category(vnv, '검증'), d = await category(lab, '실험');
  const a = await schedule(c, 'VnV A'), b = await schedule(d, 'Lab B'), n = await schedule(c, 'VnV C');
  const report = await post('reports', {
    body: '원본', report_date: today, schedule_ids: [a, b], category_ids: [c, d],
  });
  db.prepare('INSERT INTO report_comments(report_id,author,body) VALUES(?,?,?)')
    .run(report.id, 'A', 'A의 코멘트');

  await page.goto(base + '/work.html#projects');
  const local = page.locator('#add-edge select[name=local]');
  await local.waitFor();
  assert.deepEqual(await local.locator('option').allTextContents(), ['VnV A', 'VnV C']);
  await page.evaluate(id => localStorage.setItem('home-project', String(id)), vnv);
  await page.goto(base);
  await page.click('#all-view-btn');
  const bar = id => '.gantt-bar[data-schedule-id="' + id + '"]';
  const toggle = async () => {
    for (const id of [a, n]) await page.click(bar(id), { modifiers: ['Control'] });
  };
  // A restored dependency gets a new database ID. Both undo and redo must follow it.
  for (const [action, count] of [
    [toggle, 1], [toggle, 0], ['Control+z', 1], ['Control+z', 0],
    ['Control+y', 1], ['Control+y', 0],
  ]) {
    const response = page.waitForResponse(r =>
      r.url().includes('/api/dependencies') && r.request().method() !== 'GET');
    const refreshed = page.waitForResponse(r => r.url().endsWith('/api/dependencies') &&
      r.request().method() === 'GET');
    if (typeof action === 'string') await page.keyboard.press(action);
    else await action();
    assert.ok((await response).ok());
    await refreshed;
    assert.equal(db.prepare('SELECT count(*) FROM dependencies WHERE pred_id=? AND succ_id=?')
      .pluck().get(a, n), count);
  }
  const date = '.gantt-header .gantt-day[data-date="' + today + '"]';
  const open = async id => {
    await page.click(bar(id));
    await page.waitForSelector('#report-form');
  };
  const submit = '#report-form button[type=submit]';
  const save = async () => {
    await page.click(submit);
    await page.waitForSelector('#report-modal', { state: 'hidden' });
  };
  await page.click(date);
  await open(a);
  assert.match(await page.innerText('#report-comments-list'), /A의 코멘트/);
  await page.fill('#report-form textarea', '수정');
  await save();
  assert.deepEqual(db.prepare('SELECT schedule_id FROM report_schedules WHERE report_id=? ORDER BY 1')
    .pluck().all(report.id), [a, b]);
  assert.equal(db.prepare('SELECT body FROM reports WHERE id=?').pluck().get(report.id), '수정');

  await page.route('**/api/reports?schedule_id=*&date=*',
    r => r.fulfill({ status: 500, body: 'interrupted' }), { times: 1 });
  await page.click(bar(a));
  await page.locator('#toast-container').getByText(/리포트를 불러오지 못했습니다/).waitFor();
  assert.equal(await page.isVisible('#report-modal'), false);
  await open(n);
  assert.doesNotMatch(await page.innerText('#report-comments-list'), /A의 코멘트/);
  assert.equal(await page.locator('#report-comments-list [data-action=ack-comment]').count(), 0);
  await page.fill('#report-form textarea', '첨부 확인');
  const large = temp + '/large.bin';
  fs.writeFileSync(large, '');
  fs.truncateSync(large, 50 * 1024 * 1024 + 1);
  await page.setInputFiles('#attachment-file-input', large);
  assert.match(dialogs.shift(), /50MB.*\nlarge.bin/);
  const file = name => ({ name, mimeType: 'text/plain', buffer: Buffer.from('test') });
  await page.setInputFiles('#attachment-file-input', [file('a.txt'), file('b.txt')]);
  let attempts = 0;
  await page.route('**/attachments/upload', route => ++attempts === 2
    ? route.fulfill({ status: 500, body: 'interrupted' }) : route.continue());
  await page.click(submit);
  await page.locator('#report-modal-title').getByText(/첨부 재시도/).waitFor();
  assert.match(dialogs.shift(), /b\.txt/);
  assert.equal(await page.locator('#attachment-list .pending').count(), 1);
  await save();
  assert.equal(attempts, 3);
  const ids = db.prepare('SELECT report_id FROM report_schedules WHERE schedule_id=?').pluck().all(n);
  assert.equal(ids.length, 1);
  assert.deepEqual(db.prepare('SELECT display_name FROM attachments WHERE report_id=? ORDER BY 1')
    .pluck().all(ids[0]), ['a.txt', 'b.txt']);

  const preview = await post('work/projects/check-record', { id: lab, mode: 'freeze' });
  assert.ok(preview.ready);
  const frozen = await page.request.post(base + '/api/admin/freeze', { data: preview });
  assert.ok(frozen.ok());
  await page.evaluate(() => localStorage.removeItem('home-project'));
  await page.goto(base);
  await page.click('#all-view-btn');
  await page.click(date);
  await open(b);
  assert.ok(await page.isDisabled('#report-form textarea'));
  assert.ok(await page.isHidden(submit));
  assert.ok(await page.isHidden('#report-delete-btn'));
  await page.click('#report-form [data-close]');
  await open(n);
  assert.ok(await page.isEnabled('#report-form textarea'));
  assert.ok(await page.isVisible(submit));
  assert.deepEqual(errors, []);
  assert.deepEqual(dialogs, []);
  await page.close();
  console.log('Report links passed: scope, undo/redo, mixed schedules, lookup failure, comments, upload retry, frozen All');
};
