const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('fs');
const temp = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'impact-ui-'));
// Exercise the real backup and verification routes in a disposable home.
process.env.ALETHEIA_HOME = temp;
process.env.ALETHEIA_TEST_MEMORY = '0';
delete process.env.TEAM_SETTINGS_JSON;
delete process.env.TEAM_PEERS_DB;
fs.mkdirSync(temp + '/data');
fs.writeFileSync(
  temp + '/data/team_settings.json',
  JSON.stringify({ self: { name: 'test', port: 3000 } })
);
const app = require(process.cwd() + '/src/server');

const server = app.listen(0, '127.0.0.1');
(async () => {
  await require('events').once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch();
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on('pageerror', (e) => {
      errors.push(e.message);
      console.log(e.message);
    });
    p.on('dialog', async (d) => {
      errors.push(d.message());
      console.log(d.message());
      await d.dismiss();
    });
    await p.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()));
    async function post(path, data) {
      const res = await p.request.post(base + '/api/' + path, { data });
      assert.equal(res.status(), 201);
    }
    const rows = async () => (await p.request.get(base + '/api/schedules')).json();
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
    const day = (n) => new Date(Date.parse(today) + n * 86400000).toISOString().slice(0, 10);
    await post('categories', { name: '제품 개발' });
    for (const title of ['설계', '조립', '검증'])
      await post('schedules', {
        title,
        category_id: 1,
        planned_start: day(0),
        planned_end: day(2),
      });
    await post('dependencies', {
      pred_id: 2,
      succ_id: 3,
      pred_type: 'schedule',
      succ_type: 'schedule',
      link_type: 'strong',
      relation: 'FS',
    });
    await p.goto(base);
    const click = (sel) => p.locator(sel).first().click();
    await click('#category-list li');
    await click('[data-view=list]');
    await click('#multi-select');
    const accept = (d) => d.accept();
    const dismiss = p.listeners('dialog')[0];
    p.off('dialog', dismiss);
    p.once('dialog', accept);
    const batch = p.waitForResponse((r) => r.url().endsWith('/batch-status'));
    await click('#multi');
    assert.equal((await batch).status(), 200);
    p.on('dialog', dismiss);
    assert.ok((await rows()).every((t) => t.status === 'in_progress'));
    await p.selectOption('#gantt-zoom', '4');
    await p.waitForSelector('.gantt-bar');
    await click('#theme-btn');
    await p.reload();
    assert.equal(await p.inputValue('#gantt-zoom'), '4');
    assert.equal(await p.locator('html').getAttribute('data-theme'), 'light');
    await click('#category-list li');
    await click('#find-btn');
    await p.fill('#find-text', '설계');
    await p.waitForSelector('#find-results button');
    await p.keyboard.press('Escape');
    await click('#theme-btn');
    await click('#work-link');
    await p.waitForSelector('.kpis');
    await click('.heat button');
    assert.ok((await p.locator('#drill tr').count()) > 1);
    const file = await p.request.get(base + '/api/work/excel');
    assert.equal(file.status(), 200);
    assert.equal((await file.body()).slice(0, 2).toString(), 'PK');
    await p.screenshot({ path: require('path').join(temp, 'work-dash.png'), fullPage: true });
    const pdf = await p.pdf({ format: 'A4', printBackground: true });
    assert.equal(pdf.slice(0, 4).toString(), '%PDF');
    const optional = ['planning', 'knowledge', 'assistant', 'connectors'];
    for (const key of optional) assert.equal(await p.locator('[data-key=' + key + ']').count(), 0);
    const bookmark = (key) => p.goto(base + '/work.html#' + key);
    await bookmark('planning');
    await p.fill('#info-form input[name=hours]', '16');
    await click('#info-form button');
    await p.waitForSelector('#msg:not(:empty)');
    await p.fill('#solve [name=name]', '대안 A');
    await p.fill('#solve [name=offset]', '3');
    await click('#solve button');
    await click('#apply-plan');
    await p.waitForSelector('#commit-plan');
    p.off('dialog', dismiss);
    p.once('dialog', accept);
    const applied = p.waitForResponse((r) => r.url().endsWith('/schedules/apply'));
    await click('#commit-plan');
    assert.equal((await applied).status(), 200);
    p.on('dialog', dismiss);
    await p.waitForFunction(() => document.querySelector('#msg').textContent.includes('반영'));
    await bookmark('knowledge');
    await p.fill('#record textarea', '고객 요청으로 검증 추가');
    await click('#record button');
    await p.waitForSelector('#notes p');
    await p.fill('#lookup input', '고객');
    await click('#lookup button');
    await p.waitForSelector('#matches details');
    await click('#travel');
    await p.waitForSelector('#then tbody tr');
    await click('#retro');
    assert.match(await p.inputValue('#digest textarea'), /고객/);
    await p.fill('#clone input:first-child', '복제');
    await click('#clone button');
    await p.waitForFunction(() => document.querySelector('#msg').textContent.includes('생성'));
    assert.equal((await rows()).length, 6);
    await bookmark('assistant');
    await click('#weekly');
    assert.match(await p.inputValue('#brief'), /주간/);
    await p.selectOption('#mode', 'meeting');
    await p.fill('#input', 'TODO: 다음 주 월요일부터 3일간 설계 검토');
    await click('#run');
    await p.waitForSelector('.draft');
    assert.equal(await p.inputValue('.draft [name=subject]'), '설계 검토');
    p.off('dialog', dismiss);
    p.once('dialog', accept);
    await click('.draft button');
    await p.waitForFunction(() =>
      document.querySelector('.draft').textContent.includes('저장 완료')
    );
    p.on('dialog', dismiss);
    assert.equal((await rows()).length, 7);
    await bookmark('connectors');
    await p.waitForSelector('#outgoing');
    await click('[data-key=admin]');
    await p.waitForSelector('#screen .box');
    await click('[data-op=check]');
    await p.waitForFunction(() => document.querySelector('#msg').textContent.includes('통과'));
    await click('[data-op=backup]');
    await p.waitForSelector('[data-op=verify-backup]');
    await click('[data-op=verify-backup]');
    await p.waitForFunction(() => document.querySelector('#msg').textContent.includes('파일과 DB'));
    p.off('dialog', dismiss);
    let prompt;
    p.once('dialog', async (dialog) => {
      prompt = dialog.message();
      await dialog.accept();
    });
    await click('[data-op=restore]');
    await p.waitForSelector('[data-op=cancel]');
    assert.match(prompt, /내 컴퓨터와 팀원/);
    p.on('dialog', dismiss);
    assert.ok(fs.existsSync(temp + '/data/vault/pending'));
    await click('[data-op=cancel]');
    await p.waitForFunction(() =>
      document.querySelector('#msg').textContent.includes('예약을 취소')
    );
    assert.equal(fs.existsSync(temp + '/data/vault/pending'), false);
    await p.setViewportSize({ width: 390, height: 780 });
    for (const key of ['dashboard', ...optional, 'admin']) {
      if (optional.includes(key)) await bookmark(key);
      else await click('[data-key=' + key + ']');
      await p.waitForSelector('#screen .box');
      assert.ok(
        await p.evaluate(() => document.body.scrollWidth <= window.innerWidth + 1),
        key + ' mobile width'
      );
    }
    assert.deepEqual(errors, []);
    console.log('work tests passed');
  } catch (e) {
    console.log((await p.locator('body').innerText()).slice(0, 400));
    throw e;
  } finally {
    await browser.close();
  }
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    server.closeAllConnections();
    server.close();
    require('../../src/db').close();
    require('../../src/team/peerStore').db.close();
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  });
