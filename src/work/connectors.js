const { randomUUID, createHash } = require('node:crypto');
const db = require('../db');
const date = require('../isoDate');
const { add } = require('./calendar');
const scheduler = require('../engine/scheduler');
const { computeVersion } = require('../team/exporter');
const router = require('express').Router();
const env = process.env;
const graph = 'https://graph.microsoft.com/v1.0';
const tz = 'Korea Standard Time';
const keyPattern = /^\[([A-Z][A-Z0-9_]*-\d+)\]\s*/;
const enc = encodeURIComponent;
const lookup = db.prepare('SELECT * FROM work_links WHERE source=? AND external=?');
const reverse = db.prepare('SELECT * FROM work_links WHERE source=? AND schedule_id=?');
const bind = db.prepare('INSERT OR IGNORE INTO work_links VALUES(?,?,?)');
const row = db.prepare('SELECT * FROM schedules WHERE id=?');
function config() {
  const ms = !!env.ALETHEIA_GRAPH_TOKEN;
  return {
    ics: !!(env.ICS_BASE_URL && env.ALETHEIA_ICS_TOKEN && /^\d+$/.test(env.ALETHEIA_ICS_BOARD)),
    outlook: ms,
    teams: ms && !!env.ALETHEIA_TEAMS_CHAT_ID,
    sharepoint: ms && !!env.ALETHEIA_SITE_ID,
  };
}
function base() {
  const url = new URL(env.ICS_BASE_URL);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw Error('ICS HTTPS 주소를 확인하세요.');
  return url.href.replace(/\/+$/, '');
}
const source = (k) =>
  k === 'ics' ? base() : graph + '/me/' + (env.ALETHEIA_GRAPH_PROFILE || 'default');
async function request(kind, path, method = 'GET', payload, extra = {}) {
  const jira = kind === 'ics',
    url = (jira ? base() : graph) + path;
  const token = jira ? env.ALETHEIA_ICS_TOKEN : env.ALETHEIA_GRAPH_TOKEN;
  if (!token) throw Error('연동 설정이 없습니다.');
  const response = await fetch(url, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(!jira ? { Prefer: 'outlook.timezone="' + tz + '"' } : {}),
      ...extra,
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  if (!response.ok)
    throw Error(kind + ' HTTP ' + response.status + ' · 권한, 토큰 만료 또는 원본 변경을 확인하세요.');
  return response.status === 204 ? {} : response.json();
}
function issue(item, sprint, now) {
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(item.key)) throw Error('ICS 이슈 키 오류');
  const f = item.fields,
    start = sprint.startDate?.slice(0, 10) || now,
    end = f.duedate || sprint.endDate?.slice(0, 10) || start;
  const status =
    { done: 'done', indeterminate: 'in_progress', new: 'not_started' }[f.status?.statusCategory?.key] ||
    'pending';
  return {
    key: item.key,
    title: '[' + item.key + '] ' + f.summary,
    start: start > end ? end : start,
    end,
    status,
  };
}
function event(item) {
  const start = item.start.dateTime.slice(0, 10),
    last = item.end.dateTime.slice(0, 10);
  const end =
    last > start && /^00:00:00(?:\.0+)?$/.test(item.end.dateTime.slice(11)) ? add(last, -1) : last;
  return { key: item.id, title: item.subject || 'Outlook 일정', start, end };
}
async function incoming(kind, now) {
  if (kind === 'ics') {
    const board = env.ALETHEIA_ICS_BOARD;
    const active = await request(kind, '/rest/agile/1.0/board/' + board + '/sprint?state=active');
    const items = [];
    for (const sprint of active.values) {
      let start = 0;
      do {
        const page = await request(
          kind,
          '/rest/agile/1.0/sprint/' +
            enc(sprint.id) +
            '/issue?fields=summary,status,duedate&maxResults=100&startAt=' +
            start
        );
        items.push(...page.issues.map((i) => issue(i, sprint, now)));
        start += page.issues.length;
        if (!page.issues.length || start >= page.total || page.isLast || !page.total) break;
      } while (start < 2000);
    }
    return items;
  }
  const q = new URLSearchParams({
    startDateTime: now + 'T00:00:00+09:00',
    endDateTime: add(now, 31) + 'T00:00:00+09:00',
    $top: '200',
  });
  const calendar = await request(kind, '/me/calendarView?' + q);
  return calendar.value.filter((r) => !r.isCancelled && r.sensitivity !== 'private').map(event);
}
function localMatch(kind, key) {
  const mapping = lookup.get(source(kind), key);
  if (mapping) return row.get(mapping.schedule_id);
  if (kind === 'ics') {
    const matches = db.prepare('SELECT * FROM schedules WHERE instr(title,?)=1').all('[' + key + ']');
    if (matches.length > 1) throw Error('동일한 이슈 키의 일정이 여러 개입니다.');
    return matches[0];
  }
}
function importItem(kind, item, category, old) {
  return db.scheduleTransaction('integration', () => {
    if (!date(item.start) || !date(item.end) || item.start > item.end || !item.title?.trim())
      throw Error('가져올 일정의 날짜나 제목을 확인하세요.');
    const home = require('../projects/home');
    if (!home.writable({},'category',category) || (old && home.projectOf('category',old.category_id)!==home.projectOf('category',category)))
      throw Error('선택한 프로젝트에 가져올 수 없습니다.');
    const status = item.status || old?.status || 'pending';
    let id = old?.id;
    if (id) {
      db.prepare(
        `UPDATE schedules SET title=?,planned_start=?,planned_end=?,status=?,
      priority=CASE WHEN ?='done' THEN NULL ELSE priority END,updated_at=datetime('now') WHERE id=?`
      ).run(item.title, item.start, item.end, status, status, id);
    } else {
      id = db
        .prepare(
          `INSERT INTO schedules(category_id,title,planned_start,planned_end,actual_start,actual_end,status)
       VALUES(?,?,?,?,?,?,?)`
        )
        .run(category, item.title, item.start, item.end, item.start, item.end, status).lastInsertRowid;
    }
    if (!old) home.categoryScope(category)?.addSchedule(id);
    bind.run(source(kind), item.key, id);
    if (lookup.get(source(kind), item.key)?.schedule_id !== id)
      throw Error('이미 다른 원본에 연결된 일정입니다.');
    const cascade = scheduler.recomputeFromScheduleChanges([id], { forwardOnly: true });
    return { id, conflicts: cascade.conflicts.length };
  })();
}
const pending = new Map(),
  busy = new Set();
function preview(label, details, run) {
  const ticket = randomUUID();
  while (pending.size >= 500) pending.delete(pending.keys().next().value);
  pending.set(ticket, { run, version: computeVersion(), until: Date.now() + 300000 });
  return { ticket, label, details };
}
async function commit(ticket) {
  const plan = pending.get(ticket);
  pending.delete(ticket);
  if (!plan || Date.now() > plan.until || plan.version !== computeVersion())
    throw Error('미리보기가 만료되었거나 일정이 바뀌었습니다. 다시 조회하세요.');
  return (await plan.run()) || { ok: true };
}
const outbound = db.prepare(
  "SELECT id,recipient,body,deadline FROM task_requests WHERE direction='outbound' ORDER BY id DESC"
);
async function prepare({ kind, action, id, category }) {
  if (!Object.hasOwn(config(), kind) || !config()[kind]) throw Error('연동 설정을 확인하세요.');
  if (action === 'pull' && ['ics', 'outlook'].includes(kind)) {
    if (!Number.isInteger(category) || !db.prepare('SELECT 1 FROM categories WHERE id=?').get(category))
      throw Error('카테고리를 선택하세요.');
    const now = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
    const version = computeVersion(),
      items = await incoming(kind, now);
    if (version !== computeVersion()) throw Error('일정이 바뀌었습니다. 다시 조회하세요.');
    return items.map((item) => {
      const old = localMatch(kind, item.key);
      return preview(
        old ? '로컬 수정' : '로컬 추가',
        `${old ? old.title + ' · ' + old.planned_start + ' ~ ' + old.planned_end + ' · ' + old.status + ' → ' : ''}${item.title} · ${item.start} ~ ${item.end} ${item.status || ''}`,
        () => importItem(kind, item, category, old)
      );
    });
  }
  if (!Number.isInteger(id)) throw Error('항목을 선택하세요.');
  if (kind === 'teams') {
    const task = outbound.all().find((t) => t.id === id);
    if (!task) throw Error('발신 업무 요청이 없습니다.');
    const chat = env.ALETHEIA_TEAMS_CHAT_ID;
    const content = `[업무 요청] ${task.recipient} · 기한 ${task.deadline || '미정'}\n${task.body}`;
    return [
      preview('Teams 전송 · ' + chat, content, async () => {
        await request(kind, '/chats/' + enc(chat) + '/messages', 'POST', {
          body: { contentType: 'text', content },
        });
      }),
    ];
  }
  const s = row.get(id);
  if (!s) throw Error('일정을 선택하세요.');
  const issueKey = s.title.match(keyPattern)?.[1];
  if (kind === 'sharepoint') {
    const query = (issueKey || s.title).slice(0, 120).replace(/'/g, "''");
    const files = await request(
      kind,
      `/sites/${enc(env.ALETHEIA_SITE_ID)}/drive/root/search(q='${enc(query)}')`
    );
    const links = files.value
      .filter((f) => f.file && /^https:\/\//i.test(f.webUrl) && f.webUrl.length <= 4096)
      .slice(0, 30);
    if (!links.length) return [];
    return [
      preview(
        '공동작업 링크 추가 · ' + s.title,
        links.map((f) => f.name + ' · ' + f.webUrl).join('\n'),
        db.transaction(() => {
          const insert =
            db.prepare(`INSERT INTO collab_links(title,url,description,category_id,tag) SELECT ?,?,?,?,?
       WHERE NOT EXISTS(SELECT 1 FROM collab_links WHERE url=? AND category_id=?)`);
          for (const f of links)
            insert.run(
              f.name.slice(0, 200),
              f.webUrl,
              s.title,
              s.category_id,
              '일정 #' + s.id,
              f.webUrl,
              s.category_id
            );
        })
      ),
    ];
  }
  const link = reverse.get(source(kind), id);
  if (kind === 'ics') {
    const key = link?.external || issueKey;
    if (!key || localMatch(kind, key)?.id !== id)
      throw Error('제목 앞에 고유한 [프로젝트-번호]가 필요합니다.');
    const fields = { summary: s.title.replace(keyPattern, ''), duedate: s.planned_end };
    const path = '/rest/api/2/issue/' + enc(key);
    const remote = await request(kind, path + '?fields=summary,duedate,updated');
    if (JSON.stringify(row.get(id)) !== JSON.stringify(s)) throw Error('일정이 변경되었습니다.');
    return [
      preview(
        'ICS 수정 · ' + key,
        `${remote.fields.summary} · ${remote.fields.duedate || '미정'} → ${fields.summary} · ${fields.duedate}`,
        async () => {
          const current = await request(kind, path + '?fields=updated');
          if (current.fields.updated !== remote.fields.updated)
            throw Error('ICS 원본이 변경되었습니다.');
          await request(kind, path, 'PUT', { fields });
          if (row.get(id)) bind.run(source(kind), key, id);
        }
      ),
    ];
  }
  const midnight = (d) => ({ dateTime: d + 'T00:00:00', timeZone: tz });
  const payload = {
    subject: s.title,
    isAllDay: true,
    start: midnight(s.planned_start),
    end: midnight(add(s.planned_end, 1)),
  };
  const path = '/me/events' + (link ? '/' + enc(link.external) : '');
  let headers = {};
  if (link) {
    const old = await request(
      kind,
      path + '?$select=id,attendees,isAllDay,isOrganizer,type,subject,start,end'
    );
    if (old.attendees?.length || !old.isOrganizer || !old.isAllDay || old.type !== 'singleInstance')
      throw Error('참석자가 없는 본인의 단일 종일 일정만 수정할 수 있습니다.');
    if (!old['@odata.etag']) throw Error('Outlook 버전을 확인할 수 없습니다.');
    headers = { 'If-Match': old['@odata.etag'] };
    if (JSON.stringify(row.get(id)) !== JSON.stringify(s)) throw Error('일정이 바뀌었습니다.');
  } else
    payload.transactionId = createHash('sha256')
      .update(source(kind) + ':' + id + ':' + s.created_at)
      .digest('hex');
  return [
    preview(
      link ? 'Outlook 수정' : 'Outlook 추가',
      s.title + ' · 종일 ' + s.planned_start + ' ~ ' + s.planned_end,
      async () => {
        if (busy.has(id) || reverse.get(source(kind), id)?.external !== link?.external)
          throw Error('이미 처리 중이거나 연결이 변경되었습니다.');
        busy.add(id);
        try {
          const result = await request(kind, path, link ? 'PATCH' : 'POST', payload, headers);
          if (!link && row.get(id)) bind.run(source(kind), result.id, id);
        } finally {
          busy.delete(id);
        }
      }
    ),
  ];
}
router.get('/', (req, res) => res.json({ enabled: config(), tasks: outbound.all() }));
for (const [path, fn] of [
  ['/preview', prepare],
  ['/apply', (b) => commit(b.ticket)],
]) {
  router.post(path, async (req, res) => {
    try {
      res.json(await fn(req.body || {}));
    } catch (e) {
      res
        .status(400)
        .json({ error: e instanceof TypeError ? '연동 주소 또는 응답을 확인하세요.' : e.message });
    }
  });
}
module.exports = { router, prepare, commit, event, issue };
