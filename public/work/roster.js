import { $, api, box, esc, listen, opts, state, dateStatus } from './base.js';

const target = 'work/projects/';
const fullText =
  '공유 대상 일정의 설명과 실제 수행일, 기존·새 리포트, 업로드 첨부, 댓글과 스프린트 리뷰를 공개합니다. 비공개 업무와 공유 제외 리포트는 제외됩니다.';
const summaryText = '선택한 업무의 제목, 상태, 계획일과 예상일만 공개합니다.';
const person = (d) => d.label + ' · ' + d.number;
const scopeName = (g) => (g.collaboration ? '일정·리포트' : '일정 요약');
export function rosterBox(p) {
  return box(
    '프로젝트 구성원 · ' + (p.roster.length + 1) + '명',
    `
    <div class="pair"><span><strong>${esc(p.alias)}</strong> · 나 &nbsp; <small>공유 대상 업무 ${p.rows.length}건</small></span>
    <div class="pair"><a href="#devices">기기 연결 관리 →</a><button class="main" id="add-member">구성원 추가</button></div></div>
    <p class="note">이 프로젝트에 추가한 팀원만 표시합니다. 명단만 등록하면 자료는 공개되지 않습니다. 서로 보려면 내 자료 공유 범위를 고르고 상대 자료 수신에서 ‘서로 공유 요청’을 선택하세요.</p>
    <div id="member-invitations"></div>
    <form id="member-form" hidden>
      <div class="tools">
        <label>연결된 기기<select name="device" required></select></label>
        <label>내 자료 공유<select name="scope"></select></label>
        <label>상대 자료 수신<select name="source"></select></label>
        <button type="submit" class="main">적용</button><button type="button" id="cancel-member">취소</button>
      </div>
      <p id="member-explain" class="note" aria-live="polite"></p>
    </form>
    <div id="net-people"></div>
    <p class="note">회사 보관 승인은 별도입니다. 승인한 기기는 30분 동안 비공개 업무와 공유 제외 자료를 포함한 이 프로젝트의 전체 기록을 받을 수 있습니다.</p>`
  );
}

function row(p, r, d, approval) {
  const g = p.grants.find((g) => g.device === r.device);
  const feeds = p.members.filter((m) => m.person === r.id);
  const incoming = feeds
    .map((m) => {
      const title = d?.offers.find((o) => o.source === m.uid)?.title;
      const history =
        m.state === 'offline'
          ? `<details><summary>마지막 기록 · ${m.rows.length}건</summary>${m.rows.map((t) => `<p>${esc(t.title)} · ${dateStatus(t)} · ${esc(t.actual_end)}</p>`).join('')}</details>`
          : '';
      const name = esc(m.alias) + ' #' + m.id + (title ? ' · ' + esc(title) : '');
      return `<div><span class="${m.state === 'online' ? 'ok' : 'warn'}">${m.state === 'online' ? '수신 중' : m.state === 'withdrawn' ? '공유 종료' : '수신 끊김'}</span> ${name}
      <small>마지막 확인 ${esc(new Date(m.updated).toLocaleString('ko-KR'))}</small>
      <button data-disconnect="${m.id}">수신 해제</button>${history}</div>`;
    })
    .join('');
  return `<div class="roster-row" data-person="${r.id}">
    <div><strong>${esc(r.label)}</strong><small>${esc(d?.number || '기기 연결 해제')}</small>
      ${d ? `<span class="${d.online ? 'ok' : 'gold'}">${d.online ? '온라인' : '오프라인'}</span>` : ''}</div>
    <div><small>내 자료 공유</small>${
      g
        ? `<strong>${scopeName(g)}</strong>
      <div><button data-collaboration="${g.id}">${g.collaboration ? '일정 요약만 공유' : '리포트 공유 켜기'}</button>
      <button data-stop="${g.id}">공유 중지</button></div>`
        : '공유 안 함'
    }</div>
    <div><small>상대 자료 수신</small>${incoming || (r.pending ? '<span class="gold">상대 수락 대기</span> <button data-cancel-request>요청 취소</button>' : '수신 미설정')}</div>
    <div class="member-actions">${d ? '<button data-configure>공유·수신 설정</button>' : ''}
      ${g ? approval(g) : ''}<button data-remove-member>구성원 제외</button></div>
  </div>`;
}

export function setupRoster(p, approval, approve) {
  const form = $('#member-form'),
    { device, scope, source } = form.elements;
  const base = { id: p.id, rev: p.rev };
  const deviceById = (id) => devices.find((d) => d.id === id);
  const rosterMember = (id) => p.roster.find((r) => r.device === id);
  const currentGrant = () => p.grants.find((g) => g.device === device.value);
  const selectedOffer = () => deviceById(device.value)?.offers.find((o) => o.source === source.value);
  let devices = [],
    previous = '';
  const close = () => {
    form.hidden = true;
  };
  $('#cancel-member').onclick = close;
  async function save(route, body) {
    await api(target + route, body);
    await state.reload();
  }
  function describe() {
    const share = scope.value !== 'none',
      existing = currentGrant();
    const reply = selectedOffer()?.invite && share;
    const request = source.value === 'invite';
    const button = form.querySelector('[type=submit]');
    button.disabled =
      !device.value ||
      (!!existing && !source.value) ||
      (!!rosterMember(device.value) && !share && !source.value);
    button.textContent = reply
      ? '수락하고 서로 공유'
      : request
        ? '서로 공유 요청'
        : source.value
          ? share && !existing
            ? '공유하고 현황 받기'
            : '현황 받기'
          : share
            ? '공유 시작'
            : '명단에만 추가';
    const note = existing
      ? '내 공유 범위는 그대로 유지됩니다.'
      : !share
        ? '내 자료를 공개하지 않습니다.'
        : scope.value === 'full'
          ? fullText
          : summaryText;
    $('#member-explain').textContent =
      note +
      (request
        ? ' 상대가 수락하면 선택한 프로젝트의 자료를 자동으로 받습니다.'
        : reply
          ? ' 양쪽에 이 프로젝트 연결이 등록됩니다.'
          : '');
  }
  function sources() {
    const old = source.value,
      d = deviceById(device.value);
    const feeds = p.members.filter((m) => m.device === device.value);
    const choices = [['', feeds.length ? '기존 수신 유지' : '지금 받지 않음']];
    if (scope.value !== 'none' && !feeds.length && !rosterMember(device.value)?.pending)
      choices.push(['invite', '서로 공유 요청']);
    for (const o of d?.offers || []) {
      if (!feeds.some((m) => m.uid === o.source) || o.invite)
        choices.push([
          o.source,
          (o.invite ? '받은 요청 · ' : '') + o.title + ' · ' + o.source.slice(0, 6),
        ]);
    }
    source.innerHTML = opts(choices, old);
    describe();
  }
  function scopes() {
    const g = currentGrant();
    scope.innerHTML = opts(
      g
        ? [['keep', scopeName(g) + ' 유지']]
        : [
            ['none', '공유 안 함'],
            ['full', '일정 상세·리포트'],
            ['summary', '일정 요약'],
          ]
    );
    source.replaceChildren();
    sources();
  }
  function open(id, uid) {
    const available = devices.filter((d) => (id ? d.id === id : !rosterMember(d.id)));
    device.innerHTML = opts(
      [...(id ? [] : [['', '기기 선택']]), ...available.map((d) => [d.id, person(d)])],
      id
    );
    form.hidden = false;
    scopes();
    if (uid) {
      if (!currentGrant()) scope.value = 'full';
      sources();
      source.value = uid;
      describe();
    }
    form.scrollIntoView({ block: 'nearest' });
    device.focus();
  }
  device.onchange = scopes;
  scope.onchange = sources;
  source.onchange = describe;
  $('#add-member').onclick = () => open();
  listen('#member-invitations', 'click', async (e) => {
    const b = e.target.closest('[data-incoming]');
    if (b) open(b.dataset.incoming, b.dataset.uid);
  });
  listen('#member-form', 'submit', async (e) => {
    e.preventDefault();
    const d = deviceById(device.value),
      o = selectedOffer();
    const invite = source.value === 'invite';
    if (!d || (source.value && !invite && !o)) throw Error('기기와 상대 프로젝트를 다시 선택하세요.');
    const reply = scope.value !== 'none' ? o?.invite : undefined;
    if (
      (scope.value !== 'none' || o) &&
      !confirm(
        `「${p.name}」 · ${person(d)}\n내 자료 공유 · ${scope.selectedOptions[0].textContent}\n상대 자료 수신 · ${source.selectedOptions[0].textContent}\n\n${$('#member-explain').textContent}\n설정을 적용할까요?`
      )
    )
      return;
    await save('roster', {
      ...base,
      device: d.id,
      scope: scope.value,
      source: o?.source,
      invite,
      reply,
    });
  });
  listen('#net-people', 'click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const r = p.roster.find((r) => r.id === Number(b.closest('[data-person]').dataset.person));
    const g = p.grants.find((g) => g.device === r.device);
    const name =
      '「' +
      p.name +
      '」 · ' +
      r.label +
      ' · ' +
      (deviceById(r.device)?.number || '명단 #' + r.id) +
      '\n';
    if (b.hasAttribute('data-configure')) return open(r.device);
    if (b.hasAttribute('data-remove-member')) {
      if (
        confirm(
          name +
            '이 프로젝트에서 제외할까요? 내 공유와 보관 승인을 중지하고 이 팀원의 수신 기록과 업무 관계를 삭제합니다. 다른 프로젝트와 기기 연결은 유지됩니다.'
        )
      )
        await save('remove-member', { ...base, person: r.id });
    } else if (b.dataset.disconnect) {
      if (
        confirm(name + '이 수신 기록과 관련 업무 관계를 지울까요? 구성원과 내 공유 설정은 유지됩니다.')
      )
        await save('disconnect', { id: +b.dataset.disconnect });
    } else if (b.dataset.stop) {
      if (confirm(name + '내 자료 공유와 회사 보관 승인을 중지할까요? 구성원과 수신 기록은 유지됩니다.'))
        await save('stop', { id: g.id });
    } else if (b.hasAttribute('data-cancel-request')) {
      if (confirm(name + '상대 자료 수신 요청을 취소할까요? 내 자료 공유는 유지됩니다.'))
        await save('cancel-request', { ...base, device: r.device });
    } else if (b.dataset.collaboration) {
      const enabled = !g.collaboration;
      if (confirm(name + (enabled ? fullText : summaryText) + '\n공유 범위를 변경할까요?'))
        await save('collaboration', { grant: g.id, enabled, rev: p.rev });
    } else if (b.dataset.company) await approve(p, g);
  });
  return (next, network) => {
    const approved = network.devices.filter((d) => d.state === 'approved');
    const html =
      next.roster
        .map((r) =>
          row(
            next,
            r,
            approved.find((d) => d.id === r.device),
            approval
          )
        )
        .join('') || '<p class="net-edge">아직 나만 있는 프로젝트입니다.</p>';
    if (html !== previous && !$('#net-people .company-missing')) {
      $('#net-people').innerHTML = html;
      previous = html;
    }
    if (!form.hidden) return;
    devices = approved;
    $('#add-member').hidden = !devices.some((d) => !rosterMember(d.id));
    const incoming = devices.flatMap((d) =>
      d.offers
        .filter((o) => o.invite)
        .map(
          (o) =>
            `<div class="pair member-invite"><span style="overflow-wrap:anywhere">미배정 요청 · ${esc(person(d))} / ${esc(o.title)} → ${esc(p.name)}</span><button data-incoming="${d.id}" data-uid="${o.source}">이 프로젝트에 연결하기</button></div>`
        )
    );
    $('#member-invitations').innerHTML =
      incoming.join('') +
      (!devices.length
        ? '<p><a href="#devices">연결 관리에서 팀원 기기를 먼저 연결하세요.</a></p>'
        : '');
  };
}
