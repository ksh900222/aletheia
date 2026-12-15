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
const select = (id) => {
  localStorage.setItem('project-id', String(id));
  localStorage.setItem('home-project', String(id));
};
const label = (m) => m.alias + ' #' + m.id;
const online = (p) => p.members.filter((m) => m.state === 'online');
const links = (p) => p.members.flatMap((m) => m.links.map((e) => ({ ...e, owner: label(m) })));
const statusLabel = { online: '연결됨', offline: '연결 끊김', withdrawn: '공유 종료' };
export function projectRows(p) {
  return [
    ...[...p.rows, ...p.privateRows].map((t) => ({ ...t, person: p.alias + ' · 나' })),
    ...(p.frozenAt ? p.members : online(p)).flatMap((m) =>
      m.rows.map((r) => ({ ...r, person: label(m), owner: label(m) }))
    ),
  ];
}
export function summary(p) {
  const rows = projectRows(p),
    active = rows.filter((r) => r.status !== 'done');
  const done = rows.length - active.length;
  const review = links(p).filter((e) => e.state === 'review');
  const due = active.filter((t) => t.planned_end < today || t.actual_end > t.planned_end);
  if (p.frozenAt)
    return `<p>동결 기록 · ${esc(new Date(p.frozenAt).toLocaleString('ko-KR'))} · 팀원 ${p.teamSize}명 · 업무 ${rows.length}건 중 ${done}건 완료</p>`;
  const count = online(p).length;
  return `<div class="network-summary"><div><small>연결된 팀원</small><b>${count} / ${p.members.length}명</b></div>
 <div><small>완료 · 공유 범위</small><b>${done} / ${rows.length}건</b></div>
 <div><small>기한 초과·지연 예상</small><b class="${due.length ? 'warn' : ''}">${due.length}건</b></div>
 <div><small>내가 검토할 변경</small><b class="gold">${review.length}건</b></div></div>
 <p class="note">내 프로젝트 업무(비공개 포함)와 현재 연결된 팀원의 공유 일정만 집계합니다. ${p.members.length - count ? '연결이 끊긴 팀원의 마지막 기록은 제외했습니다.' : ''}</p>`;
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
 <button data-disconnect="${m.id}">수신 해제</button>
 ${!m.device ? '<small>보관 기록 · 다시 받으려면 연결 관리에서 기기를 연결하세요.</small>' : ''}</div>
 ${m.state === 'offline' ? `<details><summary>마지막으로 받은 기록 · ${m.rows.length}건</summary>${m.rows.map((r) => `<p>${esc(r.title)} · ${dateStatus(r)} · ${esc(r.actual_end)}</p>`).join('')}</details>` : ''}</div>`
      )
      .join('') || '<p class="note">팀원이 공개한 프로젝트를 추가하면 공유 일정이 표시됩니다.</p>'
  );
}
function editor(p) {
  const ids = new Set(p?.rows.map((s) => s.id));
  const privateIds = new Set(p?.privateRows.map((r) => r.id));
  const cat = new Map(state.cats.map((c) => [c.id, c.name]));
  return `<form id="project-editor">
 <div class="tools"><label>프로젝트 이름 · 공유 시 상대에게 표시<input required maxlength="50" name="title" value="${esc(p?.name)}"></label>
 <label>공유할 내 표시 이름<input required maxlength="50" name="alias" value="${esc(p?.alias)}"></label></div>
 <p>내 업무마다 비공개 또는 공유 대상을 고르세요. 공유 대상은 기기를 지정한 뒤에만 공개됩니다. 업무명, 계획일, 예상일, 상태가 공유됩니다.</p>
 <p class="note">일정·리포트 공유를 켠 기기에는 업무 설명과 실제 수행일도 보입니다. 새 일정은 직접 선택해야 합니다.</p>
 <div class="net-pick">${
   state.rows
     .map(
       (t) => `<div class="task-scope"><span>${esc(cat.get(t.category_id))} · ${esc(t.title)}</span>
 <label><input type="checkbox" name="private" value="${t.id}" ${privateIds.has(t.id) ? 'checked' : ''}>비공개</label>
 <label><input type="checkbox" name="items" value="${t.id}" ${ids.has(t.id) ? 'checked' : ''}>공유 대상</label></div>`
     )
     .join('') || '<a href="/">플래너에서 내 업무 추가</a>'
 }</div>
 <div class="tools"><button class="main">${p ? '선택 저장' : '프로젝트 만들기'}</button>${p ? '<button type="button" id="remove-project">프로젝트 삭제</button>' : ''}</div></form>`;
}
function approval(g) {
  const granted = g.companyUntil > Date.now();
  return `<button data-company="${g.id}">${granted ? '보관 승인 취소' : '회사 보관 승인'}</button>${granted ? '<small>' + esc(new Date(g.companyUntil).toLocaleTimeString('ko-KR')) + '까지 승인됨</small>' : ''}`;
}
function approvalHandlers(p) {
  for (const g of p.grants)
    listen('[data-company="' + g.id + '"]', 'click', async () => {
      const action = g.companyUntil > Date.now() ? 'revoke' : 'review';
      if (action === 'revoke') {
        await post('company-consent', { id: g.id, action });
      } else {
        const missing = await api(root + '/' + p.id + '/originals');
        if (missing.length) {
          const panel = document.createElement('div');
          const button = $('[data-company="' + g.id + '"]');
          button.closest('section').querySelector('.company-missing')?.remove();
          panel.className = 'company-missing';
          button.parentNode.after(panel);
          const { originals } = await import('/planner/originals.js');
          originals(panel, p.id, missing, () => state.reload());
          return;
        }
        const r = await post('company-consent', { id: g.id, action });
        if (
          !confirm(
            `「${r.project}」의 내 자료를 ${r.device} 기기에 회사 보관용으로 제공할까요?\n\n일정 ${r.schedules}건(비공개 ${r.privateCount}건 포함), 리포트 ${r.reports}건, 첨부 ${r.attachments}개, 링크 ${r.links}건과 댓글·결정 사유·이력·스프린트·업무 요청이 포함됩니다.\n공유 제외 리포트와 숨긴 링크도 포함됩니다. 다른 프로젝트와 다른 팀원의 자료는 제외됩니다.\n\n지금 검토한 자료만 30분간 받을 수 있습니다. 이미 저장한 사본은 회수할 수 없습니다.`
          )
        )
          return;
        await post('company-consent', { id: g.id, action: 'approve', proof: r.proof });
      }
      await state.reload();
    });
}
let timer;
export function stopProjects() {
  clearInterval(timer);
}
export function projects() {
  stopProjects();
  const { projects: all, devices } = state.network;
  let p = all.find((r) => r.id === chosen()) || all[0];
  function draw() {
    stopProjects();
    view.innerHTML = `<div class="tools"><select aria-label="연결 프로젝트" id="project-choice">${opts([...all.map((r) => [r.id, r.name + (r.frozenAt ? ' · 동결' : '')]), ['', '＋ 새 프로젝트']], p?.id || '')}</select>
 ${p?.frozenAt ? '<a href="/">동결 기록 열기 →</a>' : p ? '<a href="/">홈에서 보기 →</a><button id="update-links">지금 동기화</button><button id="goto-share">공유 설정</button><a href="#dashboard" id="analyze">분석 보기 →</a>' : ''}</div>`;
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
          '<p>처음에는 나만 볼 수 있습니다. 팀원이 공개한 업무만 받으려면 업무 선택 없이 프로젝트를 만드세요. <a href="#devices">연결 관리 →</a></p>' +
            editor(null)
        )
      );
      setupEditor(null);
      return;
    }
    select(p.id);
    const id = p.id;
    if (p.frozenAt) {
      view.insertAdjacentHTML(
        'beforeend',
        box(
          p.name,
          summary(p) +
            '<p>동결한 시점의 내용이 유지됩니다. 기존 공유는 언제든 중지할 수 있습니다.</p>' +
            p.grants
              .map(
                (g) =>
                  `<p>${esc(g.label)} ${approval(g)} <button data-stop="${g.id}">공유 중지</button></p>`
              )
              .join('')
        )
      );
      approvalHandlers(p);
      for (const b of view.querySelectorAll('[data-stop]'))
        listen('[data-stop="' + b.dataset.stop + '"]', 'click', async () => {
          if (confirm('이 기기에 대한 공유를 중지할까요?')) {
            await post('stop', { id: b.dataset.stop });
            await state.reload();
          }
        });
      return;
    }
    const approved = devices.filter((d) => d.state === 'approved');
    const target = approved.filter((d) => !p.grants.some((g) => g.device === d.id));
    const person = (d) => d.label + ' · ' + d.number;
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
          `<div id="received-options"></div>
 <small>홈에서 이 프로젝트를 선택해 팀원 리포트와 첨부를 확인하세요. 받은 업무는 다른 사람에게 전달되지 않습니다.</small><div id="net-people"></div>`
        ) +
        box(
          '내 현황 공유하기',
          `<div class="pair">공유 대상 업무 ${p.rows.length}건 · 공유 중인 기기 ${p.grants.length}대 <a href="#devices">연결 관리 →</a></div>
 <p class="note">일정·리포트 공유 시 선택한 업무의 상세 내용과 이 프로젝트의 기존·새 리포트, 업로드 첨부, 댓글, 스프린트 리뷰를 볼 수 있습니다. 비공개 업무에 연결한 리포트와 공유 제외 자료는 공개되지 않습니다.</p><p class="note">종료 시에는 회사 보관 담당 기기에 별도로 승인하세요. 해당 프로젝트의 내 전체 기록과 첨부를 30분간 받을 수 있습니다.</p>
 ${!approved.length ? '<a href="#devices">먼저 기기를 연결하세요.</a>' : target.length ? `<form id="share" class="tools"><label>공유할 기기<select required name="device">${opts([['', '기기 선택'], ...target.map((d) => [d.id, person(d)])])}</select></label><label><input name="collaboration" type="checkbox" checked>일정 상세·리포트 공유</label><button>공유 시작</button></form>` : ''}
 ${p.grants.map((g) => `<p class="pair">${esc(person(approved.find((d) => d.id === g.device)))} · ${esc(g.title)} · ${g.collaboration ? '일정·리포트 공유 중' : '일정 요약만 공유 중'} <button data-collaboration="${g.id}">${g.collaboration ? '일정 요약만 공유' : '리포트 공유 켜기'}</button> ${approval(g)} <button data-stop="${g.id}">공유 중지</button></p>`).join('')}`
        ) +
        '</div>' +
        box('내 업무 선택과 공개 범위', editor(p))
    );
    approvalHandlers(p);
    $('#goto-share').onclick = () => $('#received-options').scrollIntoView({ block: 'center' });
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
    function offers(network) {
      const choices = network.devices.flatMap((d) =>
        d.offers
          .filter((o) => !p.members.some((m) => m.uid === o.source && m.device === d.id))
          .map((o) => [d.id + '-' + o.source, person(d) + ' · ' + o.title])
      );
      const html = choices.length
        ? `<form id="receive" class="tools"><label>공개된 프로젝트<select name="source" required>${opts([['', '기기와 프로젝트 선택'], ...choices])}</select></label><button>현황 받기</button></form>`
        : '<p>새로 받을 프로젝트가 없습니다. <a href="#devices">연결 관리 →</a></p>';
      if ($('#received-options').dataset.options !== html) {
        $('#received-options').innerHTML = html;
        $('#received-options').dataset.options = html;
      }
    }
    offers(state.network);
    const scopeText =
      '업무 설명·실제 수행일과 이 프로젝트의 기존·새 리포트, 업로드 첨부, 댓글과 스프린트 리뷰를 공개합니다. 상대도 댓글을 쓸 수 있습니다. 팀원 공유 제외 리포트와 비공개 일정은 제외됩니다.';
    for (const g of p.grants) {
      listen('[data-collaboration="' + g.id + '"]', 'click', async () => {
        const enabled = !g.collaboration;
        const detail = enabled
          ? scopeText
          : '업무명, 상태, 계획일과 예상일만 공개합니다. 이미 받은 파일은 회수할 수 없습니다.';
        if (
          !confirm(
            `${p.name} · ${g.label} (${g.device.slice(0, 8)})\n${detail}\n공유 범위를 변경할까요?`
          )
        )
          return;
        await post('collaboration', { grant: g.id, enabled, rev: p.rev });
        await state.reload();
      });
    }
    if ($('#share'))
      listen('#share', 'submit', async (e) => {
        e.preventDefault();
        const device = new FormData(e.target).get('device');
        const collaboration = e.target.elements.collaboration.checked;
        const recipient = person(target.find((d) => d.id === device));
        if (
          !confirm(
            recipient +
              ' 기기에 ' +
              p.name +
              ' 프로젝트와 저장된 업무 ' +
              p.rows.length +
              '건을 공개할까요?\n' +
              (collaboration ? scopeText : '일정 요약만 공유합니다.')
          )
        )
          return;
        await post('share', { id, rev: p.rev, device, collaboration });
        await state.reload();
      });
    listen('#received-options', 'submit', async (e) => {
      e.preventDefault();
      const [device, uid] = new FormData(e.target).get('source').split('-');
      await post('receive', { id, device, uid });
      await state.reload();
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
      if (b && confirm('받은 기록과 이 팀원에 대한 업무 관계를 지울까요? 내 공유 설정은 유지됩니다.')) {
        await post('disconnect', { id: +b.dataset.disconnect });
        await state.reload();
      }
    });
    view.querySelectorAll('[data-stop]').forEach((b) =>
      listen('[data-stop="' + b.dataset.stop + '"]', 'click', async () => {
        if (confirm('이 기기에 대한 프로젝트 공유를 중지할까요?')) {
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
        const network = await api(root);
        const next = network.projects.find((x) => x.id === id);
        if (location.hash !== '#projects' || +$('#project-choice')?.value !== id) return;
        if (!next || next.rev !== p.rev) {
          msg('프로젝트 설정이 변경되었습니다. 새로고침하세요.');
          return;
        }
        offers(network);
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
  $('#project-editor').onchange = (e) => {
    const row = e.target.closest('.task-scope');
    if (row && e.target.checked)
      for (const c of row.querySelectorAll('input')) if (c !== e.target) c.checked = false;
  };
  listen('#project-editor', 'submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const ids = fd.getAll('items').map(Number);
    if (
      p?.grants.length &&
      !confirm('연결된 기기 ' + p.grants.length + '대에 선택한 업무 ' + ids.length + '건을 공개할까요?')
    )
      return;
    const r = await post('save', {
      id: p?.id,
      rev: p?.rev,
      title: fd.get('title'),
      alias: fd.get('alias'),
      privateIds: fd.getAll('private').map(Number),
      ids,
    });
    select(r.id);
    await state.reload();
    msg('프로젝트를 저장했습니다.');
  });
  if (p)
    listen('#remove-project', 'click', async () => {
      if (!confirm('이 프로젝트의 수신과 공유를 중지합니다. 내 원본 일정은 유지됩니다. 계속할까요?'))
        return;
      await post('remove', { id: p.id });
      await state.reload();
    });
}
