'use strict';
const $ = (s) => document.querySelector(s);
const projects = $('#projects'),
  content = $('#content');
let account,
  sequence = 0;
function element(parent, tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  parent.append(e);
  return e;
}
async function request(url, data) {
  const res = await fetch(
    url,
    data
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
      : {}
  );
  if (res.status === 401) location.replace('/login.html');
  if (!res.ok) throw Error('접근 권한 또는 연결 상태를 확인하세요.');
  if (!data) return res.json();
}
function notice(e) {
  $('#notice').textContent = e.message;
}
function commentForm(article, base) {
  const form = element(article, 'form', null, 'tools');
  const input = element(form, 'textarea');
  input.required = true;
  input.maxLength = 4000;
  input.placeholder = '리포트에 댓글 남기기';
  input.setAttribute('aria-label', input.placeholder);
  const send = element(form, 'button', '댓글 작성', 'main');
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!input.value.trim()) return;
    send.disabled = true;
    try {
      await request(base + '/comments', { text: input.value });
      await load();
    } catch (err) {
      notice(err);
    } finally {
      send.disabled = false;
    }
  };
}
function show(view, url) {
  const rows = new Map(view.rows.map((s) => [s.id, s]));
  const categories = new Map(view.categories.map((c) => [c.id, c.name]));
  const mode = $('#filter').value;
  const states = {
    not_started: '시작 전',
    pending: '대기',
    in_progress: '진행 중',
    done: '완료',
    blocked: '차단',
  };
  if (mode !== 'report') {
    const section = element(content, 'section', null, 'box');
    element(section, 'h2', view.alias + ' · 일정 ' + rows.size + '건');
    for (const s of view.rows) {
      const line = element(section, 'details', null, 'net-edge');
      element(
        line,
        'summary',
        [
          categories.get(s.category_id),
          s.title,
          states[s.status],
          s.planned_start + ' ~ ' + s.planned_end,
        ]
          .filter(Boolean)
          .join(' · ')
      );
      element(
        line,
        'p',
        '예상 ' +
          s.actual_start +
          ' ~ ' +
          s.actual_end +
          (s.performed_start
            ? ' · 실제 ' + s.performed_start + ' ~ ' + (s.performed_end || '진행 중')
            : '')
      );
      if (s.description) element(line, 'p', s.description);
    }
    if (view.dependencies.length) {
      const label = (type, id) => (type === 'schedule' ? rows.get(id).title : categories.get(id));
      const edges = element(section, 'details');
      element(edges, 'summary', '선후행 관계 ' + view.dependencies.length + '건');
      for (const d of view.dependencies)
        element(
          edges,
          'p',
          label(d.pred_type, d.pred_id) +
            ' → ' +
            label(d.succ_type, d.succ_id) +
            ' · ' +
            d.relation +
            ' · ' +
            d.lag_days +
            '일'
        );
    }
  }
  if (mode === 'schedule') return;
  element(content, 'h2', '리포트 ' + view.reports.length + '건');
  for (const r of view.reports.sort((a, b) => b.report_date.localeCompare(a.report_date))) {
    const article = element(content, 'article', null, 'box');
    const base = url + '/' + r.id;
    element(
      article,
      'h3',
      [r.report_date, ...r.schedule_ids.map((id) => rows.get(id)?.title)].join(' · ')
    );
    const groups = view.groups.filter((g) => g.ids.includes(r.id));
    if (groups.length) element(article, 'small', groups.map((g) => g.name).join(' · '));
    for (const line of r.body.split('\n')) element(article, 'div', line || ' ');
    for (const a of r.attachments) {
      const link = element(element(article, 'p'), 'a', '다운로드 · ' + a.display_name);
      link.href = base + '/files/' + a.id;
      link.download = a.display_name;
    }
    for (const c of r.comments) element(article, 'p', c.author + ' · ' + c.body, 'net-edge');
    if (account.comment) commentForm(article, base);
  }
}
async function load() {
  const run = ++sequence;
  content.replaceChildren();
  $('#ep').hidden = !projects.value;
  $('#ep').href = '/ep.html?project=' + encodeURIComponent(projects.value);
  if (!projects.value) return;
  const url = '/view/' + projects.value;
  try {
    const view = await request(url);
    if (run !== sequence) return;
    $('#notice').textContent = account.comment
      ? '공유된 자료를 읽고 다운로드하거나 댓글을 남길 수 있습니다.'
      : '공유된 자료를 읽고 다운로드할 수 있습니다.';
    show(view, url);
  } catch (e) {
    if (run === sequence) notice(e);
  }
}
$('#logout').onclick = async () => {
  await request('/session/logout', {});
  location.replace('/login.html');
};
$('#reload').onclick = projects.onchange = $('#filter').onchange = load;
request('/view')
  .then((info) => {
    account = info;
    $('#account').textContent = info.name;
    for (const p of info.projects) projects.add(new Option(p.name, p.id));
    if (!info.projects.length)
      $('#notice').textContent = '이 계정에 허용된 프로젝트가 없습니다. 프로젝트 담당자에게 확인하세요.';
    return load();
  })
  .catch(notice);
