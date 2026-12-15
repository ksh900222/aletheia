import { $, api, view, esc, state, box, table, opts, msg, listen } from './base.js';
export async function planning() {
  const { profiles, scenarios } = await api('work/planning');
  const rows = state.rows;
  const select = opts(rows.map((s) => [s.id, s.title]));
  view.innerHTML =
    '<div class="split">' +
    box(
      '담당자 근무표',
      `<form id="person-form">
 <div class="tools"><label>이름<input list="names" name="name" required value="나"></label><label>하루 근무 시간<input name="capacity" type="number" step="0.5" min=".5" max="24" value="8"></label></div>
 <datalist id="names">${opts(profiles.map((p) => [p.name, p.name]))}</datalist>
 <div class="tools">${[...'일월화수목금토'].map((d, i) => `<span><input aria-label="${d}요일" type="checkbox" name="weekday" value="${i}" ${i > 0 && i < 6 ? 'checked' : ''}> ${d}</span>`).join('')}</div>
 <label>휴가 · 날짜를 쉼표로 구분<input name="leave" placeholder="2026-12-24, 2026-12-28"></label><p><button>근무표 저장</button></p></form>
 ${profiles.map((p, i) => `<button data-person="${i}">${esc(p.name)} · ${p.capacity}h</button>`).join(' ')}`
    ) +
    box(
      '일정별 투입 계획',
      `<form id="info-form"><label>일정<select name="id" required>${select}</select></label>
 <div class="tools"><label>담당자<input list="names" name="person" required></label><label>예상 투입 시간 · 0은 자동<input type="number" name="hours" step="0.5" min="0" max="8760"></label></div>
 <div class="tools"><label>목표일<input type="date" name="target"></label><span><input type="checkbox" name="milestone"> 마일스톤 (0시간)</span></div>
 <button>투입 계획 저장</button></form>`
    ) +
    '</div>' +
    box(
      '영업일 시뮬레이션 · 주경로 분석',
      `<p class="note">계획 시작일에서 출발해 근무표, 휴가와 공휴일 캐시를 반영합니다. 완료된 일정은 이동하지 않습니다. 여유 0일은 주경로에 해당합니다.</p>
 <form id="solve" class="tools"><label>전체 시작 이동 (일)<input type="number" required min="-3650" max="3650" value="0" name="offset"></label><label>비워 두면 계산만 합니다<input placeholder="시나리오 이름" name="name"></label><button class="main">계산 / 저장</button></form>
 <div id="results"></div>`
    ) +
    box(
      '저장된 대안 비교',
      table(
        ['이름', '예상 종료', '여유 0일', '과부하 일수 합계', '목표 초과', ''],
        scenarios.map(
          (s, i) =>
            `<tr><td>${esc(s.title)}</td><td>${esc(s.data.finish)}</td><td>${s.data.jobs.filter((t) => t.float === 0).length}</td><td>${s.data.overloads.length}</td><td>${s.data.jobs.filter((t) => t.late > 0).length}</td><td><button data-scenario="${i}">보기</button></td></tr>`
        )
      )
    );
  const pf = $('#person-form'),
    info = $('#info-form');
  view.querySelectorAll('[data-person]').forEach(
    (b) =>
      (b.onclick = () => {
        const r = profiles[b.dataset.person];
        pf.elements.namedItem('name').value = r.name;
        pf.capacity.value = r.capacity;
        pf.leave.value = r.leave.join(', ');
        for (const box of pf.querySelectorAll('[name=weekday]'))
          box.checked = r.days.includes(+box.value);
      })
  );
  function fill() {
    const s = rows.find((r) => r.id === +info.elements.namedItem('id').value);
    info.person.value = s?.person || '나';
    info.hours.value = s?.hours || 0;
    info.target.value = s?.target || '';
    info.milestone.checked = !!s?.milestone;
  }
  fill();
  info.elements.namedItem('id').onchange = fill;
  listen('#info-form', 'submit', async (e) => {
    e.preventDefault();
    await api('work/planning/info', {
      id: +info.elements.namedItem('id').value,
      person: info.person.value.trim(),
      hours: +info.hours.value,
      target: info.target.value,
      milestone: info.milestone.checked,
    });
    await state.reload();
    msg('투입 계획을 저장했습니다.');
  });
  listen('#person-form', 'submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(pf);
    await api('work/planning/profile', {
      name: fd.get('name').trim(),
      capacity: +pf.capacity.value,
      days: fd.getAll('weekday').map(Number),
      leave: pf.leave.value.split(/[,\s]+/).filter(Boolean),
    });
    await state.reload();
    msg('근무표를 저장했습니다.');
  });
  function show(data) {
    $('#results').innerHTML =
      `<h3>예상 종료 ${esc(data.finish || '—')} · 과부하 ${data.overloads.length}건</h3>` +
      table(
        ['일정', '담당', '투입', '시작', '종료', '여유', '목표'],
        data.jobs.map(
          (j) =>
            `<tr class="${!j.float ? 'gold' : ''}"><td>${j.milestone ? '◆ ' : ''}${esc(j.title)}</td><td>${esc(j.person)}</td><td>${j.hours}h</td><td>${j.start}</td><td>${j.end}</td><td>${j.float}일</td><td class="${j.late > 0 ? 'warn' : ''}">${esc(j.target || '—')}</td></tr>`
        )
      ) +
      data.overloads
        .map(
          (b) =>
            `<p class="warn">${esc(b.person)} · ${b.date} · ${b.hours} / ${b.capacity}시간 · ${esc(b.jobs.join(', '))}</p>`
        )
        .join('') +
      '<button id="apply-plan">변경 미리보기</button><div id="review"></div>';
    listen('#apply-plan', 'click', async () => {
      const moves = data.jobs
        .filter((j) => j.changed)
        .map((j) => ({
          id: j.id,
          history_version: j.history_version,
          planned_start: j.start,
          planned_end: j.end,
        }));
      if (!moves.length) {
        msg('변경할 일정이 없습니다.');
        return;
      }
      const r = await api('schedules/preview', { moves });
      $('#review').innerHTML =
        r.changes
          .map((c) => `<p>${esc(c.title)} · ${c.before.join(' ~ ')} → ${c.after.join(' ~ ')}</p>`)
          .join('') +
        `<p>충돌 ${r.conflicts.length}건</p><button class="main" id="commit-plan">변경 적용</button>`;
      listen('#commit-plan', 'click', async () => {
        if (!confirm('표시된 일정을 변경할까요?')) return;
        await api('schedules/apply', { moves, version: r.version });
        await state.reload();
        msg('계획을 반영했습니다.');
      });
    });
  }
  listen('#solve', 'submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target),
      name = fd.get('name').trim();
    const result = await api('work/planning/solve', { offset: +fd.get('offset'), name });
    if (name) {
      await state.reload();
      $('#results').innerHTML = '';
      view.querySelector('[data-scenario="0"]')?.click();
    } else show(result);
  });
  view.querySelectorAll('[data-scenario]').forEach(
    (b) =>
      (b.onclick = () => {
        show(scenarios[b.dataset.scenario].data);
        $('#results').scrollIntoView();
      })
  );
}
