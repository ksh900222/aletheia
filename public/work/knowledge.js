import {
  $,
  api,
  view,
  esc,
  state,
  box,
  table,
  opts,
  msg,
  listen,
  catOpts,
  today,
  dateStatus,
} from './base.js';
const root = 'work/knowledge';
export async function knowledge() {
  const [{ decisions, versions }, reports] = await Promise.all([api(root), api('reports')]);
  const { rows, edges, cats } = state;
  view.innerHTML =
    box(
      '업무 관계',
      `<div class="tools"><select id="focus" aria-label="일정">${opts(rows.map((r) => [r.id, r.title]))}</select>
 <button id="similar">유사 기록 찾기</button></div><div id="graph"></div><div id="notes"></div>
 <form id="record"><label>결정 사항과 변경 사유 · 선택한 일정의 현재 버전에 연결됩니다<textarea required maxlength="5000"></textarea></label><button>기록 저장</button></form>`
    ) +
    box(
      '기록 검색',
      `<form id="lookup" class="tools"><input placeholder="일정, 리포트, 결정, 가져온 프로젝트" size="40" required><button>검색</button></form><div id="matches"></div>`
    ) +
    box(
      '프로젝트 타임머신',
      `<p class="note">기록 기능 도입 이후의 일정과 리포트를 읽기 전용으로 표시합니다. 시각은 기기 기준입니다.</p>
 <div class="tools"><select id="moment" aria-label="최근 변경">${opts(versions.map((v) => [v.stamp, new Date(v.stamp).toLocaleString('ko-KR') + ' · ' + v.edits + '건']))}</select><input type="datetime-local" step="1" id="asof"><button id="travel">과거 조회</button></div><div id="then"></div>`
    ) +
    box(
      '프로젝트 회고와 템플릿',
      `<div class="tools"><select id="project" aria-label="원본 카테고리">${catOpts()}</select><button id="retro">회고 작성</button></div><div id="digest"></div>
 <p class="note">일정명, 설명, 상대적인 계획일과 내부 일정 관계를 새 카테고리에 복제합니다. 실적과 리포트는 제외됩니다.</p>
 <form id="clone" class="tools"><input required placeholder="새 카테고리 이름"><input type="date" required value="${today}"><button>템플릿으로 생성</button></form>`
    );
  const focused = () => rows.find((r) => r.id === +$('#focus').value);
  function graph() {
    const t = focused();
    if (!t) return;
    function branch(side, next) {
      return (
        edges
          .filter(
            (e) =>
              e[side + '_type'] === 'schedule' &&
              e[side + '_id'] === t.id &&
              e[next + '_type'] === 'schedule'
          )
          .map((e) => {
            const s = rows.find((r) => r.id === e[next + '_id']);
            return s
              ? `<button data-node="${s.id}">${esc(s.title)}<br><small>${esc(e.link_type)} · ${esc(e.relation)} +${Number(e.lag_days)}일</small></button>`
              : '';
          })
          .join('') || '<small>연결 없음</small>'
      );
    }
    $('#graph').innerHTML =
      `<div class="branch"><div>${branch('succ', 'pred')}</div>→<div class="gold">${esc(t.title)}<small>${dateStatus(t)} · ${esc(t.actual_end)}</small></div>→<div>${branch('pred', 'succ')}</div></div>`;
    $('#graph')
      .querySelectorAll('button')
      .forEach(
        (b) =>
          (b.onclick = () => {
            $('#focus').value = b.dataset.node;
            graph();
          })
      );
    $('#notes').innerHTML =
      decisions
        .filter((d) => d.schedule_id === t.id)
        .map(
          (d) =>
            `<p class="pre"><small>${esc(d.created)} UTC · v${d.version}</small> ${esc(d.reason)}</p>`
        )
        .join('') +
      reports
        .filter((r) => r.schedules.some((s) => s.id === t.id))
        .map(
          (r) =>
            `<details><summary>${esc(r.report_date)} 리포트</summary><pre>${esc(r.body)}</pre></details>`
        )
        .join('');
  }
  graph();
  $('#focus').onchange = graph;
  listen('#record', 'submit', async (e) => {
    e.preventDefault();
    const t = focused();
    if (!t) return;
    await api(root + '/decision', {
      id: t.id,
      version: t.history_version,
      reason: $('#record textarea').value,
    });
    await state.reload();
    $('#focus').value = t.id;
    $('#focus').dispatchEvent(new Event('change'));
    msg('결정 사항을 기록했습니다.');
  });
  async function search(q, id = '') {
    const list = await api(root + '/search?q=' + encodeURIComponent(q) + '&exclude=' + id);
    $('#matches').innerHTML =
      list
        .map(
          (r, i) =>
            `<details ${i < 3 ? 'open' : ''}><summary>${esc([r.kind, r.owner, r.project, r.title, r.date].filter(Boolean).join(' · '))}</summary><pre>${esc(r.body)}</pre><button data-case="${i}">선택한 일정의 결정 초안에 인용</button></details>`
        )
        .join('') || '일치하는 기록이 없습니다.';
    $('#matches')
      .querySelectorAll('button')
      .forEach(
        (b) =>
          (b.onclick = () => {
            const r = list[b.dataset.case],
              area = $('#record textarea');
            area.value += `\n[${r.owner} · ${r.title} · ${r.date}] ${r.body.slice(0, 500)}`;
            area.focus();
          })
      );
    $('#matches').scrollIntoView();
  }
  listen('#lookup', 'submit', (e) => {
    e.preventDefault();
    return search($('#lookup input').value);
  });
  listen('#similar', 'click', () => {
    const t = focused();
    if (t) return search(t.title, t.id);
  });
  $('#moment').onchange = () => {
    $('#asof').value = '';
  };
  listen('#travel', 'click', async () => {
    const when = $('#asof').value ? new Date($('#asof').value).toISOString() : $('#moment').value;
    const past = await api(root + '/past?when=' + encodeURIComponent(when));
    const current = new Map(rows.map((s) => [s.id, s]));
    $('#then').innerHTML =
      table(
        ['카테고리', '업무', '당시 상태', '당시 예상 종료', '현재 예상 종료'],
        past.schedules.map(
          (s) =>
            `<tr><td>${esc(past.categories.find((c) => c.id === s.category_id)?.name)}</td><td>${esc(s.title)}</td><td>${dateStatus(s)}</td><td>${esc(s.actual_end)}</td><td>${esc(current.get(s.id)?.actual_end || '삭제됨')}</td></tr>`
        )
      ) +
      past.reports
        .map(
          (r) =>
            `<details><summary>${esc(r.report_date)} 리포트</summary><pre>${esc(r.body)}</pre></details>`
        )
        .join('');
  });
  $('#retro').onclick = () => {
    const id = +$('#project').value,
      tasks = rows.filter((t) => t.category_id === id),
      ids = new Set(tasks.map((t) => t.id));
    const done = tasks.filter((t) => t.status === 'done' || t.performed_end),
      measured = done.filter((t) => t.performed_end);
    const ontime = measured.filter((t) => t.performed_end <= t.baseline_end);
    const text = [
      cats.find((c) => c.id === id)?.name + ' 회고 · ' + today,
      `전체 ${tasks.length}건 중 완료 ${done.length}건 · 실적이 있는 ${measured.length}건 중 기준일 준수 ${ontime.length}건`,
      '\n남은 업무 및 지연',
      ...tasks
        .filter((t) => !done.includes(t) || t.performed_end > t.baseline_end)
        .map(
          (t) =>
            `· ${t.title} · ${dateStatus(t)} · 기준 ${t.baseline_end} → ${t.performed_end || t.actual_end}`
        ),
      '\n주요 결정',
      ...decisions.filter((d) => ids.has(d.schedule_id)).map((d) => d.title + ' · ' + d.reason),
      '\n업무 기록',
      ...reports
        .filter((r) => r.schedules.some((s) => ids.has(s.id)))
        .map((r) => r.report_date + ' · ' + r.body),
      '\n다음 프로젝트에서 바꿀 점\n',
    ].join('\n');
    $('#digest').innerHTML = '<textarea rows="12"></textarea><button>회고 저장 (.txt)</button>';
    $('#digest textarea').value = text;
    $('#digest button').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([$('#digest textarea').value], { type: 'text/plain' }));
      a.download = 'retrospective-' + today + '.txt';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    };
  };
  listen('#clone', 'submit', async (e) => {
    e.preventDefault();
    const r = await api(root + '/template', {
      category_id: +$('#project').value,
      name: $('#clone input').value,
      start: $('#clone [type=date]').value,
    });
    await state.reload();
    msg(r.count + '개 일정을 생성했습니다.');
  });
}
