import {
  $,
  api,
  view,
  state,
  esc,
  box,
  table,
  opts,
  listen,
  msg,
  dateStatus,
  today,
  diff,
  day,
  stamp,
} from './base.js';
const root = 'work/projects';
const chosen = () => Number(localStorage.getItem('project-id'));
const select = (id) => localStorage.setItem('project-id', String(id));
const label = (m) => m.alias + ' #' + m.id;
const online = (p) => p.members.filter((m) => m.state === 'online');
const links = (p) => p.members.flatMap((m) => m.links.map((e) => ({ ...e, owner: label(m) })));
const statusLabel = { online: '연결됨', offline: '연결 끊김', withdrawn: '공유 종료' };
export function projectRows(p) {
  return [
    ...p.rows.map((t) => ({ ...t, person: p.alias + ' · 나' })),
    ...online(p).flatMap((m) => m.rows.map((r) => ({ ...r, person: label(m), owner: label(m) }))),
  ];
}
export function summary(p) {
  const rows = projectRows(p),
    active = rows.filter((r) => r.status !== 'done');
  const done = rows.length - active.length;
  const review = links(p).filter((e) => e.state === 'review');
  const due = active.filter((t) => t.planned_end < today || t.actual_end > t.planned_end);
  const count = online(p).length;
  return `<div class="network-summary"><div><small>연결된 팀원</small><b>${count} / ${p.members.length}명</b></div>
 <div><small>완료 · 공유 범위</small><b>${done} / ${rows.length}건</b></div>
 <div><small>기한 초과·지연 예상</small><b class="${due.length ? 'warn' : ''}">${due.length}건</b></div>
 <div><small>내가 검토할 변경</small><b class="gold">${review.length}건</b></div></div>
 <p class="note">내가 선택한 일정과 현재 연결된 팀원의 공유 일정만 집계합니다. ${p.members.length - count ? '연결이 끊긴 팀원의 마지막 기록은 제외했습니다.' : ''}</p>`;
}
function timeline(p, filter) {
  const rows = projectRows(p).filter((t) => !filter || t.person === filter);
  const all = links(p);
  const start = day(today, -2);
  const days = Array.from({ length: 16 }, (_, i) => stamp(day(start, i)));
  const bar = (from, to, cls) => {
    const a = Math.max(diff(start, from), 0),
      b = Math.min(diff(start, to) + 1, 16);
    return b > a ? `<i class="${cls}" style="left:${a * 6.25}%;width:${(b - a) * 6.25}%"></i>` : '';
  };
  return table(
    ['담당', '업무', '상태', '예상 기간', '오늘 기준 16일'],
    rows.map((t) => {
      const review = t.owner ? [] : all.filter((e) => e.local === t.id && e.state === 'review');
      return `<tr><td>${esc(t.person)}</td><td class="wrap">${t.owner ? esc(t.title) : `<a href="/?schedule=${t.id}">${esc(t.title)}</a>`}</td>
   <td>${dateStatus(t)}</td><td>${esc(t.actual_start)} ~ ${esc(t.actual_end)}</td>
   <td><div class="net-days">${days.map((d, i) => '<span>' + (i % 4 === 0 ? d : '') + '</span>').join('')}</div><div class="net-track">
   ${bar(t.actual_start, t.actual_end, t.owner ? 'other' : 'mine')}${review.map((e) => bar(e.move.planned_start, e.move.planned_end, 'suggest')).join('')}</div></td></tr>`;
    })
  );
}
function decisions(p) {
  return (
    links(p)
      .map((e) => {
        const button = (op, text) => `<button data-edge="${e.id}" data-op="${op}">${text}</button>`;
        const note = {
          unavailable: '원본 확인 필요',
          complete: '내 일정 완료',
          clear: '변경 필요 없음',
          invalid: '날짜 범위 확인',
          kept: '현재 일정 유지',
          review: '변경 검토',
        }[e.state];
        return `<div class="net-edge"><strong>${esc(e.owner)} · ${esc(e.remoteTitle || '공유 중단')}</strong> → ${esc(e.localTitle)}
   <small>${e.relation} +${e.lag_days}일</small>
   <div class="tools"><span class="${e.state === 'review' ? 'warn' : ''}">${note}</span>
   ${e.move ? `${esc(e.localStart)} → ${e.move.planned_start} ~ ${e.move.planned_end} (+${e.days}일)` : ''}
   ${e.state === 'review' ? button('preview', '변경 미리보기') + button('keep', '기존 일정 유지') + `<a href="/?schedule=${e.local}">직접 조정</a>` + button('discuss', '협의 문구') : ''}
   ${e.state === 'kept' ? button('reopen', '다시 검토') : ''}
   ${button('unlink', '관계 해제')}</div><div id="detail-${e.id}"></div></div>`;
      })
      .join('') ||
    '<p class="note">선행 업무를 연결하면 일정이 늦어질 때 검토할 변경안이 표시됩니다.</p>'
  );
}
function members(p) {
  return (
    p.members
      .map(
        (m) => `<div class="net-edge"><div class="pair"><strong>${esc(label(m))}</strong>
 <span class="${m.state === 'online' ? 'ok' : 'warn'}">${statusLabel[m.state]}</span>
 <small>마지막 확인 ${esc(new Date(m.updated).toLocaleString('ko-KR'))}</small>
 <button data-disconnect="${m.id}">연결 해제</button></div>
 ${m.state === 'offline' ? `<details><summary>마지막으로 받은 기록 · ${m.rows.length}건</summary>${m.rows.map((r) => `<p>${esc(r.title)} · ${dateStatus(r)} · ${esc(r.actual_end)}</p>`).join('')}</details>` : ''}</div>`
      )
      .join('') || '<p class="note">받은 코드를 등록하면 팀원의 공유 일정이 표시됩니다.</p>'
  );
}
function editor(p) {
  const ids = new Set(p?.rows.map((s) => s.id));
  const cat = new Map(state.cats.map((c) => [c.id, c.name]));
  return `<form id="project-editor">
 <div class="tools"><label>프로젝트 이름 · 내 화면에만 표시<input required maxlength="50" name="title" value="${esc(p?.name)}"></label>
 <label>공유할 내 표시 이름<input required maxlength="50" name="alias" value="${esc(p?.alias)}"></label></div>
 <p>공유할 내 업무를 선택하세요. 업무명, 계획일, 예상일, 상태가 공유됩니다.</p>
 <p class="note">설명, 실적, 첨부, 개인 기록과 다른 사람의 일정은 전송하지 않습니다. 새 일정은 자동 선택되지 않습니다.</p>
 <div class="net-pick">${state.rows.map((t) => `<label><input type="checkbox" name="items" value="${t.id}" ${ids.has(t.id) ? 'checked' : ''}><span>${esc(cat.get(t.category_id))} · ${esc(t.title)}</span></label>`).join('') || '<a href="/">플래너에서 내 업무 추가</a>'}</div>
 <div class="tools"><button class="main">${p ? '선택 저장' : '프로젝트 만들기'}</button>${p ? '<button type="button" id="remove-project">프로젝트 삭제</button>' : ''}</div></form>`;
}
let timer;
export function stopProjects() {
  clearInterval(timer);
}
export function projects() {
  stopProjects();
  const { projects: all, addresses, listening } = state.network;
  let p = all.find((r) => r.id === chosen()) || all[0];
  function draw() {
    stopProjects();
    view.innerHTML = `<div class="tools"><select aria-label="연결 프로젝트" id="project-choice">${opts([...all.map((r) => [r.id, r.name]), ['', '＋ 새 프로젝트']], p?.id || '')}</select>
 ${p ? '<button id="update-links">지금 동기화</button><button id="goto-share">코드 등록·발급</button><a href="#dashboard" id="analyze">분석 보기 →</a>' : ''}</div>`;
    $('#project-choice').onchange = (e) => {
      p = all.find((r) => r.id === +e.target.value);
      if (p) select(p.id);
      draw();
    };
    if (!p) {
      view.insertAdjacentHTML(
        'beforeend',
        box(
          '내 프로젝트 만들기',
          '<p>처음에는 나만 볼 수 있습니다. 팀원과 코드를 주고받으면 서로 선택한 업무가 한 화면에 모입니다.</p>' +
            editor(null)
        )
      );
      setupEditor(null);
      return;
    }
    select(p.id);
    const id = p.id;
    const taskOptions = opts(state.rows.map((t) => [t.id, t.title]));
    view.insertAdjacentHTML(
      'beforeend',
      box(
        p.name,
        `<div id="net-summary"></div><div class="tools"><select id="net-filter" aria-label="표시할 담당자"></select><small>금색은 내 일정, 청록색은 팀원 일정, 점선은 내 변경안입니다.</small></div><div id="net-timeline"></div>`
      ) +
        box(
          '업무 연결과 변경 검토',
          `<p class="note">팀원 일정은 읽기 전용입니다. 내 후속 업무를 연결해도 자동으로 공유되거나 이동하지 않습니다.</p>
 <form class="tools" id="add-edge"><label>팀원 선행 업무<select name="remote" required></select></label>
 <label>관계<select name="relation"><option value="FS">종료 → 시작</option><option value="SS">시작 → 시작</option><option value="FF">종료 → 종료</option></select></label>
 <label>대기일<input type="number" name="lag" min="0" max="3650" required value="0"></label>
 <label>내 후속 업무<select name="local" required>${taskOptions}</select></label><button>연결</button></form>
 <div id="edge-list"></div>`
        ) +
        '<div class="split">' +
        box(
          '팀원 현황 받기',
          `<form id="join" class="tools"><label>받은 연결 코드<input name="code" type="password" autocomplete="off" required placeholder="AL1:…"></label><button>등록</button></form>
 <small>이 PC가 켜져 있으면 30초마다 확인합니다. 내 일정은 전송되지 않습니다.</small><div id="net-people"></div>`
        ) +
        box(
          '내 현황 공유하기',
          `<p>선택한 업무 ${p.rows.length}건 · 발급한 코드 ${p.grants.length}개</p>
 <p class="note">같은 프로젝트의 코드 소지자는 모두 동일한 범위를 봅니다. 이후 선택하는 업무도 포함됩니다. 신뢰하는 사람에게만 별도로 전달하세요. 발급하면 공유 전용 포트 3177이 열립니다.</p>
 ${p.grants.length && !listening ? '<p class="warn">공유 포트를 확인하세요. 현재 전송이 중단되었습니다.</p>' : ''}
 <form id="issue" class="tools"><label>내 사설망 주소<select name="ip" required>${opts(addresses.map((ip) => [ip, ip]))}</select></label>
 <label>받는 사람 · 내 메모<input name="label" required maxlength="50"></label>
 <button ${addresses.length && p.rows.length ? '' : 'disabled'}>코드 발급</button></form>
 ${!addresses.length ? '<small>사설망에 연결한 뒤 새로고침하세요.</small>' : !p.rows.length ? '<small>아래에서 내 업무를 먼저 선택하세요.</small>' : ''}
 <div id="grant-code"></div>${p.grants.map((g) => `<p class="pair">${esc(g.label)} <button data-stop="${g.id}">공유 중지</button></p>`).join('')}`
        ) +
        '</div>' +
        box('내 업무 선택과 공개 범위', editor(p))
    );
    $('#goto-share').onclick = () => $('#join').scrollIntoView({ block: 'center' });
    $('#analyze').onclick = () => sessionStorage.setItem('analysis-scope', 'project-' + id);
    setupEditor(p);
    let active = p;
    function update(next) {
      active = next;
      all[all.findIndex((item) => item.id === next.id)] = next;
      $('#net-summary').innerHTML = summary(active);
      const filter = $('#net-filter'),
        remote = $('#add-edge [name=remote]');
      filter.innerHTML = opts(
        [
          ['', '모든 담당자'],
          [active.alias + ' · 나', active.alias + ' · 나'],
          ...online(active).map((m) => [label(m), label(m)]),
        ],
        filter.value
      );
      const old = remote.value;
      remote.innerHTML = opts(
        [
          ['', '업무 선택'],
          ...online(active).flatMap((m) =>
            m.rows.map((r) => [m.id + '-' + r.id, label(m) + ' · ' + r.title])
          ),
        ],
        old
      );
      filter.onchange = () => ($('#net-timeline').innerHTML = timeline(active, filter.value));
      filter.onchange();
      $('#edge-list').innerHTML = decisions(active);
      $('#net-people').innerHTML = members(active);
    }
    update(active);
    listen('#update-links', 'click', async () => {
      await post('refresh', { id });
      await state.reload();
    });
    listen('#issue', 'submit', async (e) => {
      e.preventDefault();
      if (!confirm('저장된 업무 ' + p.rows.length + '건을 읽을 수 있는 코드를 발급할까요?')) return;
      const { code } = await post('invite', {
        ...Object.fromEntries(new FormData(e.target)),
        id,
        rev: p.rev,
      });
      await state.reload();
      if (!$('#grant-code')) return;
      $('#grant-code').innerHTML =
        '<p>지금 한 번만 표시됩니다. 복사 후 안전한 경로로 전달하세요.</p><input readonly aria-label="발급된 코드" style="width:100%"><button>복사</button>';
      $('#grant-code input').value = code;
      $('#grant-code').scrollIntoView({ block: 'center' });
      listen('#grant-code button', 'click', async () => {
        await navigator.clipboard.writeText(code);
        msg('연결 코드를 복사했습니다.');
      });
    });
    listen('#join', 'submit', async (e) => {
      e.preventDefault();
      await post('join', { id, code: $('#join input').value });
      await state.reload();
      msg('선택한 프로젝트에 팀원 현황을 연결했습니다.');
    });
    listen('#add-edge', 'submit', async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.target));
      const [peer, remote] = data.remote.split('-').map(Number);
      await post('link', { peer, remote, local: +data.local, relation: data.relation, lag: +data.lag });
      await state.reload();
    });
    listen('#net-people', 'click', async (e) => {
      const b = e.target.closest('[data-disconnect]');
      if (
        b &&
        confirm('받은 기록과 이 팀원에 대한 업무 관계를 지울까요? 내가 발급한 코드는 별도로 중지하세요.')
      ) {
        await post('disconnect', { id: +b.dataset.disconnect });
        await state.reload();
      }
    });
    view.querySelectorAll('[data-stop]').forEach((b) =>
      listen('[data-stop="' + b.dataset.stop + '"]', 'click', async () => {
        if (confirm('이 코드로 더 이상 현황을 받을 수 없게 할까요?')) {
          await post('stop', { id: b.dataset.stop });
          await state.reload();
        }
      })
    );
    const previews = new Map();
    listen('#edge-list', 'click', async (e) => {
      const b = e.target.closest('[data-edge]');
      if (!b) return;
      const item = links(active).find((r) => r.id === +b.dataset.edge);
      const op = b.dataset.op,
        detail = $('#detail-' + item.id);
      if (op === 'unlink') {
        if (!confirm('업무 관계만 해제할까요?')) return;
        await post('unlink', { id: item.id });
      } else if (op === 'discuss') {
        detail.innerHTML = '<textarea aria-label="복사할 협의 문구" readonly></textarea>';
        detail.firstChild.value = `${item.remoteTitle} 일정에 따라 ${item.localTitle} 시작을 ${item.localStart}에서 ${item.move.planned_start}로 변경할 필요가 있습니다. 일정을 함께 검토해주세요.`;
        detail.firstChild.select();
        return;
      } else {
        if (op === 'apply' && !confirm('미리 본 내 일정과 연쇄 변경을 반영할까요?')) return;
        const result = await post('decision', {
          id: item.id,
          action: op,
          key: item.key,
          version: previews.get(item.id)?.version,
        });
        if (op === 'preview') {
          previews.set(item.id, result);
          detail.innerHTML =
            table(
              ['영향받는 내 업무', '기존 예상', '변경 예상'],
              result.changes.map(
                (c) =>
                  `<tr><td>${esc(c.title)}</td><td>${esc(c.before.join(' ~ '))}</td><td>${esc(c.after.join(' ~ '))}</td></tr>`
              )
            ) +
            `<p>충돌 ${result.conflicts.length}건</p><button class="main" data-op="apply" data-edge="${item.id}">수락하고 적용</button>`;
          return;
        }
      }
      await state.reload();
    });
    timer = setInterval(async () => {
      if (document.hidden || location.hash !== '#projects') return;
      try {
        const next = (await api(root)).projects.find((x) => x.id === id);
        if (location.hash !== '#projects' || +$('#project-choice')?.value !== id) return;
        if (!next || next.rev !== p.rev) {
          msg('프로젝트 설정이 변경되었습니다. 새로고침하세요.');
          return;
        }
        if (JSON.stringify(next) !== JSON.stringify(active)) {
          const open = $('#edge-list [data-op=apply]');
          if (open && JSON.stringify(links(active)) !== JSON.stringify(links(next)))
            msg('연결된 업무가 바뀌었습니다. 다시 검토하세요.');
          if (!open || JSON.stringify(links(active)) !== JSON.stringify(links(next))) update(next);
          else {
            $('#net-summary').innerHTML = summary(next);
            $('#net-people').innerHTML = members(next);
            $('#net-timeline').innerHTML = timeline(next, $('#net-filter').value);
          }
        }
      } catch {
        msg('현황을 갱신하지 못했습니다. 마지막 조회 결과입니다.');
      }
    }, 5000);
  }
  draw();
}
const post = (route, data) => api(root + '/' + route, data);
function setupEditor(p) {
  listen('#project-editor', 'submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const ids = fd.getAll('items').map(Number);
    if (
      p?.grants.length &&
      !confirm('발급된 코드 ' + p.grants.length + '개에 선택한 업무 ' + ids.length + '건을 공개할까요?')
    )
      return;
    const r = await post('save', {
      id: p?.id,
      rev: p?.rev,
      title: fd.get('title'),
      alias: fd.get('alias'),
      ids,
    });
    select(r.id);
    await state.reload();
    msg('프로젝트를 저장했습니다.');
  });
  if (p)
    listen('#remove-project', 'click', async () => {
      if (!confirm('연결과 공유 코드를 삭제합니다. 내 원본 일정은 유지됩니다. 계속할까요?')) return;
      await post('remove', { id: p.id });
      await state.reload();
    });
}
