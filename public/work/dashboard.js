import { $, esc, view, state, box, table, opts, rowsTable, day, today, diff, stamp } from './base.js';
const rate = (n, d) => (d ? Math.round((n / d) * 100) + '%' : '—');
export function dashboard() {
  view.innerHTML = `<div class="tools"><select id="category" aria-label="범위"><option value="">내 일정 전체</option><option value="team">팀 포함 · 공유 일정</option>${opts(state.cats.map((c) => [c.id, c.name]))}</select>
  <select id="period" aria-label="완료 추이 단위"><option>일간</option><option selected>주간</option><option>월간</option></select>
  <button id="print">인쇄 / PDF</button><a class="button" href="/api/work/excel">Excel</a></div><div id="stats"></div>`;
  $('#print').onclick = () => window.print();
  $('#period').onchange = $('#category').onchange = render;
  render();
}
function render() {
  const scope = $('#category').value;
  const rows =
    scope === 'team'
      ? [
          ...state.rows,
          ...state.team.schedules.filter((r) => !r.imported).map((r) => ({ ...r, person: r.owner })),
        ]
      : state.rows.filter((r) => !scope || String(r.category_id) === scope);
  const completed = rows.filter((r) => r.status === 'done' || r.performed_end);
  const actual = completed.filter((r) => r.baseline_end && r.performed_end);
  const ontime = actual.filter((r) => r.performed_end <= r.baseline_end);
  const active = rows.filter((r) => r.status !== 'done' && !r.performed_end);
  const due = (r) => r.target || r.baseline_end || r.planned_end;
  const overdue = active.filter((r) => due(r) < today);
  const upcoming = active.filter((r) => due(r) >= today && due(r) < day(today, 7));
  const slipped = active.filter((r) => r.actual_end > due(r));
  const stalled = active.filter((r) => {
    const stamp = r.owner ? r.updated_at : state.extra.activity[r.id] || r.created_at;
    return r.actual_start <= today && stamp?.slice(0, 10) <= day(today, -14);
  });
  const blocked = active.filter((r) => r.status === 'blocked');
  const risk = new Set([...overdue, ...slipped, ...blocked, ...stalled]);
  const picks = [];
  const pick = (list) => {
    picks.push(list);
    return picks.length - 1;
  };
  const kpis = [
    [
      '완료율',
      rate(completed.length, rows.length),
      completed,
      completed.length + ' / ' + rows.length + '건',
    ],
    [
      '계획 준수율',
      rate(ontime.length, actual.length),
      actual,
      '기한 내 ' + ontime.length + ' / 실적 ' + actual.length + '건',
    ],
    ['기한 초과', overdue.length, overdue, '미완료 일정'],
    ['7일 내 마감', upcoming.length, upcoming, '오늘 포함'],
    [
      '위험 일정',
      rate(risk.size, active.length),
      [...risk],
      risk.size + ' / 미완료 ' + active.length + '건',
    ],
  ]
    .map(
      ([name, val, list, n]) =>
        `<button data-ix="${pick(list)}">${name}<strong class="${list.length && name === '위험 일정' ? 'warn' : 'gold'}">${val}</strong><small>${n}</small></button>`
    )
    .join('');
  const unit = $('#period').selectedIndex;
  const start =
    unit === 2
      ? today.slice(0, 7) + '-01'
      : unit === 1
        ? day(today, -((new Date(today).getUTCDay() + 6) % 7))
        : today;
  const bound = (i) =>
    unit === 2
      ? new Date(Date.UTC(+start.slice(0, 4), +start.slice(5, 7) - 1 + i, 1)).toISOString().slice(0, 10)
      : day(start, i * (unit ? 7 : 1));
  const buckets = Array.from({ length: 8 }, (_, i) => {
    const date = bound(i - 7);
    const list = actual.filter(
      (r) => r.performed_end >= date && r.performed_end < bound(i - 6) && r.performed_end <= today
    );
    return { list, date, late: list.filter((r) => r.performed_end > r.baseline_end).length };
  });
  const max = Math.max(1, ...buckets.map((b) => b.list.length));
  const bars = buckets
    .map(
      ({ list, date, late }) =>
        `<button data-ix="${pick(list)}" title="${date}부터 · 완료 ${list.length} · 지연 ${late}"><b>${list.length}</b><i style="height:${(list.length / max) * 70}%"><em style="height:${(late / (list.length || 1)) * 100}%"></em></i><small>${unit === 2 ? date.slice(5, 7) + '월' : stamp(date)}</small></button>`
    )
    .join('');
  const flags = [
    ['차단 상태', blocked],
    ['목표일 초과 예상', slipped],
    ['14일간 활동 없음', stalled],
    ['계획보다 의존성 조정이 늦음', active.filter((r) => r.actual_end > r.planned_end)],
  ];
  const dates = Array.from({ length: 14 }, (_, i) => day(today, i));
  const heat = [...new Set(active.map((r) => r.person))].map((person) => {
    const tasks = active.filter((r) => r.person === person);
    return (
      '<tr><td>' +
      esc(person) +
      '</td>' +
      dates
        .map((d) => {
          const list = tasks.filter((r) => r.actual_start <= d && r.actual_end >= d);
          return `<td><button title="${esc(person)} · ${d}" data-ix="${pick(list)}" class="${list.length >= 3 ? 'hot' : list.length ? 'warm' : ''}">${list.length || '·'}</button></td>`;
        })
        .join('') +
      '</tr>'
    );
  });
  $('#stats').innerHTML = `<div class="kpis">${kpis}</div>
    <div class="split">${box('완료 추이 · 실제 완료일 기준', '<div class="bars">' + bars + '</div><small>금색은 기한 내 완료, 빨간색은 지연 완료입니다.</small>')}
    ${box('위험 신호 · 중복 가능', flags.map(([text, list]) => `<p class="pair">${text}<button data-ix="${pick(list)}">${list.length}건 보기</button></p>`).join('') + '<small>위험 일정은 기한 초과, 초과 예상, 차단, 장기 정체 중 하나에 해당하는 미완료 업무입니다.</small>')}</div>
    ${box('담당자별 동시 진행 예상 · 14일', '<div class="heat">' + table(['담당', ...dates.map(stamp)], heat) + '</div><small>숫자는 겹치는 업무 수입니다. 3건 이상은 빨간색으로 표시합니다. 담당 미지정은 나로 집계합니다.</small>')}
    <section id="drill" class="box"></section>`;
  const show = (list, title) => {
    $('#drill').innerHTML =
      '<div class="pair"><h2>' +
      esc(title) +
      ' · ' +
      list.length +
      '건</h2><button id="reset">전체 보기</button></div>' +
      rowsTable(list);
    $('#reset').onclick = () => show(rows, '전체 일정');
  };
  show(rows, '전체 일정');
  $('#stats').onclick = (e) => {
    const b = e.target.closest('[data-ix]');
    if (!b) return;
    show(picks[b.dataset.ix], b.title || b.innerText.split('\n')[0] + ' · 선택 결과');
    $('#drill').scrollIntoView({ behavior: 'smooth' });
  };
}
