const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('fs');
const temp = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'impact-ui-'));
Object.assign(process.env, {
  ALETHEIA_TEST_MEMORY: '1',
  ALETHEIA_TEST_UPLOADS: temp,
  TEAM_SETTINGS_JSON: temp + '/settings.json',
});
fs.writeFileSync(process.env.TEAM_SETTINGS_JSON, JSON.stringify({ self: { name: 'test', port: 3000 } }));
const app = require(process.cwd() + '/src/server');
const events = require(process.cwd() + '/src/team/events');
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
      await post('schedules', { title, category_id: 1, planned_start: day(0), planned_end: day(2) });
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
    await click('#add-dependency-btn');
    const form = '#dependency-create-form ';
    for (const [key, v] of Object.entries({
      current_id: '1',
      succ_type: 'schedule',
      succ_id: '2',
      relation: 'FS',
    }))
      await p.selectOption(form + '[name=' + key + ']', v);
    await p.fill(form + '[name=lag_days]', '1');
    await click(form + 'button[type=submit]');
    await p.waitForSelector('#dependency-create-modal.hidden', { state: 'attached' });
    assert.equal((await rows())[1].forecast_start, day(4));
    await click('#impact-ranking');
    await p.waitForSelector('.impact-rank');
    assert.match(await p.textContent('.impact-rank'), /2건/);
    await click('.impact-rank summary');
    await p.locator('#impact-dialog').screenshot({ path: temp + '/aletheia-ranking.png' });
    await click('#impact-dismiss');
    await click('[data-view=list]');
    await click('[data-action=edit-schedule][data-id="1"]');
    await p.fill('#schedule-form [name=planned_end]', day(4));
    const seq = events.latestSeq();
    await click('#schedule-submit-btn');
    await p.waitForSelector('#impact-dialog[open]');
    assert.equal(await p.locator('.impact-change').count(), 3);
    assert.equal(seq, events.latestSeq());
    await p.locator('#impact-dialog').screenshot({ path: temp + '/aletheia-preview.png' });
    await p.keyboard.press('Escape');
    assert.equal((await rows())[0].planned_end, day(2));
    assert.equal(await p.inputValue('#schedule-form [name=planned_end]'), day(4));
    await click('#schedule-submit-btn');
    await click('#impact-apply');
    await p.waitForSelector('#schedule-modal.hidden', { state: 'attached' });
    assert.equal((await rows())[2].forecast_end, day(11));
    await click('[data-view=gantt]');
    await click('#show-arrows-btn');
    await p.waitForSelector('path.arrow-strong[data-relation=FS]', { state: 'attached' });
    const drag = async (group) => {
      await p.waitForTimeout(350);
      const bar = p.locator('.gantt-bar[data-schedule-id="1"]').first();
      await bar.scrollIntoViewIfNeeded();
      const { x, y, width, height } = await bar.boundingBox();
      if (group) await p.keyboard.down('Shift');
      await p.mouse.move(x + width / 2, y + height / 2);
      await p.mouse.down();
      await p.mouse.move(x + width / 2 + 32, y + height / 2, { steps: 6 });
      await p.mouse.up();
      if (group) await p.keyboard.up('Shift');
      await p.waitForSelector('#impact-dialog[open]');
    };
    await drag(false);
    await click('#impact-dismiss');
    await drag(true);
    assert.equal(await p.locator('.impact-change > span').filter({ hasText: '편집' }).count(), 2);
    await p.setViewportSize({ width: 390, height: 780 });
    assert.ok(await p.locator('.impact-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await click('#impact-apply');
    await p.waitForTimeout(300);
    console.log((await rows()).map((r) => [r.id, r.planned_start, r.forecast_start]));
    assert.equal((await rows()).find((r) => r.id === 1).planned_start, day(1));
    assert.equal((await rows()).find((r) => r.id === 1).forecast_start, day(1));
    assert.equal((await rows()).find((r) => r.id === 3).forecast_end, day(12));
    await p.keyboard.press('Control+z');
    await p.waitForTimeout(250);
    assert.equal((await rows()).find((r) => r.id === 1).planned_start, day(0));
    assert.equal((await rows()).find((r) => r.id === 3).forecast_end, day(11));
    assert.deepEqual(errors, []);
    console.log(
      'Chromium passed: FS create, ranking, preview, no event, cancel/apply, drag, group, mobile, undo'
    );
    await require('./schedule-history.cjs')(p, base, day);
    assert.deepEqual(errors, []);
    await require('./report-links.cjs')(browser, base, temp, today);
    await require('./report-sync.cjs')(browser, base, temp, today);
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
    fs.rmSync(temp, { recursive: true, force: true });
  });
