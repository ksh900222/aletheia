const test = require('node:test');
const assert = require('node:assert/strict');
Object.assign(process.env, {
  ALETHEIA_TEST_MEMORY: '1',
  ICS_BASE_URL: 'https://jira.example.test',
  ALETHEIA_ICS_TOKEN: 'sample',
  ALETHEIA_ICS_BOARD: '42',
  ALETHEIA_GRAPH_TOKEN: 'sample',
  ALETHEIA_TEAMS_CHAT_ID: 'chat123',
  ALETHEIA_SITE_ID: 'site123',
});
const db = require('../src/db');
const { prepare, commit, event } = require('../src/work/connectors');
assert.ok(db.memory);
db.exec(`INSERT INTO categories(name) VALUES('work');
 INSERT INTO schedules(category_id,title,planned_start,planned_end) VALUES(1,'예제','2026-02-01','2026-02-03');
 INSERT INTO task_requests(direction,sender,recipient,body) VALUES('outbound','me','you','확인 부탁드립니다');`);
test('ICS pull is reviewed, mapped and idempotent, push checks remote revision', async (t) => {
  let writes = 0,
    updated = 'v1';
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(new URL(url).host, 'jira.example.test');
    if (options.method === 'PUT') {
      writes++;
      assert.deepEqual(JSON.parse(options.body).fields, { summary: '검증', duedate: '2026-03-05' });
      return new Response(null, { status: 204 });
    }
    if (url.includes('/board/')) return Response.json({ values: [{ id: 3, startDate: '2026-03-01' }] });
    const fields = { summary: '검증', duedate: '2026-03-05', updated };
    if (url.includes('/sprint/')) return Response.json({ issues: [{ key: 'EX-123', fields }] });
    return Response.json({ fields });
  });
  const pull = async () => (await prepare({ kind: 'ics', action: 'pull', category: 1 }))[0];
  const first = await pull();
  assert.equal(db.prepare('SELECT count(*) AS n FROM work_links').get().n, 0);
  const { id } = await commit(first.ticket);
  await assert.rejects(commit(first.ticket));
  assert.equal((await commit((await pull()).ticket)).id, id);
  const push = async () => (await prepare({ kind: 'ics', action: 'push', id }))[0];
  const old = await push();
  updated = 'v2';
  await assert.rejects(commit(old.ticket), /원본/);
  assert.equal(writes, 0);
  await commit((await push()).ticket);
  assert.equal(writes, 1);
});
test('Outlook uses exclusive midnight end, no duplicate POST; private entries excluded', async (t) => {
  const item = {
    id: 'evt',
    isAllDay: true,
    isOrganizer: true,
    type: 'singleInstance',
    subject: '검토',
    start: { dateTime: '2026-02-01T00:00:00' },
    end: { dateTime: '2026-02-04T00:00:00' },
    '@odata.etag': 'v1',
  };
  assert.equal(event(item).end, '2026-02-03');
  const writes = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.includes('/calendarView'))
      return Response.json({ value: [item, { ...item, sensitivity: 'private' }] });
    if (options.method !== 'GET') {
      writes.push(options.method);
      assert.equal(JSON.parse(options.body).end.dateTime, item.end.dateTime);
    }
    return Response.json(item);
  });
  const push = async () => (await prepare({ kind: 'outlook', action: 'push', id: 1 }))[0];
  const a = await push(),
    b = await push();
  await commit(a.ticket);
  await assert.rejects(commit(b.ticket));
  await commit((await push()).ticket);
  assert.deepEqual(writes, ['POST', 'PATCH']);
  const items = await prepare({ kind: 'outlook', action: 'pull', category: 1 });
  assert.equal(items.length, 1);
  assert.match(items[0].label, /수정/);
});
test('Teams requires a fresh single-use ticket, SharePoint deduplicates approved links', async (t) => {
  let posts = 0;
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(new URL(url).host, 'graph.microsoft.com');
    if (options.method === 'POST') {
      posts++;
      assert.match(JSON.parse(options.body).body.content, /확인 부탁드립니다/);
      return Response.json({ id: 1 });
    }
    return Response.json({
      value: [{ name: 'manual', webUrl: 'https://example.test/manual', file: {} }],
    });
  });
  const send = async () => (await prepare({ kind: 'teams', action: 'send', id: 1 }))[0];
  const old = await send();
  db.exec("UPDATE schedules SET title='설계' WHERE id=1");
  await assert.rejects(commit(old.ticket));
  assert.equal(posts, 0);
  const item = await send();
  await commit(item.ticket);
  await assert.rejects(commit(item.ticket));
  assert.equal(posts, 1);
  for (let i = 0; i < 2; i++)
    await commit((await prepare({ kind: 'sharepoint', action: 'match', id: 1 }))[0].ticket);
  assert.equal(db.prepare('SELECT count(*) AS n FROM collab_links').get().n, 1);
});
