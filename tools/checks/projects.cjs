// Run two independent servers, each with its own SQLite DB. Both the planner
// and the encrypted feed are restricted to ephemeral loopback ports here.
const { fork } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
if (process.argv[2] === 'member') {
  const home = process.argv[3];
  Object.assign(process.env, {
    ALETHEIA_TEST_MEMORY: '1',
    ALETHEIA_HOME: home,
    ALETHEIA_TEST_UPLOADS: home,
    TEAM_SETTINGS_JSON: path.join(home, 'settings.json'),
  });
  fs.writeFileSync(process.env.TEAM_SETTINGS_JSON, '{}');
  if (path.basename(home).startsWith('개인')) {
    const os = require('node:os');
    const issuer = path.basename(home) === '개인1';
    os.hostname = () => (issuer ? 'VNV-DESK' : 'VNV-LAPTOP');
    os.platform = () => (issuer ? 'win32' : 'linux');
    os.version = () => 'Ubuntu';
  }
  const net = require('../../src/projects/transport');
  const original = net.serve,
    request = net.request;
  net.addresses = () => ['127.0.0.1', '10.123.45.67'];
  net.serve = (...args) => {
    const s = original(...args),
      listen = s.listen.bind(s);
    s.listen = (port, ip, cb) =>
      listen(0, '127.0.0.1', () => {
        process.send(s.address().port);
        cb();
      });
    return s;
  };
  let peerPort = +process.argv[4];
  process.on('message', (port) => {
    peerPort = port;
  });
  net.request = (keys, d, body) => {
    assert.ok(peerPort);
    return request(keys, d, body, peerPort);
  };
  const app = require('../../src/server');
  const server = app.listen(0, '127.0.0.1', () => process.send(server.address().port));
  process.on('disconnect', () => process.exit(0));
} else {
  const { chromium } = require('playwright');
  const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'aletheia-peers-'));
  const children = [],
    errors = [];
  let browser;
  async function openHomeTools(page) {
    await page.waitForSelector('#home-tools > summary');
    assert.equal(await page.isVisible('#home-panel'), false);
    await page.click('#home-tools > summary');
    await page.waitForSelector('#home-panel');
  }
  async function member(name, port = 0, blank = false) {
    const dir = path.join(temp, name);
    fs.mkdirSync(dir);
    const child = fork(__filename, ['member', dir, String(port)], { silent: true });
    child.stderr.pipe(process.stderr);
    children.push(child);
    const base = 'http://127.0.0.1:' + (await once(child, 'message'))[0];
    const p = await (
      await browser.newContext({ viewport: { width: 1440, height: 980 } })
    ).newPage();
    p.setDefaultTimeout(5500);
    p.on('pageerror', (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    p.on('dialog', (d) => d.accept(d.type() === 'prompt' ? name : undefined));
    await p.route('**/*', (r) => (r.request().url().startsWith(base) ? r.continue() : r.abort()));
    const post = async (route, data) => {
      const result = await p.request.post(base + '/api/' + route, { data });
      assert.ok(result.ok(), await result.text());
    };
    if (blank) {
      await p.goto(base + '/work.html#devices');
      await p.waitForSelector('#issue');
      return { child, p, base, post };
    }
    const day = (n) => new Date(Date.now() + 9 * 3600000 + 86400000 * n).toISOString().slice(0, 10);
    await post('categories', { name: '검증 프로젝트' });
    await post('schedules', {
      title: name === '설계' ? '부품 설계' : '시제품 시험',
      description: name + ' 일정 설명',
      category_id: 1,
      planned_start: day(0),
      planned_end: day(3),
    });
    await p.goto(base);
    await p.click('#projects-link');
    await p.fill('#project-editor [name=title]', '시제품 개발');
    await p.fill('#project-editor [name=alias]', name);
    assert.equal(await p.locator('#project-editor input[type=checkbox]').count(), 0);
    await p.click('#project-editor button');
    await p.waitForSelector('#goto-share');
    await p.goto(base);
    await openHomeTools(p);
    await p.click('#home-legacy');
    await p.waitForSelector('#category-list li');
    await post('categories', { name: '개인 기록' });
    await post('schedules', {
      title: '공유하지 않을 개인 일정',
      category_id: 2,
      planned_start: day(0),
      planned_end: day(3),
    });
    await p.goto(base + '/work.html#devices');
    await p.waitForSelector('#issue');
    return { child, p, base };
  }
  async function categoryChanges() {
    const { p, base, post } = await member('카테고리 담당자', 0, true);
    await post('work/projects/save', { title: 'VnV', alias: '가' });
    await post('work/projects/save', { title: '검증', alias: '나' });
    const url = base + '/api/categories/';
    const headers = { 'X-Aletheia-Project': '1' };
    const create = (route, data, project) =>
      p.request.post(base + '/api/' + route, {
        headers: { 'X-Aletheia-Project': String(project) },
        data,
      });
    const category = { name: '원래 이름', description: '원래 설명', color: '#445566' };
    const add = (title, project = 1) =>
      create(
        'schedules',
        {
          category_id: project,
          title,
          planned_start: '2026-08-01',
          planned_end: '2026-08-02',
        },
        project
      );
    for (const project of [1, 2]) {
      assert.equal((await create('categories', category, project)).status(), 201);
      assert.equal((await create('categories', category, project)).status(), 409);
      assert.equal((await add('공통', project)).status(), 201);
      assert.equal(
        (
          await create(
            'reports',
            {
              body: '보존할 기록',
              report_date: '2026-08-01',
              schedule_ids: [project],
              category_ids: [project],
            },
            project
          )
        ).status(),
        201
      );
    }
    await add('첫 번째');
    await p.goto(base);
    await p.getByText('원래 이름 · VnV', { exact: true }).first().waitFor();
    await p.getByText('원래 이름 · 검증', { exact: true }).first().waitFor();
    assert.equal((await p.request.get(url + '2/impact', { headers })).status(), 404);
    assert.equal(
      (await p.request.put(url + '2', { headers, data: { name: '금지' } })).status(),
      404
    );
    assert.equal((await p.request.delete(url + '2', { headers })).status(), 404);
    assert.equal((await p.request.delete(url + '1', { headers })).status(), 409);
    await p.goto(base);
    await p.selectOption('#home-project', '1');
    await p.locator('#category-list li').filter({ hasText: '원래 이름' }).click();
    await p.click('#edit-category-btn');
    await p.waitForSelector('#category-form');
    const form = p.locator('#category-form');
    const field = (name) => form.locator('[name=' + name + ']');
    assert.equal(await field('name').inputValue(), '원래 이름');
    assert.equal(await field('description').inputValue(), '원래 설명');
    assert.equal(await field('color').inputValue(), '#445566');
    assert.match(await p.innerText('#category-usage'), /^VnV$/);
    await field('name').fill('변경된 이름');
    await field('description').fill('변경된 설명');
    await field('color').fill('#318772');
    await form.locator('[type=submit]').click();
    await p.waitForFunction(
      () => document.querySelector('#cat-title').textContent === '변경된 이름'
    );
    assert.equal(await p.innerText('#cat-desc'), '변경된 설명');
    await p.reload();
    await p.locator('#category-list li').filter({ hasText: '변경된 이름' }).click();
    await p.click('#edit-category-btn');
    await p.waitForSelector('#category-form');
    assert.equal(await field('color').inputValue(), '#318772');
    await form.locator('[data-close]').click();
    await p.click('#delete-category-btn');
    const dialog = p.locator('#category-delete');
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /총 2건/);
    assert.deepEqual(await dialog.locator('li').allTextContents(), ['VnV2건']);
    if (process.env.CATEGORY_PREVIEW)
      await dialog.screenshot({ path: process.env.CATEGORY_PREVIEW });
    await dialog.locator('[value=cancel]').click();
    assert.equal((await p.request.get(url + '1')).status(), 200);
    await p.click('#delete-category-btn');
    await dialog.waitFor();
    await add('추가 일정');
    const remove = async () => {
      const result = p.waitForResponse(
        (r) => r.url() === url + '1' && r.request().method() === 'DELETE'
      );
      await dialog.locator('[value=delete]').click();
      return (await result).status();
    };
    assert.equal(await remove(), 409);
    assert.equal((await p.request.get(url + '1')).status(), 200);
    await p.click('#delete-category-btn');
    await dialog.waitFor();
    assert.match(await dialog.innerText(), /총 3건/);
    assert.equal(await remove(), 204);
    await p.waitForSelector('#category-view', { state: 'hidden' });
    assert.deepEqual(
      (await (await p.request.get(url)).json()).map((c) => c.name),
      ['원래 이름']
    );
    const remaining = await (await p.request.get(base + '/api/schedules')).json();
    assert.deepEqual(
      remaining.map((s) => s.id),
      [2]
    );
    const second = await (await p.request.get(url + '2')).json();
    assert.equal(second.color, category.color);
    assert.equal(second.description, category.description);
    const reports = await (
      await p.request.get(base + '/api/reports', { headers: { 'X-Aletheia-Project': '2' } })
    ).json();
    assert.equal(reports[0].schedules[0].id, 2);
    assert.equal(
      (await (await p.request.get(base + '/api/reports')).json())[0].body,
      '보존할 기록'
    );
    const admin = await (await p.request.get(base + '/api/work/admin')).json();
    await post('work/admin/recover', { id: admin.trash[0].id });
    const restored = await (await p.request.get(base + '/api/schedules', { headers })).json();
    assert.deepEqual(
      restored.map((s) => s.id),
      [1, 3, 4]
    );
    assert.equal((await (await p.request.get(url, { headers })).json())[0].name, '변경된 이름');
    await p.selectOption('#home-project', '');
    await p.getByText('원래 이름 · 검증', { exact: true }).first().waitFor();
    await p.click('#add-category-btn');
    await p.selectOption('#category-project', '1');
    await field('name').fill('전체에서 추가');
    await form.locator('[type=submit]').click();
    await p.getByText('전체에서 추가 · VnV', { exact: true }).first().waitFor();
    const listed = await (await p.request.get(url, { headers })).json();
    assert.equal(listed.at(-1).name, '전체에서 추가');
    await p.close();
    console.log(
      'Category changes passed: name, color, description, project boundaries, preview, cancel, stale and confirmed deletion'
    );
  }
  async function emptyReceiver() {
    // The recipient has never created a category, a schedule or a project.
    const linux = await member('Linux', 0, true);
    const { p, base, post } = linux;
    await post('categories', { name: '시험', description: '성능 검증 범위' });
    await post('categories', { name: '개인 일정' });
    for (const title of ['검증 계획', '개인 일정'])
      await post('schedules', {
        title,
        category_id: title === '개인 일정' ? 2 : 1,
        planned_start: '2026-01-01',
        planned_end: '2026-01-05',
      });
    await post('reports', {
      report_date: '2026-01-02',
      body: '과거 시험 리포트',
      schedule_ids: [1],
      category_ids: [1],
    });
    await post('work/projects/save', { title: 'VnV', alias: 'Linux' });
    await post('work/projects/save', { title: '개인', alias: 'Linux', ids: [2] });
    await post('work/projects/save', { title: '기본 개인 프로젝트', alias: '나', ids: [1] });
    await post('collab-links', {
      title: '내 링크',
      url: 'https://example.org/local',
      project_ids: [1],
    });
    const opened = once(linux.child, 'message');
    await p.fill('#issue [name=name]', 'Linux');
    await p.click('#issue button');
    const win = await member('Windows', (await opened)[0], true);
    const receiver = win.p;
    const listening = once(win.child, 'message');
    await receiver.fill('#join [name=name]', 'Windows');
    await receiver.fill('#join [name=code]', await p.inputValue('#grant-code input'));
    await receiver.click('#join button');
    linux.child.send((await listening)[0]);
    await p.click('[data-approve]');
    await p.waitForFunction(() =>
      document.querySelector('#device-list')?.innerText.includes('연결된 기기 · 1')
    );
    await receiver.goto(win.base);
    await receiver.waitForSelector('#home-tools > summary');
    assert.equal(await receiver.isVisible('#home-sync'), false);
    assert.equal(await receiver.locator('#home-project option').count(), 1);
    await p.goto(base);
    await p.selectOption('#home-project', '1');
    await openHomeTools(p);
    await p.click('#home-legacy');
    await p.waitForSelector('#category-list li');
    await openHomeTools(p);
    assert.equal(await p.isVisible('#home-legacy'), false);
    await p.click('#home-offers button');
    await p.waitForFunction(() =>
      document.querySelector('#home-received')?.textContent.includes('수락 대기')
    );
    await p.click('#collab-btn');
    assert.equal(await p.isVisible('#home-panel'), false);
    await p.click('#collab-add-btn');
    await p.fill('#collab-form [name=url]', 'https://example.org/shared');
    await p.fill('#collab-form [name=title]', '시험 문서');
    await p.selectOption('#collab-form [name=category_id]', '1');
    assert.ok(!(await p.isChecked('#collab-form [name=share]')));
    await p.check('#collab-form [name=share]');
    await p.click('#collab-form [type=submit]');
    await p.waitForSelector('#collab-modal', { state: 'hidden' });
    await openHomeTools(receiver);
    await receiver.click('#home-sync');
    await receiver.waitForSelector('#home-tools.pending');
    await receiver.keyboard.press('Escape');
    assert.equal(await receiver.isVisible('#home-sync'), false);
    await receiver.waitForSelector('#project-request-open');
    assert.match(
      await receiver.innerText('#project-request-text'),
      /Linux · VnV · 팀 전체 공유 요청/
    );
    await receiver.click('#project-request-open');
    await receiver.waitForSelector('#home-tools[open] .request-target:focus');
    assert.equal(await receiver.locator('#home-project option').count(), 1);
    await receiver.click('#home-sync');
    await receiver.waitForSelector('#home-sync:enabled');
    assert.equal(await receiver.isVisible('#project-request'), false);
    const vnv = receiver.getByRole('group', { name: /Linux · VnV/ });
    assert.deepEqual(await vnv.locator('button').allTextContents(), ['수락', '거절']);
    await vnv.getByRole('button', { name: '수락' }).click();
    await receiver.waitForSelector('#category-list [role=button]');
    assert.equal(await receiver.inputValue('#home-project'), '1');
    const check = async () => {
      assert.equal(await receiver.isVisible('#home-received'), false);
      assert.equal(await receiver.isVisible('#home-note'), false);
      assert.equal(await receiver.isVisible('#home-sync'), false);
      assert.ok((await receiver.locator('#home-scope').boundingBox()).height <= 44);
      if (process.env.HOME_SIDEBAR_PREVIEW)
        await receiver.locator('.sidebar').screenshot({
          path:
            process.env.HOME_SIDEBAR_PREVIEW +
            (await receiver.inputValue('#home-project')) +
            '.png',
        });
      await receiver.click('#all-view-btn');
      await receiver.waitForSelector('.gantt-bar[data-owner]');
      await receiver.waitForFunction(() => {
        const bar = document.querySelector('.gantt-bar[data-owner]');
        const box = document.querySelector('#schedule-gantt').getBoundingClientRect();
        return (
          bar?.title.includes('검증 계획') &&
          bar.getBoundingClientRect().left < box.right &&
          bar.getBoundingClientRect().right > box.left
        );
      });
      assert.doesNotMatch(await receiver.textContent('#schedule-gantt'), /개인 일정/);
      await receiver.click('#category-list [role=button]');
      assert.equal(await receiver.isVisible('#edit-category-btn'), false);
      assert.equal(await receiver.isVisible('#delete-category-btn'), false);
      assert.match(await receiver.innerText('#cat-desc'), /성능 검증 범위/);
      assert.match(await receiver.innerText('#shared-category-records'), /과거 시험 리포트/);
      await receiver.click('#all-reports-btn');
      await receiver.locator('#all-reports-content .report-item-body').first().click();
      assert.match(await receiver.innerText('#team-report-viewer-body'), /과거 시험 리포트/);
      await receiver.click('#team-report-viewer-modal [data-close]');
      await receiver.click('#collab-btn');
      await receiver.waitForSelector('#collab-rows a[href="https://example.org/shared"]');
      assert.doesNotMatch(await receiver.innerText('#collab-rows'), /내 링크/);
      assert.equal(await receiver.locator('#collab-rows button').count(), 0);
    };
    await check();
    await receiver.selectOption('#home-project', '');
    await receiver.waitForFunction(() =>
      document.querySelector('#home-received')?.textContent.includes('VnV')
    );
    await check();
    const shared = p.locator('#collab-rows tr').filter({ hasText: '시험 문서' });
    await shared.locator('[data-collab-action=hide]').click();
    await shared.waitFor({ state: 'hidden' });
    await openHomeTools(receiver);
    await receiver.click('#home-sync');
    await receiver.locator('#collab-rows a').waitFor({ state: 'detached' });
    await receiver.click('#all-reports-btn');
    await receiver.locator('#all-reports-content .report-item-body').first().click();
    await receiver.fill('#team-comments-input', '전체 보기 의견');
    await receiver.click('#team-comments-submit');
    await receiver.waitForFunction(() =>
      document.querySelector('#team-report-viewer-modal')?.innerText.includes('전체 보기 의견')
    );
    assert.equal(
      (await (await p.request.get(base + '/api/reports/1')).json()).comments[0].body,
      '전체 보기 의견'
    );
    await receiver.click('#team-report-viewer-modal [data-close]');
    await receiver.click('#all-view-btn');
    // New work created on the previously empty PC is visible in reverse after just one acceptance.
    for (const [route, data] of [
      ['categories', { name: '상호 검증' }],
      [
        'schedules',
        {
          title: 'Windows 일정',
          category_id: 1,
          planned_start: '2026-12-01',
          planned_end: '2026-12-04',
        },
      ],
      ['reports', { report_date: '2026-12-01', body: 'Windows 리포트', category_ids: [1] }],
    ]) {
      const result = await receiver.request.post(win.base + '/api/' + route, {
        headers: { 'X-Aletheia-Project': '1' },
        data,
      });
      assert.ok(result.ok(), await result.text());
    }
    await openHomeTools(p);
    await p.click('#home-sync');
    await p.locator('#category-list [role=button]').filter({ hasText: '상호 검증' }).click();
    await p.waitForSelector('.gantt-bar[data-owner][title*="Windows 일정"]');
    assert.match(await p.innerText('#shared-category-records'), /Windows 리포트/);
    const project = (await (await p.request.get(base + '/api/work/projects')).json()).projects[0];
    await post('work/projects/stop', { id: project.grants[0].id });
    await openHomeTools(receiver);
    await receiver.click('#home-sync');
    await receiver.waitForSelector('.gantt-bar[data-owner]', { state: 'detached' });
    assert.equal(await receiver.locator('#category-list [role=button]').count(), 0);
    for (const x of [linux, win]) {
      await x.p.context().close();
      x.child.kill();
    }
    console.log(
      'Empty recipient passed: VnV and All, categories, Gantt, reports, comments, explicit links, revocation'
    );
  }
  async function ownComputers() {
    const a = await member('개인1', 0, true);
    const { p } = a;
    const mode = p.locator('#personal-mode');
    const warning = p.locator('#personal-warning');
    await p.fill('#issue [name=name]', '김석현');
    assert.equal(await mode.isChecked(), false);
    for (const cancel of ['button', 'escape']) {
      await mode.click();
      await warning.waitFor();
      assert.match(await warning.innerText(), /한 사람이 여러 컴퓨터/);
      if (cancel === 'button') await warning.locator('[value=cancel]').click();
      else await p.keyboard.press('Escape');
      await p.waitForFunction(() => !document.querySelector('#personal-mode').checked);
    }
    await mode.click();
    await warning.locator('[value=ok]').click();
    await p.waitForFunction(() =>
      document.querySelector('#issue button').innerText.includes('내 컴퓨터')
    );
    assert.equal(await mode.isChecked(), true);
    assert.equal(await p.locator('#grant-code input').count(), 0);
    await a.post('categories', { name: '동기화 검증' });
    await a.post('schedules', {
      category_id: 1,
      title: '작업',
      planned_start: '2026-12-16',
      planned_end: '2026-12-17',
    });
    await a.post('work/projects/save', { title: 'VnV', alias: '나', ids: [1] });
    const opened = once(a.child, 'message');
    await p.click('#issue button');
    const b = await member('개인2', (await opened)[0], true);
    const code = await p.inputValue('#grant-code input');
    assert.match(code, /^ALM1:/);
    const listening = once(b.child, 'message');
    await b.p.fill('#join [name=code]', code);
    assert.equal(await b.p.isVisible('#join [name=name]'), false);
    await b.p.click('#join button');
    a.child.send((await listening)[0]);
    await p.waitForSelector('[data-personal][data-approve]');
    assert.equal(await p.locator('#grant-code input').count(), 0);
    await p.click('[data-personal][data-approve]');
    await p.waitForSelector('[data-personal][data-approve]', { state: 'detached' });
    await b.post('work/projects/poll', {});
    await b.p.waitForFunction(() =>
      document.querySelector('#device-list').innerText.includes('내 컴퓨터 · 김석현')
    );
    assert.equal(await b.p.locator('#issue').isVisible(), true);
    assert.equal(await b.p.locator('#join').isVisible(), true);
    assert.equal(await b.p.inputValue('#issue [name=name]'), '김석현');
    await b.p.click('#issue button');
    await b.p.waitForSelector('#grant-code input');
    assert.match(await b.p.inputValue('#grant-code input'), /^AL2:/);
    await b.p.click('#personal-mode');
    await b.p.click('#personal-warning [value=ok]');
    await b.p.waitForFunction(() =>
      document.querySelector('#issue button').innerText.includes('내 컴퓨터')
    );
    await b.p.click('#issue button');
    await b.p.waitForFunction(() =>
      document.querySelector('#grant-code input')?.value.startsWith('ALM1:')
    );
    const labels = await b.p.locator('#device-list .machine-details').allTextContents();
    assert.equal(labels.length, 2);
    assert.doesNotMatch(labels.join(' '), /10\.123\.45\.67/);
    assert.match(labels[0], /VNV-LAPTOP\s*Ubuntu\s*127\.0\.0\.1\s*ID [A-F0-9]{10}/);
    assert.match(labels[1], /VNV-DESK\s*Windows\s*127\.0\.0\.1\s*ID [A-F0-9]{10}/);
    const daily = { report_date: '2026-12-17', schedule_ids: [1], category_ids: [1], daily: true };
    await a.post('reports', { ...daily, body: '작업 A' });
    await b.post('work/projects/poll', {});
    await b.post('reports', { ...daily, body: '작업 B' });
    await a.post('work/projects/poll', {});
    const read = async (client) =>
      (await client.p.request.get(client.base + '/api/reports?schedule_id=1')).json();
    const [merged] = await read(a);
    assert.equal((await read(b)).length, 1);
    assert.match(merged.body, /\]\n작업 A[\s\S]+\]\n작업 B/);
    assert.doesNotMatch(merged.body, /컴퓨터|VNV-|127\.0\.0\.1/);
    assert.deepEqual(
      merged.personalSources.map((x) => x.machine.hostname),
      ['VNV-DESK', 'VNV-LAPTOP']
    );
    const update = async (client, data) => {
      const response = await client.p.request.put(client.base + '/api/reports/1', { data });
      assert.ok(response.ok(), await response.text());
    };
    await update(a, { base_body: merged.body, body: merged.body + '\n후속 A' });
    await b.post('work/projects/poll', {});
    await update(b, { base_body: merged.body, body: merged.body + '\n후속 B' });
    const final = (await read(b))[0].body;
    for (const text of ['작업 A', '작업 B', '후속 A', '후속 B'])
      assert.equal(final.split(text).length, 2);
    await a.post('work/projects/poll', {});
    assert.equal((await read(a))[0].body, final);
    await p.goto(a.base);
    await p.click('#all-reports-btn');
    await p.click('#all-reports-date-clear');
    await p.locator('#all-reports-content .report-item-body').first().click();
    await p.waitForSelector('#report-entries textarea');
    const entries = p.locator('#report-entries .report-entry');
    assert.equal(await entries.count(), 4);
    for (const [i, text] of ['작업 A', '작업 B', '후속 A', '후속 B'].entries()) {
      const entry = entries.nth(i);
      const info = await entry.locator('.report-entry-info').innerText();
      assert.match(info, /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
      assert.ok(
        info.includes(i % 2 ? 'VNV-LAPTOP · Ubuntu · 127.0.0.1' : 'VNV-DESK · Windows · 127.0.0.1')
      );
      assert.doesNotMatch(info, /10\.123\.45\.67/);
      assert.equal(await entry.locator('textarea').inputValue(), text);
    }
    assert.equal(await p.inputValue('#report-body'), '');
    if (process.env.INLINE_PREVIEW)
      await p.locator('#report-body-field').screenshot({ path: process.env.INLINE_PREVIEW });
    const original = (await read(a))[0];
    await entries.nth(1).locator('textarea').fill('작업 B 수정\n두 번째 줄');
    await p.fill('#report-body', '세 번째 작업 A');
    const response = p.waitForResponse(
      (r) => r.url().endsWith('/api/reports/1') && r.request().method() === 'PUT'
    );
    await p.click('#report-form button[type=submit]');
    const saved = await response;
    assert.ok(saved.ok(), await saved.text());
    assert.doesNotMatch(saved.request().postData(), /VNV-|127\.0\.0\.1|10\.123\.45\.67/);
    const edited = await saved.json();
    assert.deepEqual(
      edited.personalSources.map((s) => s.text),
      ['작업 A', '작업 B 수정\n두 번째 줄', '후속 A', '후속 B', '세 번째 작업 A']
    );
    assert.deepEqual(
      edited.personalSources.map((s) => s.machine.hostname),
      ['VNV-DESK', 'VNV-LAPTOP', 'VNV-DESK', 'VNV-LAPTOP', 'VNV-DESK']
    );
    assert.equal(edited.personalSources[1].time, original.personalSources[1].time);
    assert.doesNotMatch(edited.body, /VNV-|127\.0\.0\.1/);
    const stale = await p.request.put(a.base + '/api/reports/1', {
      data: {
        personalEdit: {
          changes: [{ key: original.personalSources[1].key, text: '이전 화면의 수정' }],
          append: '',
        },
      },
    });
    assert.equal(stale.status(), 409);
    await b.post('work/projects/poll', {});
    assert.deepEqual((await read(b))[0].personalSources, edited.personalSources);
    await p.waitForSelector('#report-modal.hidden', { state: 'attached' });
    await p.locator('#all-reports-content .report-item-body').first().click();
    await entries.nth(4).waitFor();
    assert.equal(await entries.nth(4).locator('textarea').inputValue(), '세 번째 작업 A');
    const rename = async (client, title) => {
      const result = await client.p.request.put(client.base + '/api/schedules/1', {
        data: { title },
      });
      assert.ok(result.ok(), await result.text());
    };
    await rename(a, '작업 <b>데스크톱</b>');
    await rename(b, '작업 노트북');
    await b.p.click('#poll-personal');
    const form = b.p.locator('.personal-conflicts');
    await form.waitFor();
    assert.equal(await b.p.innerText('.sync-state'), '선택 필요');
    const text = await form.innerText();
    assert.match(text, /VNV-LAPTOP[\s\S]*작업 노트북/);
    assert.match(text, /VNV-DESK[\s\S]*작업 <b>데스크톱<\/b>/);
    assert.doesNotMatch(text, /day:|updated_at|category_id/);
    assert.equal(await form.locator('input:checked').count(), 0);
    await form.locator('[data-resolve]').click();
    assert.equal(await form.isVisible(), true);
    await b.p.setViewportSize({ width: 390, height: 820 });
    assert.ok(await form.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await form.locator('[value=remote]').first().check();
    await b.p.click('#poll-personal');
    assert.ok(await form.locator('[value=remote]').first().isChecked());
    for (const option of await form.locator('[value=remote]').all()) await option.check();
    await form.locator('[data-resolve]').click();
    await form.waitFor({ state: 'detached' });
    await a.post('work/projects/poll', {});
    await b.p.click('#poll-personal');
    await b.p.waitForFunction(
      () => document.querySelector('.sync-state')?.textContent === '자료 일치'
    );
    for (const client of [a, b]) {
      const schedule = await (await client.p.request.get(client.base + '/api/schedules/1')).json();
      assert.equal(schedule.title, '작업 <b>데스크톱</b>');
    }
    for (const [client, name] of [
      [a, '데스크'],
      [b, '노트북'],
    ]) {
      await update(client, {
        personalEdit: {
          changes: [{ key: edited.personalSources[0].key, text: name + ' 수정' }],
          append: name + ' 독립 기록',
        },
      });
    }
    await b.p.click('#poll-personal');
    await form.waitFor();
    assert.match(await form.innerText(), /별도로 추가한 기록/);
    assert.equal(await form.locator('fieldset').count(), 1);
    assert.deepEqual(await form.locator('dd').allTextContents(), ['노트북 수정', '데스크 수정']);
    await form.locator('[value=local]').check();
    await form.locator('[data-resolve]').click();
    await form.waitFor({ state: 'detached' });
    await a.post('work/projects/poll', {});
    for (const client of [a, b]) {
      const parts = (await read(client))[0].personalSources;
      assert.equal(parts.length, 7);
      assert.equal(parts[0].text, '노트북 수정');
      assert.deepEqual(
        parts
          .slice(-2)
          .map((x) => x.text)
          .sort(),
        ['노트북 독립 기록', '데스크 독립 기록']
      );
    }
    for (const x of [a, b]) {
      await x.p.context().close();
      x.child.kill();
    }
    console.log(
      'Personal pairing passed: explicit confirmation, cancel, Escape, separate one-time code, approval and shared name'
    );
  }
  (async () => {
    browser = await chromium.launch();
    await ownComputers();
    await categoryChanges();
    await emptyReceiver();
    const a = await member('설계');
    const opened = once(a.child, 'message');
    await a.p.fill('#issue [name=name]', '설계');
    await a.p.click('#issue button');
    await a.p.waitForSelector('#grant-code input');
    // Keep the user's clipboard intact. Simulate a LAN origin, denial,
    // a blocked fallback, then a successful modern Clipboard API call.
    const copy = a.p.locator('#grant-code button');
    const code = await a.p.inputValue('#grant-code input');
    const selected = () =>
      a.p.evaluate(() => {
        const input = document.querySelector('#grant-code input');
        return (
          document.activeElement === input &&
          input.selectionStart === 0 &&
          input.selectionEnd === input.value.length
        );
      });
    await a.p.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      document.execCommand = (command) => command === 'copy';
    });
    await copy.click();
    assert.ok(await selected());
    assert.match(await a.p.innerText('#grant-code p'), /복사했습니다/);
    await a.p.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async () => {
            throw new DOMException('denied', 'NotAllowedError');
          },
        },
      });
      document.execCommand = () => false;
    });
    await copy.click();
    assert.ok(await selected());
    assert.match(await a.p.innerText('#grant-code p'), /Ctrl\+C/);
    await a.p.evaluate(() => {
      document.execCommand = () => {
        throw Error('blocked');
      };
    });
    await copy.click();
    assert.ok(await selected());
    assert.match(await a.p.innerText('#grant-code p'), /Ctrl\+C/);
    await a.p.evaluate(() => {
      navigator.clipboard.writeText = async (text) => {
        window.copiedCode = text;
      };
    });
    await copy.click();
    assert.ok((await a.p.evaluate(() => window.copiedCode)) === code);
    assert.match(await a.p.innerText('#grant-code p'), /복사했습니다/);
    assert.doesNotMatch(await a.p.innerText('#msg'), /undefined|writeText|denied|blocked/);
    const b = await member('검증', (await opened)[0]);
    const p = b.p;
    const listening = once(b.child, 'message');
    await p.fill('#join [name=name]', '검증');
    await p.fill('#join [name=code]', await a.p.inputValue('#grant-code input'));
    await p.click('#join button');
    a.child.send((await listening)[0]);
    await a.p.waitForSelector('[data-approve]');
    await p.waitForSelector('[data-forget]');
    assert.equal(await a.p.innerText('#device-list b'), await p.innerText('#device-list b'));
    await a.p.click('[data-approve]');
    for (const x of [a, b]) {
      await x.p.waitForFunction(
        () =>
          !document.querySelector('[data-approve]') &&
          document.querySelector('#device-list')?.innerText.includes('연결된 기기 · 1')
      );
      await x.p.click('[data-key=projects]');
      await x.p.waitForSelector('#add-member');
      assert.equal(await x.p.locator('[data-person]').count(), 0);
    }
    // Team sharing is the default. Roster-only membership remains an explicit choice.
    await a.p.click('#add-member');
    await a.p.selectOption('#member-form [name=device]', { index: 1 });
    assert.equal(await a.p.inputValue('#member-form [name=scope]'), 'full');
    assert.equal(await a.p.inputValue('#member-form [name=source]'), 'team');
    await a.p.selectOption('#member-form [name=scope]', 'none');
    await a.p.click('#member-form [type=submit]');
    await a.p.waitForSelector('[data-configure]');
    assert.equal(await a.p.locator('[data-stop]').count(), 0);
    await a.p.click('[data-configure]');
    assert.equal(await a.p.inputValue('#member-form [name=scope]'), 'full');
    assert.equal(await a.p.inputValue('#member-form [name=source]'), 'team');
    await a.p.selectOption('#member-form [name=source]', 'invite');
    await a.p.click('#cancel-member');
    await a.p.click('[data-configure]');
    assert.equal(await a.p.inputValue('#member-form [name=source]'), 'team');
    await a.p.click('#cancel-member');
    const inspect = async (x) =>
      (await (await x.p.request.get(x.base + '/api/work/projects')).json()).projects;
    const [initial] = await inspect(a);
    assert.equal(initial.grants.length, 0);
    assert.equal(initial.members.length, 0);
    assert.equal(initial.roster.length, 1);
    const check = await a.p.request.post(a.base + '/api/work/projects/check-record', {
      data: { id: initial.id, mode: 'freeze' },
    });
    assert.equal((await check.json()).ready, false);
    await a.p.click('#share-roster');
    await a.p.waitForSelector('[data-cancel-request]');
    await a.p.click('[data-configure]');
    assert.equal(await a.p.locator('#member-form [value=team]').count(), 0);
    assert.match(await a.p.innerText('#member-form [name=source]'), /수락 대기/);
    assert.ok(await a.p.isDisabled('#member-form [type=submit]'));
    await a.p.click('#cancel-member');
    await p.click('#update-links');
    await p.click('[data-incoming]');

    await p.waitForSelector('[data-disconnect]');
    assert.equal(await p.locator('[data-incoming]').count(), 0);
    await a.p.click('#update-links');
    await a.p.waitForSelector('[data-disconnect]');
    for (const x of [a, b]) {
      const [first] = await inspect(x);
      assert.equal(first.roster.length, 1);
      assert.equal(first.grants.length, 1);
      assert.equal(first.members.length, 1);
      assert.equal(first.roster[0].pending, 0);
    }
    await p.waitForSelector('#net-people .ok');
    assert.equal(await p.locator('#net-timeline tbody tr').count(), 2);
    assert.doesNotMatch(await p.innerText('#net-timeline'), /공유하지/);
    await p.selectOption('#add-edge [name=remote]', { index: 1 });
    await p.selectOption('#add-edge [name=local]', '1');
    await p.click('#add-edge button');
    await p.waitForSelector('[data-op=preview]');
    if (process.env.PROJECT_PREVIEW) await p.screenshot({ path: process.env.PROJECT_PREVIEW });
    await p.click('[data-op=keep]');
    await p.click('[data-op=reopen]');
    const start = async (x) =>
      (await (await x.p.request.get(x.base + '/api/schedules/1')).json()).planned_start;
    const old = await start(b);
    await p.click('[data-op=preview]');
    await p.waitForSelector('[data-op=apply]');
    assert.equal(await start(b), old);
    await p.click('[data-op=apply]');
    await p.waitForFunction(() =>
      document.querySelector('#edge-list')?.textContent.includes('변경 필요 없음')
    );
    assert.notEqual(await start(b), old);
    assert.equal(await start(a), old);
    await p.click('#analyze');
    await p.waitForSelector('#to-links');
    assert.equal(await p.locator('#drill tbody tr').count(), 2);
    await p.click('#to-links');
    await p.setViewportSize({ width: 390, height: 810 });
    await p.waitForSelector('#net-people .ok');
    assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth + 1));
    const home = await a.p.context().newPage();
    home.setDefaultTimeout(4500);
    home.on('pageerror', (e) => errors.push(e.message));
    const create = async (route, data, scoped = false) => {
      const result = await home.request.post(a.base + '/api/' + route, {
        data,
        headers: scoped ? { 'X-Aletheia-Project': '1' } : {},
      });
      assert.ok(result.ok(), await result.text());
      return result.json();
    };
    const outside = await create('categories', { name: '다른 카테고리' });
    for (const [i, title] of ['현재 범위', '다른 범위'].entries()) {
      await create('collab-links', {
        title,
        url: 'https://example.org/' + i,
        category_id: i ? outside.id : 1,
      });
      await create('reports', {
        body: title,
        report_date: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10),
        category_ids: [1],
        schedule_ids: [i + 1],
      });
    }
    await create('sprint-groups', {
      name: '혼합 리뷰',
      members: [{ report_id: 1 }, { report_id: 2, snapshot_body: '다른 범위' }],
    });
    await create('collab-links', { title: '프로젝트 전용', url: 'https://example.org/test' }, true);
    const cat = await create('categories', { name: '프로젝트 카테고리' }, true);
    await create(
      'schedules',
      {
        title: '홈에서 생성',
        category_id: cat.id,
        planned_start: old,
        planned_end: old,
      },
      true
    );
    await home.goto(a.base);
    await home.waitForSelector('#home-project');
    assert.equal(await home.inputValue('#home-project'), '1');
    await home.click('#all-view-btn');
    await home.waitForSelector('#schedule-gantt [data-owner]');
    assert.equal(await home.locator('#schedule-gantt .gantt-bar').count(), 3);
    assert.doesNotMatch(await home.innerText('#category-list'), /다른 카테고리/);
    assert.match(await home.innerText('#category-list'), /프로젝트 카테고리/);
    await home.click('#collab-btn');
    await home.waitForSelector('#collab-rows a');
    assert.match(await home.innerText('#collab-rows'), /프로젝트 전용/);
    assert.doesNotMatch(await home.innerText('#collab-rows'), /다른 범위/);
    await home.click('#all-reports-btn');
    await home.getByText('현재 범위', { exact: true }).filter({ visible: true }).first().waitFor();
    assert.doesNotMatch(await home.innerText('#all-reports-content'), /다른 범위/);
    await home.click('#sprint-review-btn');
    await home.waitForSelector('.sprint-group-chip');
    assert.match(await home.innerText('#all-reports-content'), /현재 범위/);
    assert.doesNotMatch(await home.innerText('#all-reports-content'), /다른 범위/);
    assert.equal(await home.locator('.sprint-group-chip .delete').count(), 0);
    await home.selectOption('#home-project', '');
    await home.waitForFunction(() =>
      document.querySelector('#category-list')?.innerText.includes('다른 카테고리')
    );
    await home.click('#collab-btn');
    const otherLink = home.locator('#collab-rows tr').filter({ hasText: '다른 범위' });
    await otherLink.getByText('편집').click();
    await home.check('#collab-project-list input[value="1"]');
    await home.click('#collab-form [type=submit]');
    await otherLink.locator('.collab-tag').waitFor();
    await home.selectOption('#home-project', '1');
    await home.waitForSelector('body.project-scope');
    await home.click('#collab-btn');
    await otherLink.getByText('편집').click();
    assert.ok(await home.isChecked('#collab-project-list input[value="1"]'));
    assert.equal(await home.inputValue('#collab-form [name=category_id]'), String(outside.id));
    await home.uncheck('#collab-project-list input[value="1"]');
    await home.click('#collab-form [type=submit]');
    await otherLink.waitFor({ state: 'detached' });
    // A second project receives the same teammate. Freeze only that project.
    const second = await create('work/projects/save', {
      title: '동결 검증',
      alias: '설계',
    });
    const network = await (await home.request.get(a.base + '/api/work/projects')).json();
    const received = network.projects[0].members[0];
    await create('work/projects/receive', {
      id: second.id,
      device: received.device,
      uid: received.uid,
    });
    home.on('dialog', (d) => d.accept());
    await home.click('#freeze-btn');
    await home.selectOption('#record-project', String(second.id));
    await home.waitForSelector('#record-people .record-blocked');
    assert.ok(await home.isDisabled('#record-submit'));
    const projectTask = await p.request.post(b.base + '/api/schedules', {
      headers: { 'X-Aletheia-Project': '1' },
      data: {
        category_id: 1,
        title: '개발 중 업무',
        planned_start: '2026-12-01',
        planned_end: '2026-12-02',
      },
    });
    assert.ok(projectTask.ok());
    const { schedule: task } = await projectTask.json();
    const decision = await p.request.post(b.base + '/api/work/knowledge/decision', {
      data: { id: task.id, version: task.history_version ?? 0, reason: '검증 사유' },
    });
    assert.ok(decision.ok(), await decision.text());
    const remoteReport = await (
      await p.request.post(b.base + '/api/reports', {
        data: {
          report_date: '2026-01-01',
          body: '팀원 최종 보고서',
          schedule_ids: [1],
          category_ids: [1],
        },
      })
    ).json();
    const original = Buffer.alloc(9 * 1024 * 1024 + 73, 94);
    const upload = await p.request.post(
      b.base + '/api/reports/' + remoteReport.id + '/attachments/upload',
      {
        multipart: {
          file: { name: '기록.bin', mimeType: 'application/octet-stream', buffer: original },
        },
      }
    );
    assert.ok(upload.ok());
    const sprint = await p.request.post(b.base + '/api/sprint-groups', {
      data: {
        name: '검증 회고',
        members: [{ report_id: remoteReport.id, snapshot_body: '이전 내용' }],
      },
    });
    assert.ok(sprint.ok(), await sprint.text());
    const live = await a.p.context().newPage();
    live.setDefaultTimeout(6000);
    live.on('dialog', (d) => d.accept());
    live.on('pageerror', (e) => errors.push(e.message));
    await live.goto(a.base);
    await live.click('#all-view-btn');
    await live.locator('.gantt-bar[data-owner][title*="일정 설명"]').first().click();
    assert.equal(await live.inputValue('#schedule-form [name=description]'), '검증 일정 설명');
    assert.ok(await live.isDisabled('#schedule-form [name=description]'));
    await live.click('#schedule-modal [data-close]');
    await live.click('#all-reports-btn');
    await live.click('#all-reports-date-clear');
    await live.selectOption('#all-reports-owner', { index: 2 });
    assert.doesNotMatch(await live.innerText('#all-reports-content'), /현재 범위/);
    await live
      .locator('#all-reports-content .report-item-body')
      .filter({ hasText: '팀원 최종 보고서' })
      .first()
      .click();
    const file = live.locator('#team-report-viewer-attachments a');
    const link = new URL(await file.getAttribute('href'), a.base).href;
    assert.ok(link.startsWith(a.base + '/api/work/projects/members/1/'));
    const [saved] = await Promise.all([live.waitForEvent('download'), file.click()]);
    assert.deepEqual(fs.readFileSync(await saved.path()), original);
    const addComment = async (text) => {
      await live.fill('#team-comments-input', text);
      await live.click('#team-comments-submit');
      await live.getByText(text, { exact: true }).first().waitFor();
    };
    await addComment('확인 요청');
    await live.click('#team-comments-list [data-action=edit-comment]');
    await live.fill('.team-comment-edit-input', '확인 완료');
    await live.click('#team-comments-list [data-action=save-comment]');
    await live.getByText('확인 완료', { exact: true }).first().waitFor();
    const readRemote = async () =>
      (await (await p.request.get(b.base + '/api/reports/' + remoteReport.id)).json()).comments;
    const [c] = await readRemote();
    assert.equal(c.author, '설계');
    assert.equal(c.body, '확인 완료');
    await live.click('#team-comments-list [data-action=remove-comment]');
    await live.waitForSelector('#team-comments-list .empty');
    assert.deepEqual(await readRemote(), []);
    await live.click('#team-report-viewer-modal [data-close]');
    await live.click('#sprint-review-btn');
    const chip = live.locator('.sprint-group-chip').filter({ hasText: '검증 회고' });
    await chip.click();
    assert.equal(await chip.locator('.delete').count(), 0);
    assert.match(await live.innerText('#all-reports-content'), /팀원 최종 보고서/);
    assert.doesNotMatch(await live.innerText('#all-reports-content'), /이전 내용/);
    const reverse = await p.request.get(b.base + '/api/work/projects/members/1/1');
    assert.ok(reverse.ok(), await reverse.text());
    const contents = await reverse.json();
    assert.equal(contents.reports[0].body, '현재 범위');
    assert.doesNotMatch(JSON.stringify(contents), /다른 범위|혼합 리뷰/);
    assert.match(JSON.stringify(contents), /홈에서 생성/);
    await p.click('[data-collaboration]');
    await p.getByText('리포트 공유 켜기', { exact: true }).waitFor();
    assert.ok(!(await live.request.get(link)).ok());
    await live.reload();
    await live.click('#all-reports-btn');
    await live.click('#all-reports-date-clear');
    await live.waitForSelector('#all-reports-owner-wrap:visible');
    assert.doesNotMatch(await live.innerText('#all-reports-content'), /팀원 최종 보고서/);
    await p.click('[data-collaboration]');
    await p.getByText('일정 요약만 공유', { exact: true }).waitFor();
    await live.close();
    await p.click('[data-company]');
    await p.getByText('보관 승인 취소', { exact: true }).waitFor();
    await home.click('#record-retry');
    await home.waitForSelector('#record-submit:enabled');
    assert.match(await home.innerText('#record-summary'), /1 \/ 1/);
    const [frozenDb] = await Promise.all([
      home.waitForEvent('download'),
      home.click('#record-submit'),
    ]);
    assert.match(frozenDb.suggestedFilename(), /\.db$/);
    const sqlite = new (require('better-sqlite3'))(await frozenDb.path(), { readonly: true });
    assert.equal(sqlite.pragma('integrity_check', { simple: true }), 'ok');
    assert.equal(
      sqlite.prepare('SELECT reason FROM decisions WHERE source_id>0').pluck().get(),
      '검증 사유'
    );
    assert.equal(sqlite.prepare('SELECT count(*) FROM participants').pluck().get(), 2);
    assert.equal(
      sqlite.prepare('SELECT body FROM reports WHERE source_id>0').pluck().get(),
      '팀원 최종 보고서'
    );
    assert.equal(
      sqlite
        .prepare("SELECT count(*) FROM schedules WHERE source_id>0 AND title='개발 중 업무'")
        .pluck()
        .get(),
      1
    );
    assert.deepEqual(
      sqlite.prepare('SELECT content FROM attachments WHERE source_id>0').pluck().get(),
      original
    );
    assert.equal(
      sqlite
        .prepare("SELECT count(*) FROM schedules WHERE title='공유하지 않을 개인 일정'")
        .pluck()
        .get(),
      0
    );
    sqlite.close();
    const viewer = await home.context().newPage();
    viewer.setDefaultTimeout(7500);
    viewer.on('pageerror', (e) => errors.push(e.message));
    await viewer.goto(a.base + '/company.html');
    await viewer.setInputFiles('#company-file', await frozenDb.path());
    const frame = viewer.frameLocator('#reader');
    await frame.getByText('팀원 최종 보고서', { exact: true }).waitFor();
    const [extracted] = await Promise.all([
      viewer.waitForEvent('download'),
      frame.locator('a[data-id]').filter({ hasText: '기록.bin' }).click(),
    ]);
    assert.deepEqual(fs.readFileSync(await extracted.path()), original);
    await viewer.close();
    await home.waitForSelector('#frozen-record');
    await home.frameLocator('#frozen-record').getByText('시제품 시험', { exact: true }).waitFor();
    await home
      .frameLocator('#frozen-record')
      .getByText('팀원 최종 보고서', { exact: true })
      .waitFor();
    assert.equal(await home.inputValue('#home-project'), String(second.id));
    // Refresh the original tab while Home is showing the second, frozen project.
    await a.p.click('#reload');
    await a.p.waitForSelector('[data-stop]');
    assert.equal(await a.p.inputValue('#project-choice'), '1');
    assert.equal(
      await home.evaluate(() => localStorage.getItem('home-project')),
      String(second.id)
    );
    await p.click('[data-company]');
    await p.getByText('회사 보관 승인', { exact: true }).waitFor();
    assert.equal(await home.isVisible('#add-category-btn'), false);
    await home.click('#archive-manage-btn');
    await home.waitForSelector('#record-submit:enabled');
    const [download] = await Promise.all([
      home.waitForEvent('download'),
      home.click('#record-submit'),
    ]);
    assert.match(download.suggestedFilename(), /동결 검증/);
    const offlineDb = new (require('better-sqlite3'))(await download.path(), { readonly: true });
    assert.deepEqual(
      offlineDb.prepare('SELECT content FROM attachments WHERE source_id>0').pluck().get(),
      original
    );
    offlineDb.close();
    await home.selectOption('#home-project', '1');
    await home.waitForSelector('body.project-scope');
    await home.close();
    await p.click('#update-links');
    await p.waitForSelector('#net-people .ok');
    await p.locator('#net-timeline').getByText('홈에서 생성', { exact: true }).waitFor();
    await a.p.click('[data-stop]');
    await a.p.waitForFunction(
      () => document.querySelector('[data-configure]') && !document.querySelector('[data-stop]')
    );
    await p.click('#update-links');
    await p.waitForSelector('#net-people .warn');
    // The two local tasks remain, including the task added for handoff.
    assert.equal(await p.locator('#net-timeline tbody tr').count(), 2);
    assert.match(await p.innerText('#net-timeline'), /개발 중 업무/);
    assert.doesNotMatch(await p.innerText('#net-timeline'), /부품 설계/);
    const blocked = await p.context().newPage();
    blocked.setDefaultTimeout(4500);
    await blocked.goto(b.base);
    await blocked.waitForSelector('#home-project');
    for (const action of ['#archive-manage-btn', '#freeze-btn']) {
      await blocked.click(action);
      await blocked.waitForSelector('#record-people .record-blocked');
      assert.ok(await blocked.isDisabled('#record-submit'));
      await blocked.click('#record-close');
    }
    await blocked.close();
    await p.click('[data-disconnect]');
    await p.waitForFunction(
      () => document.querySelector('#net-people') && !document.querySelector('[data-disconnect]')
    );
    await a.p.click('#update-links');
    await a.p.waitForSelector('#net-people .ok');
    const [stopped] = await inspect(b);
    assert.equal(stopped.roster.length, 1);
    assert.equal(stopped.members.length, 0);
    // Same paired device, independent membership and scope on another project.
    await p.selectOption('#project-choice', '');
    await p.fill('#project-editor [name=title]', '별도 검증');
    await p.fill('#project-editor [name=alias]', '검증');
    await p.click('#project-editor button');
    await p.waitForSelector('#add-member');
    assert.equal(await p.locator('[data-person]').count(), 0);
    await p.click('#add-member');
    await p.selectOption('#member-form [name=device]', { index: 1 });
    await p.selectOption('#member-form [name=scope]', 'summary');
    await p.click('#member-form [type=submit]');
    await p.waitForSelector('[data-stop]');
    const independent = (await inspect(b))[1];
    assert.equal(independent.grants[0].collaboration, 0);
    await p.click('[data-configure]');
    assert.equal(await p.inputValue('#member-form [name=scope]'), 'full');
    assert.equal(await p.inputValue('#member-form [name=source]'), 'team');
    await p.click('#cancel-member');
    assert.deepEqual((await inspect(b))[1], independent);
    await p.selectOption('#project-choice', String(stopped.id));
    await p.click('[data-remove-member]');
    await p.waitForSelector('#add-member:enabled');
    assert.equal((await inspect(b))[0].roster.length, 0);
    assert.equal((await inspect(b))[0].grants.length, 0);
    assert.deepEqual((await inspect(b))[1], independent);
    await p.selectOption('#project-choice', String(independent.id));
    await p.waitForSelector('[data-stop]');
    assert.equal(await p.locator('[data-person]').count(), 1);
    // While a different project is open, a team invitation creates and selects
    // the offered project without publishing any of the recipient's old tasks.
    await a.p.selectOption('#project-choice', '');
    await a.p.fill('#project-editor [name=title]', 'abc');
    await a.p.fill('#project-editor [name=alias]', '설계');
    await a.p.click('#project-editor button');
    await a.p.click('#add-member');
    await a.p.selectOption('#member-form [name=device]', { index: 1 });
    await a.p.click('#member-form [type=submit]');
    await a.p.waitForSelector('[data-cancel-request]');
    await p.click('#update-links');
    const abc = p.locator('.member-invite').filter({ hasText: 'abc' });
    await abc.waitFor();
    assert.deepEqual(await abc.locator('button').allTextContents(), ['수락', '거절']);
    await abc.locator('input').fill('');
    await abc.getByRole('button', { name: '거절' }).click();
    await abc.waitFor({ state: 'detached' });
    assert.equal((await inspect(b)).length, 2);
    await a.p.click('#update-links');
    await a.p.locator('#net-people').getByText('상대가 거절함').waitFor();
    await p.click('#update-links');
    await p.waitForSelector('#update-links:enabled');
    assert.equal(await abc.count(), 0);
    // A fresh invitation for the same project can be accepted normally.
    await a.p.click('[data-configure]');
    await a.p.click('#member-form [type=submit]');
    await a.p.waitForSelector('[data-cancel-request]');
    await p.click('#update-links');
    await abc.getByRole('button', { name: '수락' }).click();
    await p.waitForFunction(
      () => document.querySelector('#project-choice option:checked')?.textContent === 'abc'
    );
    const joined = await inspect(b);
    assert.deepEqual(joined[1], independent);
    assert.equal(joined[2].rows.length, 0);
    assert.equal(joined[2].members.length, 1);
    assert.equal(joined[2].team, 'member');
    assert.equal(
      await p.evaluate(() => localStorage.getItem('home-project')),
      String(joined[2].id)
    );
    // A mutual invitation also notifies the recipient, even in another project.
    await a.p.selectOption('#project-choice', '');
    await a.p.fill('#project-editor [name=title]', '상호 검증');
    await a.p.fill('#project-editor [name=alias]', '설계');
    await a.p.click('#project-editor button');
    await a.p.click('#add-member');
    await a.p.selectOption('#member-form [name=device]', { index: 1 });
    await a.p.selectOption('#member-form [name=source]', 'invite');
    await a.p.click('#member-form [type=submit]');
    await a.p.waitForSelector('[data-cancel-request]');
    const invitePage = await p.context().newPage();
    invitePage.setDefaultTimeout(6000);
    await invitePage.goto(b.base);
    await openHomeTools(invitePage);
    await invitePage.click('#home-sync');
    await invitePage.waitForSelector('#project-request-open');
    assert.match(await invitePage.innerText('#project-request-text'), /상호 검증 · 서로 공유 요청/);
    await invitePage.click('#project-request-close');
    await openHomeTools(invitePage);
    await invitePage.click('#home-sync');
    await invitePage.waitForSelector('#home-sync:enabled');
    assert.equal(await invitePage.isVisible('#project-request'), false);
    const mutual = invitePage.getByRole('group', { name: /상호 검증/ });
    const reject = mutual.getByRole('button', { name: '거절' });
    invitePage.once('dialog', (d) => d.dismiss());
    await reject.click();
    assert.ok(await mutual.isVisible());
    invitePage.once('dialog', (d) => d.accept());
    await reject.click();
    await mutual.waitFor({ state: 'detached' });
    await a.p.click('#update-links');
    await a.p.locator('#net-people').getByText('상대가 거절함').waitFor();
    await invitePage.reload();
    await openHomeTools(invitePage);
    await invitePage.click('#home-sync');
    await invitePage.waitForSelector('#home-sync:enabled');
    assert.doesNotMatch(await invitePage.innerText('#home-offers'), /상호 검증/);
    assert.equal(await invitePage.isVisible('#project-request'), false);
    assert.equal((await inspect(b)).length, joined.length);
    await invitePage.close();
    assert.equal(await p.innerText('#add-member'), '구성원 추가');
    await p.click('#leave-team');
    await p.waitForSelector('#leave-team', { state: 'detached' });
    const afterLeave = await inspect(b);
    assert.equal(afterLeave[2].team, '');
    assert.equal(afterLeave[2].grants.length + afterLeave[2].members.length, 0);
    assert.deepEqual(afterLeave[1], independent);
    assert.equal((await inspect(a)).find((item) => item.name === 'abc').grants.length, 0);
    await a.p.click('[data-key=devices]');
    await a.p.click('[data-forget]');
    await a.p.waitForFunction(() =>
      document.querySelector('#device-list')?.innerText.includes('연결된 기기 · 0')
    );
    await p.click('[data-key=devices]');
    await p.waitForFunction(() =>
      document.querySelector('#device-list')?.innerText.includes('연결된 기기 · 0')
    );
    assert.ok(!(await a.p.request.get(link)).ok());
    assert.deepEqual(errors, []);
    console.log(
      'Two desktops passed: one approval, bidirectional sharing, home scope, separate projects, reports, sprint, collaboration, timeline, consent, mobile, revocation and disconnect'
    );
  })()
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(async () => {
      await browser?.close();
      for (const child of children) child.kill();
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
    });
}
