const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const db = require('../../src/db');
const transfers = require('../../src/projects/personalTransfers');

module.exports = async function checkReportSync(browser, base, folder, date) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.setDefaultTimeout(8000);
  await page.route('**/*', r => r.request().url().startsWith(base) ? r.continue() : r.abort());
  await page.goto(base);
  await page.click('#all-reports-btn');
  await page.waitForSelector('#all-reports-content li[data-report-id]');
  const report = db.prepare('INSERT INTO reports(report_date,body) VALUES(?,?)')
    .run(date, '먼저 도착한 리포트 본문').lastInsertRowid;
  const name = 'sync-check.txt';
  const file = { name, size: 4, id: require('node:crypto').createHash('sha256').update('abcd').digest('hex') };
  db.prepare("INSERT INTO attachments(report_id,kind,path,display_name,size_bytes) VALUES(?,'upload',?,?,?)")
    .run(report, name, name, file.size);
  db.prepare('INSERT INTO personal_file_hashes VALUES(?,?)').run(name, file.id);
  transfers.enqueue(name, file.size);
  let next;
  const hold = () => new Promise(resolve => { next = resolve; });
  const transfer = transfers.transfer(file, path.join(folder, name), async (_, __, write) => {
    write(Buffer.from('a'), 1);
    await hold();
    write(Buffer.from('bc'), 3);
    await hold();
    write(Buffer.from('d'), 4);
  }, () => {});
  transfers.notify();
  const row = page.locator('#all-reports-content li[data-report-id="' + report + '"]');
  await row.getByText('동기화 중 25%').waitFor();
  assert.match(await row.innerText(), /먼저 도착한 리포트 본문/);
  assert.equal(await row.locator('a.att-chip').count(), 0);
  await row.locator('.report-item-body').click();
  const list = page.locator('#attachment-list');
  await list.getByText('동기화 중 25%').waitFor();
  await page.fill('#report-body', '전송 중 입력한 내용');
  next();
  await list.getByText('동기화 중 75%').waitFor();
  assert.equal(fs.existsSync(path.join(folder, name)), false);
  next();
  await transfer;
  await list.locator('a.att-name').waitFor();
  await row.locator('a.att-chip').waitFor();
  assert.equal(await page.locator('[data-sync-file]').count(), 0);
  assert.equal(await page.inputValue('#report-body'), '전송 중 입력한 내용');
  assert.equal(await (await page.request.get(base + '/uploads/' + name)).text(), 'abcd');
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Attachment progress passed: early text, 25% to 75%, verified link and undisturbed editor');
};
