'use strict';
const $ = (id) => document.getElementById(id);
const project = new URLSearchParams(location.search).get('project');
const viewer = project !== null;
if (!viewer) import('/ep-reminders.js');
const pad = (n) => String(n).padStart(2, '0');
const today = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
function duration(s, brief = false) {
  if (s == null) return '미확정';
  const hours = Math.floor(s / 3600),
    minutes = Math.floor((s % 3600) / 60),
    seconds = s % 60;
  return [
    hours || !brief ? hours + '시간' : '',
    minutes || !brief || !s ? minutes + '분' : '',
    seconds ? seconds + '초' : '',
  ]
    .filter(Boolean)
    .join(' ');
}
const elapsed = (s) => duration(s, true);
const compact = (s) => Math.floor(s / 3600) + ':' + pad(Math.floor((s % 3600) / 60));
let currentDay = today(),
  selected = currentDay,
  month = selected.slice(0, 7),
  data,
  version = 0;
$('month').value = month;
function add(parent, tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  parent.append(node);
  return node;
}
async function request(url, body) {
  const res = await fetch(
    url,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : { cache: 'no-store' }
  );
  if (res.status === 401) location.replace('/login.html');
  if (res.status === 204) return;
  const result = await res.json().catch(() => null);
  if (!res.ok || !result) throw Error(result?.error || '접근 권한과 연결을 확인하세요.');
  return result;
}
function showSettings(open) {
  $('config').hidden = !open;
  $('settings').setAttribute('aria-expanded', String(open));
}
$('settings').onclick = () => showSettings($('config').hidden);
async function setup(preferLocal = false) {
  if (viewer) return;
  const { local, computers, team } = await request('/api/ep');
  const select = $('source');
  const last = select.value;
  select.replaceChildren(new Option('이 PC', 'local'));
  for (const group of [computers, team])
    for (const item of group) select.add(new Option(item.label, item.key));
  select.hidden = select.length === 1;
  if (!preferLocal && last && [...select.options].some((o) => o.value === last))
    select.value = last;
  else if (!local.connected && !preferLocal && computers.length) select.value = computers[0].key;
  $('settings').hidden = false;
  $('path').textContent = [local.file || local.candidate, local.error].filter(Boolean).join(' · ');
  $('manual').textContent =
    '다른 경로는 파일을 선택하거나 ' +
    local.manual +
    ' 파일에 DB 절대 경로를 한 줄로 저장한 뒤 자동 연결하세요.';
  $('connect').hidden = local.connected && !local.error;
  $('disconnect').hidden = !local.connected;
  if (!local.connected && select.value === 'local') showSettings(true);
}
async function change(action) {
  const feedback = $('feedback');
  if (action === 'disconnect' && !confirm('이 PC의 EP 연결과 근무표 공유를 중단할까요?')) return;
  for (const btn of $('config').querySelectorAll('button')) btn.disabled = true;
  feedback.textContent = action === 'choose' ? '이 PC의 파일 선택 창을 확인하세요.' : '저장 중…';
  try {
    await request('/api/ep', { action });
    window.dispatchEvent(new Event('ep-source-changed'));
    await setup(true);
    feedback.textContent =
      action === 'disconnect' ? '연결을 해제했습니다.' : '읽기 전용으로 연결했습니다.';
    await openToday();
  } catch (e) {
    feedback.textContent = e.message;
  } finally {
    for (const btn of $('config').querySelectorAll('button')) btn.disabled = false;
  }
}
for (const action of ['connect', 'disconnect', 'choose']) $(action).onclick = () => change(action);

const shortTime = (time) => time.slice(0, 5);
function seconds(time) {
  const [h, m, s = 0] = time.split(':').map(Number);
  return h * 3600 + m * 60 + s;
}
function showSeconds(target, label) {
  target.dataset.exact = label;
  target.tabIndex = 0;
}
function workTrack(card, taps) {
  const track = add(card, 'div', null, 'work-track');
  track.setAttribute('role', 'group');
  track.setAttribute('aria-label', '근무 및 외출 구간');
  for (let i = 1; i < taps.length; i++) {
    const start = taps[i - 1],
      end = taps[i],
      away = i % 2 === 0;
    const bar = add(track, 'span', null, away ? 'away' : 'inside');
    bar.style.flexGrow = seconds(end) - seconds(start);
    const label = (away ? '외출 ' : '근무 ') + start + ' – ' + end;
    showSeconds(bar, label);
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', label);
  }
}
// A continuous EP interval includes its breaks. Split shifts omit the gaps.
function stayTarget(d) {
  if (!Array.isArray(d.taps) || d.lastKnown || !d.work.length) return null;
  if (!Number.isFinite(d.minutes) || d.minutes <= 0) return null;
  const block = 4 * 60, pause = 30;
  const [start] = d.work[0].split(/\s*[~–-]\s*/);
  const [, end] = d.work.at(-1).split(/\s*[~–-]\s*/);
  const continuous = start && end && seconds(end) - seconds(start) === d.minutes * 60;
  // In a continuous span, the first break starts after 4h, the next after 8h30, etc.
  const rest = continuous
    ? Math.floor((d.minutes + pause) / (block + pause)) * pause
    : Math.floor(d.minutes / block) * pause;
  const work = continuous ? d.minutes - rest : d.minutes;
  return { work: work * 60, rest: rest * 60, required: (work + rest) * 60 };
}
// Both live and offline personal views carry span in seconds. It includes all outings.
function stayComparison(d, target = stayTarget(d)) {
  if (!target || !d.taps.length || !Number.isFinite(d.span)) return null;
  const difference = d.span - target.required;
  const direction = difference < 0 ? '부족' : '초과';
  return {
    required: target.required,
    warning: difference < 0 || difference >= 10 * 60,
    direction,
    label: difference === 0 ? '일치' : elapsed(Math.abs(difference)) + ' ' + direction,
  };
}
function workSummary(panel, d) {
  const card = add(panel, 'div', null, 'day-work');
  const caption = add(card, 'div', null, 'detail-line');
  const hours = d.work.map((range) => range.replace('~', ' – '));
  const registered = d.minutes == null ? '' : elapsed(d.minutes * 60);
  if (d.taps?.length) {
    const confirmed = d.span !== null;
    add(caption, 'span', '사내 체류 · 외출 포함');
    add(
      caption,
      'b',
      confirmed ? elapsed(d.span) : '최종 퇴장 미확인',
      confirmed ? '' : 'unconfirmed'
    );
    const range = add(
      card,
      'strong',
      shortTime(d.taps[0]) + ' – ' + (confirmed ? shortTime(d.taps.at(-1)) : '--:--')
    );
    showSeconds(range, d.taps[0] + (confirmed ? ' – ' + d.taps.at(-1) : ' · 퇴장 미확인'));
    if (confirmed) workTrack(card, d.taps);
    const summary = add(card, 'div', null, 'detail-line work-summary');
    add(summary, 'span', '외출 ' + d.outings.length + '회 · ' + elapsed(d.away));
    if (confirmed) add(summary, 'b', '외출 제외 ' + elapsed(d.net));
    if (hours.length) add(panel, 'p', 'EP 등록  ' + hours.join(', '), 'plan');
  } else {
    add(caption, 'span', d.lastKnown ? 'EP 등록 근무시간 · 이전 기록' : 'EP 등록 근무시간');
    if (hours.length) {
      add(caption, 'b', registered);
      for (const range of hours) add(card, 'strong', range);
    } else add(card, 'strong', '등록 시간 없음', 'no-hours');
    if (d.taps) add(card, 'p', '출입 기록 없음', 'unconfirmed');
  }
  if (d.lastKnown) add(panel, 'p', '이전 기록은 월 합계에서 제외됩니다.', 'plan');
  const target = stayTarget(d);
  if (target) {
    const box = add(panel, 'div', null, 'stay-target');
    const row = add(box, 'div', null, 'detail-line');
    add(row, 'span', '필요 체류시간 ' + elapsed(target.required));
    const comparison = stayComparison(d, target);
    if (comparison) {
      box.classList.add('stay-comparison');
      add(row, 'b', comparison.label);
      if (comparison.warning) box.classList.add('stay-warning');
    }
    add(box, 'small', '순근무 ' + elapsed(target.work) + ' + 휴게 ' + elapsed(target.rest));
  }
}
function timelineOrder(a, b) {
  const start = (item) => (item.start ? seconds(item.start) : -1);
  // At a shared boundary, close the old shift and open the next before showing events.
  const rank = (item) => (item.boundary === 'end' ? 0 : item.boundary === 'start' ? 1 : 2);
  return start(a) - start(b) || rank(a) - rank(b);
}
function timeline(panel, d) {
  const head = add(panel, 'div', null, 'detail-line timeline-heading');
  add(head, 'h3', '하루 일정');
  const counts = [];
  if (d.work.length && !d.lastKnown) counts.push('근무 ' + d.work.length + '구간');
  if (d.outings?.length) counts.push('외출 ' + d.outings.length + '회');
  if (d.events.length) counts.push('일정 ' + d.events.length + '건');
  if (counts.length) add(head, 'small', counts.join(' · '));
  const items = d.events.map((e) => ({
    start: e.start,
    end: e.end,
    title: e.title || '제목 없음',
    place: e.place,
    kind: 'event',
  }));
  for (const range of d.work) {
    const [start, end] = range.split(/\s*[~–-]\s*/);
    if (!start || !end || !(seconds(end) > seconds(start))) continue;
    const suffix = d.lastKnown ? ' · 이전 기록' : '';
    items.push(
      { start, title: 'EP 근무 시작' + suffix, kind: 'shift', boundary: 'start' },
      { start: end, title: 'EP 근무 종료' + suffix, kind: 'shift', boundary: 'end' }
    );
  }
  if (d.taps?.length) {
    items.push({ start: d.taps[0], title: '최초 입장', kind: 'gate' });
    for (const o of d.outings)
      items.push({
        start: o.start,
        end: o.end,
        title: '외출 · ' + elapsed(o.duration),
        kind: 'away',
      });
    if (d.span !== null) items.push({ start: d.taps.at(-1), title: '최종 퇴장', kind: 'gate' });
  }
  if (!items.length) return add(panel, 'p', '표시할 기록이 없습니다.', 'note');
  const list = add(panel, 'ol', null, 'day-timeline');
  let activeShifts = 0;
  for (const item of items.sort(timelineOrder)) {
    const row = add(list, 'li', null, 'entry ' + item.kind);
    if (item.boundary === 'start') {
      if (!activeShifts) row.classList.add('shift-open');
      activeShifts++;
    }
    if (activeShifts) row.classList.add('in-shift');
    if (item.boundary === 'end') {
      activeShifts--;
      if (!activeShifts) row.classList.add('shift-close');
    }
    const range = [item.start, item.end].filter(Boolean);
    const time = add(row, 'span', range.map(shortTime).join('–') || '종일', 'entry-time');
    if (item.kind === 'gate' || item.kind === 'away') {
      const exact = range.join(' – ');
      showSeconds(row, exact);
      time.setAttribute('aria-label', exact);
    }
    add(row, 'span', null, 'pin').setAttribute('aria-hidden', 'true');
    const text = add(row, 'div', null, 'entry-text');
    add(text, 'b', item.title);
    if (item.place) add(text, 'small', item.place);
  }
  if (d.taps?.length) add(panel, 'small', '출입 순서로 입장과 퇴장을 추정합니다.', 'gate-note');
}
function detail() {
  for (const btn of $('grid').querySelectorAll('button'))
    btn.setAttribute('aria-pressed', String(btn.value === selected));
  const panel = $('detail');
  panel.replaceChildren();
  const d = data.days.find((d) => d.day === selected);
  const date = new Date(selected + 'T00:00:00Z');
  const heading = add(panel, 'div', null, 'detail-line');
  add(
    heading,
    'h2',
    date.getUTCMonth() +
      1 +
      '월 ' +
      date.getUTCDate() +
      '일 ' +
      '일월화수목금토'[date.getUTCDay()] +
      '요일'
  );
  if (!d) return add(panel, 'p', '이 날짜에 표시할 기록이 없습니다.', 'note');
  if (d.attendance) add(heading, 'span', d.attendance, 'attendance');
  workSummary(panel, d);
  timeline(panel, d);
}
function render() {
  $('month').value = month;
  $('calendar').hidden = false;
  const t = data.totals,
    totals = $('totals');
  totals.replaceChildren();
  function metric(label, value) {
    const line = add(totals, 'div', null, 'metric');
    add(line, 'small', label);
    add(line, 'strong', value);
  }
  metric(
    'EP 등록 구간 합계 · ' + t.registeredDays + '일',
    t.registeredDays ? duration(t.minutes * 60) : '등록 없음'
  );
  if ('confirmedDays' in t) {
    metric(
      '사내 체류 · 외출 포함 · ' + t.confirmedDays + '일',
      t.confirmedDays ? duration(t.span) : '미확정'
    );
    metric(
      '외출 제외 · 퇴장 확인 ' + t.confirmedDays + '일',
      t.confirmedDays ? duration(t.net) : '미확정'
    );
  }
  $('stamp').textContent =
    (data.latest
      ? '최근 수집 요청 ' +
        new Date(data.latest).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) +
        ' · '
      : '') + '한국 시간';
  const grid = $('grid');
  grid.replaceChildren();
  const [y, m] = month.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  for (const wd of '일월화수목금토') add(grid, 'small', wd);
  for (let i = 0; i < start; i++) add(grid, 'div');
  for (let i = 1; i <= count; i++) {
    const key = month + '-' + pad(i);
    const d = data.days.find((d) => d.day === key);
    const btn = add(grid, 'button');
    btn.value = key;
    btn.onclick = () => {
      selected = key;
      detail();
      if (matchMedia('(max-width:1080px)').matches) $('detail').scrollIntoView({ block: 'start' });
    };
    if (key === currentDay) btn.setAttribute('aria-current', 'date');
    add(btn, 'b', i + (key === currentDay ? ' · 오늘' : ''));
    if (!d) continue;
    if (d.attendance) {
      const routine = ['근무', '정상근무', '주말'].includes(d.attendance);
      add(btn, 'span', d.attendance, routine ? 'note wide' : 'day-status');
    }
    if (d.work.length) {
      add(btn, 'span', (d.lastKnown ? '이전 기록 · ' : '') + d.work.join(', '), 'work wide');
      add(btn, 'span', (d.lastKnown ? '이전 ' : '') + compact(d.minutes * 60), 'work narrow');
    }
    if (d.taps?.length)
      add(
        btn,
        'span',
        d.span === null
          ? '퇴장 미확인'
          : '체류 ' + compact(d.span) + ' · 외출 ' + d.outings.length + '회',
        d.span === null ? 'pending wide' : 'gate wide'
      );
    const comparison = stayComparison(d);
    if (comparison?.warning) {
      const badge = add(btn, 'span', null, 'stay-warning');
      badge.title = '필요 체류시간 ' + elapsed(comparison.required) + ' 대비 ' + comparison.label;
      badge.setAttribute('aria-label', badge.title);
      add(badge, 'span', comparison.label, 'wide');
      add(badge, 'span', comparison.direction, 'narrow');
    }
    for (const e of d.events.slice(0, 2))
      add(btn, 'span', (e.start || '종일') + ' ' + e.title, 'event');
    if (d.events.length > 2) add(btn, 'span', '외 ' + (d.events.length - 2) + '건', 'note wide');
  }
  for (let i = (start + count) % 7; i && i < 7; i++) add(grid, 'div');
  detail();
}
async function refresh(quiet = false) {
  const id = ++version;
  const key = $('source').value;
  const url = viewer
    ? '/view/' + encodeURIComponent(project) + '/ep/'
    : '/api/ep/' + encodeURIComponent(key) + '/';
  if (!quiet) {
    $('notice').textContent = '근무표를 불러오는 중…';
    $('calendar').hidden = true;
  }
  try {
    const result = await request(url + month);
    if (id !== version) return;
    $('notice').textContent =
      viewer || key.startsWith('team-') ? '공유된 EP 근무시간, 근태 구분과 일정입니다.' : '';
    if (key.startsWith('personal-') && result.offlineAt)
      $('notice').textContent =
        '오프라인 · 마지막으로 받은 근무표 · ' +
        new Date(result.offlineAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) +
        ' (한국 시간)';
    if (result.cacheFailed)
      $('notice').textContent =
        '근무표는 조회했지만 이 PC에 저장하지 못했습니다. 저장 공간과 권한을 확인하세요.';
    if (quiet && !$('calendar').hidden && JSON.stringify(result) === JSON.stringify(data)) return;
    data = result;
    render();
  } catch (e) {
    if (id !== version) return;
    data = null;
    $('calendar').hidden = true;
    for (const id of ['grid', 'detail', 'totals', 'stamp']) $(id).replaceChildren();
    $('notice').textContent = e.message;
  }
}
function openToday() {
  currentDay = today();
  selected = currentDay;
  month = $('month').value = selected.slice(0, 7);
  return refresh();
}
function move(value) {
  if (!/^(19|20|21)\d\d-(0[1-9]|1[0-2])$/.test(value)) {
    $('month').value = month;
    return;
  }
  month = $('month').value = value;
  currentDay = today();
  selected = currentDay.startsWith(month) ? currentDay : month + '-01';
  refresh();
}
for (const [id, offset] of [
  ['prev', -1],
  ['next', 1],
])
  $(id).onclick = () =>
    move(
      new Date(Date.UTC(+month.slice(0, 4), +month.slice(5) - 1 + offset, 1))
        .toISOString()
        .slice(0, 7)
    );
$('month').onchange = () => move($('month').value);
$('today').onclick = openToday;
$('source').onchange = () => {
  showSettings(false);
  openToday();
};
$('reload').onclick = async () => {
  try {
    if (!viewer && $('config').hidden) await setup();
    await refresh();
  } catch (e) {
    $('notice').textContent = e.message;
  }
};
setup()
  .then(openToday)
  .catch((e) => ($('notice').textContent = e.message));
// Browser history can restore both the old calendar and the month control.
window.addEventListener('pageshow', (event) => {
  if (event.persisted) openToday();
});
function refreshVisible() {
  if (document.hidden) return;
  if (currentDay !== today()) return openToday();
  refresh(true);
}
setInterval(refreshVisible, 30000);
document.addEventListener('visibilitychange', refreshVisible);
