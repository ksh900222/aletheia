const assert = require('node:assert/strict');

// Continue from the group move/undo in gantt.cjs. A second window changes
// the plan after the undo but before the owner asks to redo it.
module.exports = async function checkScheduleHistory(page, base, day) {
  const url = path => base + '/api/' + path;
  const get = async path => (await page.request.get(url(path))).json();
  const put = async (path, data) => {
    const result = await page.request.put(url(path), { data });
    assert.ok(result.ok(), await result.text());
  };
  const replay = async key => {
    await page.keyboard.press('Control+' + key);
    await page.evaluate(() => historyQueue);
  };
  await put('schedules/1', { planned_end: day(5) });
  await replay('y');
  await page.locator('#toast-container').getByText(/다시 실행 실패/).waitFor();
  assert.equal((await get('schedules/1')).planned_end, day(5));
  assert.equal((await get('schedules/2')).planned_start, day(0));

  // Copy, change its status, undo both and redo both. The copy now has a
  // different ID. Replaying its status must target the replacement.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(async date => {
    await copyScheduleFromGantt(findScheduleById(1), date, date);
  }, day(6));
  const newest = async () => Math.max(...(await get('schedules')).map(s => s.id));
  const old = await newest();
  assert.ok(old > 3);
  await page.click('[data-view=list]');
  const status = id => '#schedule-rows [data-action=cycle-status][data-id="' + id + '"]';
  const original = (await get('schedules/' + old)).status;
  await page.click(status(old));
  await page.waitForFunction(({ old, original }) =>
    state.allSchedules.find(s => s.id === old).status !== original, { old, original });
  const edited = (await get('schedules/' + old)).status;
  assert.notEqual(edited, original);
  await replay('z');
  await replay('z');
  assert.equal(await newest(), 3);
  await replay('y');
  const copy = await newest();
  assert.ok(copy > old);
  await replay('y');
  assert.equal((await get('schedules/' + copy)).status, edited);
  await replay('z');

  // A report added after the copy prevents Ctrl+Z from removing its schedule.
  const report = await page.request.post(url('reports'), { data: {
    report_date: day(6), category_ids: [1], schedule_ids: [copy], body: '사본 업무',
  } });
  assert.ok(report.ok(), await report.text());
  await replay('z');
  await page.locator('#toast-container').getByText(/실행 취소 실패/).waitFor();
  assert.equal(await newest(), copy);
  assert.equal((await get('reports/' + (await report.json()).id)).body, '사본 업무');
  const editor = await page.context().browser().newPage({ viewport: { width: 1440, height: 900 } });
  const messages = [];
  editor.setDefaultTimeout(8000);
  editor.on('dialog', async dialog => {
    messages.push(dialog.message());
    await dialog.accept();
  });
  editor.on('pageerror', error => messages.push(error.message));
  await editor.route('**/*', route => route.request().url().startsWith(base)
    ? route.continue() : route.abort());
  try {
    await editor.goto(base);
    await editor.locator('#category-list li').first().click();
    await editor.click('[data-view=list]');
    const edge = (await get('dependencies')).find(d => d.link_type === 'strong');
    const edit = '[data-action=edit-dep][data-id="' + edge.id + '"]';
    const path = 'dependencies/' + edge.id;
    await editor.click(edit);
    const lag = '#dependency-form [name=lag_days]';
    await editor.fill(lag, '8');
    await put(path, { lag_days: 3 });
    const refused = editor.waitForResponse(r => r.url() === url(path) && r.request().method() === 'PUT');
    await editor.click('#dependency-form button[type=submit]');
    assert.equal((await refused).status(), 409);
    assert.equal(await editor.inputValue(lag), '8');
    assert.equal((await get(path)).lag_days, 3);
    await editor.click('#dependency-form [data-close]');
    assert.match(messages.shift(), /일정 간 연결이 변경/);
    await editor.click(edit);
    await editor.waitForSelector(lag);
    assert.equal(await editor.inputValue(lag), '3');
    await editor.click('#dependency-form [data-close]');

    // Add another link in the gap between reviewing and confirming deletion.
    const schedule = 'schedules/' + copy;
    await editor.route(url(schedule), async route => {
      if (route.request().method() === 'DELETE') {
        const added = await page.request.post(url('dependencies'), { data: {
          pred_type: 'schedule', pred_id: 2, succ_type: 'schedule', succ_id: copy, link_type: 'weak',
        } });
        assert.equal(added.status(), 201);
      }
      await route.continue();
    });
    const stopped = editor.waitForResponse(r => r.url() === url(schedule) && r.request().method() === 'DELETE');
    await editor.click('[data-action=delete-schedule][data-id="' + copy + '"]');
    assert.equal((await stopped).status(), 409);
    await editor.waitForSelector('[data-action=delete-schedule][data-id="' + copy + '"]:enabled');
    assert.match(messages.shift(), /일정 간 연결 1건.*리포트 1건/);
    assert.match(messages.shift(), /삭제 실패/);
    assert.deepEqual(messages, []);
    assert.equal((await get(schedule)).id, copy);
  } finally {
    await editor.close();
  }
  console.log('History passed: stale group redo, replacement IDs, protected copy, stale links and deletion');
};
