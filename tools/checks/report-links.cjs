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

  const attachment = await page.request.post(base + '/api/reports/' + report.id + '/attachments/upload', {
    multipart: { file: { name: 'mixed.txt', mimeType: 'text/plain', buffer: Buffer.from('retain') } },
  });
  assert.equal(attachment.status(), 201);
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
  assert.ok(await page.isVisible('#report-mixed'));
  assert.match(await page.innerText('#attachment-list'), /mixed.txt/);
  assert.equal(await page.locator('#attachment-list [data-action=delete-attachment]').count(), 0);
  assert.ok(await page.isHidden('#report-resolve'));
  assert.ok(await page.isHidden('#report-delete-btn'));
  assert.match(await page.innerText('#report-comments-list'), /A의 코멘트/);
  await page.fill('#report-form textarea', '수정');
  await save();
  assert.deepEqual(db.prepare('SELECT schedule_id FROM report_schedules WHERE report_id=? ORDER BY 1')
    .pluck().all(report.id), [a, b]);
  assert.equal(db.prepare('SELECT body FROM reports WHERE id=?').pluck().get(report.id), '수정');

  // Mixed reports can only be resolved or deleted from All.
  await page.evaluate(() => localStorage.removeItem('home-project'));
  await page.goto(base);
  await page.click('#all-view-btn');
  await page.click(date);
  // A second editor saved after this form opened. Keep the draft available.
  await open(a);
  await page.fill('#report-form textarea', '작성 중인 문장');
  db.prepare('UPDATE reports SET body=? WHERE id=?').run('다른 창에서 수정', report.id);
  const rejected=page.waitForResponse(r=>r.url().endsWith('/api/reports/'+report.id) &&
    r.request().method()==='PUT');
  await page.click(submit);
  assert.equal((await rejected).status(),409);
  await page.waitForSelector('#report-modal:not([inert])');
  assert.match(dialogs.shift(), /리포트가 바뀌었습니다/);
  assert.equal(await page.inputValue('#report-form textarea'),'작성 중인 문장');
  assert.equal(db.prepare('SELECT body FROM reports WHERE id=?').pluck().get(report.id),'다른 창에서 수정');
  const refusedDelete = page.waitForResponse(r=>r.url().endsWith('/api/reports/'+report.id) &&
    r.request().method()==='DELETE');
  await page.click('#report-delete-btn');
  assert.equal((await refusedDelete).status(),409);
  await page.locator('#toast-container').getByText(/삭제하지 않았습니다/).waitFor();
  assert.match(dialogs.shift(),/삭제하시겠습니까/);
  assert.equal(await page.inputValue('#report-form textarea'),'작성 중인 문장');
  await page.click('#report-form [data-close]');
  await page.waitForSelector('#report-modal', { state: 'hidden' });
  assert.match(dialogs.shift(), /저장되지 않습니다/);

  await page.evaluate(id => localStorage.setItem('home-project', String(id)), vnv);
  await page.reload();
  await page.click('#all-view-btn');
  await page.click(date);
  await page.route('**/api/reports?schedule_id=*&date=*',
    r => r.fulfill({ status: 500, body: 'interrupted' }), { times: 1 });
  await page.click(bar(a));
  await page.locator('#toast-container').getByText(/리포트를 불러오지 못했습니다/).waitFor();
  assert.equal(await page.isVisible('#report-modal'), false);
  await open(n);
  assert.doesNotMatch(await page.innerText('#report-comments-list'), /A의 코멘트/);
  assert.equal(await page.locator('#report-comments-list [data-action=ack-comment]').count(), 0);
  const drop = (selector, names) => page.locator(selector).evaluate((target, names) => {
    const dataTransfer = new DataTransfer();
    if (!names) dataTransfer.setData('text/plain', 'text');
    else for (const name of names)
      dataTransfer.items.add(new File(['test'], name, { type: 'text/plain' }));
    const send = type => target.dispatchEvent(new DragEvent(type, {
      dataTransfer, bubbles: true, cancelable: true,
    }));
    const active = () => document.querySelector('#report-modal').classList.contains('is-file-drop');
    send('dragenter');
    const over = !send('dragover');
    const highlighted = active();
    const blocked = !send('drop');
    return { over, highlighted, blocked, cleared: !active() };
  }, names);
  const accepted = { over: true, highlighted: true, blocked: true, cleared: true };
  const ignored = { ...accepted, highlighted: false };
  await page.fill('#report-form textarea', '첨부 확인');
  assert.deepEqual(await drop('#report-body', null), { ...ignored, over: false, blocked: false });
  assert.deepEqual(await drop('#report-modal', ['outside.txt']), ignored);
  const large = temp + '/large.bin';
  fs.writeFileSync(large, '');
  fs.truncateSync(large, 100 * 1024 * 1024 + 1);
  await page.setInputFiles('#attachment-file-input', large);
  assert.match(dialogs.shift(), /100MB.*\nlarge.bin/);
  const file = name => ({ name, mimeType: 'text/plain', buffer: Buffer.from('test') });
  await page.setInputFiles('#attachment-file-input', [file('삭제.txt')]);
  assert.deepEqual(await drop('#report-body', ['a.txt', 'b.txt']), accepted);
  assert.deepEqual(await page.locator('#attachment-list .att-name').allTextContents(),
    ['삭제.txt', 'a.txt', 'b.txt']);
  assert.equal(await page.locator('#attachment-list .pending').count(), 3);
  assert.equal(await page.inputValue('#report-body'), '첨부 확인');
  assert.equal(db.prepare('SELECT COUNT(*) FROM report_schedules WHERE schedule_id=?').pluck().get(n), 0);
  await page.click('#attachment-list [data-id="pending-0"]');
  const savedDraft = () => page.locator('#report-draft-status').getByText(/임시 저장됨/).waitFor();
  const resume = () => page.locator('#report-drafts').getByText('이어서 작성').click();
  await savedDraft();
  // The same schedule in All must not silently inherit a scoped draft.
  await page.evaluate(() => localStorage.removeItem('home-project'));
  await page.reload();
  await page.click('#all-view-btn');
  await page.click(date);
  await open(n);
  await page.fill('#report-body', '전체에서만 작성');
  await savedDraft();
  assert.equal(await page.locator('#report-drafts .report-draft').count(), 0);
  await page.click('#report-form [data-close]');
  assert.match(dialogs.shift(), /임시 저장본/);
  await page.evaluate(id => localStorage.setItem('home-project', String(id)), vnv);
  await page.reload();
  await page.click('#all-view-btn');
  await page.click(date);
  await open(n);
  await resume();
  assert.equal(await page.inputValue('#report-body'), '첨부 확인');
  assert.deepEqual(await page.locator('#attachment-list .att-name').allTextContents(), ['a.txt', 'b.txt']);
  let attempts = 0;
  await page.route('**/attachments/upload', route => ++attempts === 2
    ? route.fulfill({ status: 500, body: 'interrupted' }) : route.continue());
  await page.click(submit);
  await page.locator('#report-modal-title').getByText(/첨부 재시도/).waitFor();
  assert.match(dialogs.shift(), /b\.txt/);
  assert.equal(await page.locator('#attachment-list .pending').count(), 1);
  await page.click('#report-draft-keep');
  await page.waitForSelector('#report-modal', { state: 'hidden' });
  await open(n);
  await resume();
  assert.equal(await page.locator('#attachment-list .pending').count(), 1);
  await save();
  assert.equal(attempts, 3);
  const ids = db.prepare('SELECT report_id FROM report_schedules WHERE schedule_id=?').pluck().all(n);
  assert.equal(ids.length, 1);
  assert.deepEqual(db.prepare('SELECT display_name FROM attachments WHERE report_id=? ORDER BY 1')
    .pluck().all(ids[0]), ['a.txt', 'b.txt']);

  await open(n);
  await page.fill('#report-form textarea', '아직 저장하지 않은 본문');
  assert.deepEqual(await drop('#report-modal .report-modal-right', ['추가.txt']), accepted);
  await page.locator('#attachment-list a.att-name').filter({ hasText: '추가.txt' }).waitFor();
  assert.equal(attempts, 4);
  assert.equal(await page.inputValue('#report-body'), '아직 저장하지 않은 본문');
  assert.equal(db.prepare('SELECT body FROM reports WHERE id=?').pluck().get(ids[0]), '첨부 확인');
  await page.click('#report-form [data-close]');
  await page.waitForSelector('#report-modal', { state: 'hidden' });
  assert.match(dialogs.shift(), /저장되지 않습니다/);
  assert.equal(db.prepare('SELECT COUNT(*) FROM attachments WHERE report_id=?').pluck().get(ids[0]), 3);

  // Lose the response after the server saved a file. Automatic retry must
  // reuse the attachment, not create another file or another row.
  await open(n);
  await page.route('**/attachments/upload', async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 201);
    await route.abort('connectionreset');
  }, { times: 1 });
  assert.deepEqual(await drop('#report-body', ['재시도.txt']), accepted);
  await page.locator('#attachment-list a.att-name').filter({ hasText: '재시도.txt' }).waitFor();
  assert.equal(attempts, 5);
  assert.equal(db.prepare('SELECT COUNT(*) FROM attachments WHERE report_id=?').pluck().get(ids[0]), 4);
  assert.equal(await page.locator('#report-drafts .report-draft').count(), 0);
  await page.fill('#report-body', '내 브라우저 초안');
  await page.click('#report-draft-keep');
  await page.waitForSelector('#report-modal', { state: 'hidden' });
  db.prepare('UPDATE reports SET body=? WHERE id=?').run('새 원본', ids[0]);
  await open(n);
  await page.locator('#report-drafts').getByText(/원본이 달라졌습니다/).waitFor();
  assert.equal(await page.inputValue('#report-drafts textarea'), '내 브라우저 초안');
  assert.equal(await page.inputValue('#report-body'), '새 원본');
  assert.equal(await page.locator('#report-drafts').getByText('이어서 작성').count(), 0);
  await page.locator('#report-drafts').getByText('삭제').click();
  assert.match(dialogs.shift(), /임시 저장본/);
  await page.click('#report-form [data-close]');

  await page.evaluate(() => localStorage.removeItem('home-project'));
  await page.reload();
  await page.click('#all-reports-btn');
  const blocked = await page.request.post(base + '/api/work/projects/check-record', {
    data: { id: lab, mode: 'freeze' },
  });
  assert.equal(blocked.status(), 400);
  assert.match((await blocked.json()).error, /여러 프로젝트/);
  await page.fill('#all-reports-search', '#' + report.id);
  await page.locator('#all-reports-content').getByText('연결 확인 #' + report.id, { exact: true }).first().click();
  assert.ok(await page.isVisible('#attachment-list [data-action=delete-attachment]'));
  await page.selectOption('#report-target-project', String(lab));
  await page.click('#report-resolve-btn');
  await page.waitForSelector('#report-modal', { state: 'hidden' });
  assert.match(dialogs.shift(), /Lab/);
  assert.deepEqual(db.prepare('SELECT schedule_id FROM report_schedules WHERE report_id=?')
    .pluck().all(report.id), [b]);
  assert.equal(db.prepare('SELECT exclude_from_team FROM reports WHERE id=?').pluck().get(report.id), 1);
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
  assert.deepEqual(await drop('#report-modal .report-modal-card', ['blocked.txt']), ignored);
  assert.equal(await page.locator('#attachment-list .pending').count(), 0);
  assert.equal(attempts, 5);
  assert.ok(await page.isHidden(submit));
  assert.ok(await page.isHidden('#report-delete-btn'));
  await page.click('#report-form [data-close]');
  await open(n);
  assert.ok(await page.isEnabled('#report-form textarea'));
  assert.ok(await page.isVisible(submit));
  assert.deepEqual(errors, []);
  assert.deepEqual(dialogs, []);
  await page.close();
  console.log('Report links passed: scope, undo/redo, mixed schedules, lookup failure, comments, file drops, draft recovery, stale original, lost upload response, frozen All');
};
