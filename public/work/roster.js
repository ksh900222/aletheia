import { $, api, box, esc, listen, opts, state, dateStatus } from './base.js';

const target = 'work/projects/';
const fullText =
  '프로젝트 전체 일정의 카테고리와 설명, 직접 선택한 공동작업 링크, 선후행 관계, 우선순위, 설명과 실제 수행일, 기존·새 리포트, 업로드 첨부, 댓글과 스프린트 리뷰를 공개합니다. 공유 제외 리포트는 제외됩니다.';
const summaryText = '프로젝트 전체 일정의 제목, 상태, 계획일과 예상일만 공개합니다.';
const person = (d) => d.label + ' · ' + d.number;
const scopeName = (g) => (g.collaboration ? '일정 상세·리포트' : '일정 요약');
const teamText =
  '팀원 누구나 초대와 제외가 가능합니다. 현재와 앞으로 초대를 수락할 팀원 모두와 이 프로젝트의 공유 자료를 주고받습니다. 다른 팀원에게 이미 설정한 개별 공유 범위는 유지됩니다. 직접 연결을 위해 팀원에게 표시 이름, 사설망 주소와 기기 공개키가 전달됩니다.';
const candidates = (p) =>
  p.roster.filter((r) => r.device && !r.participating && !r.pending && !r.declined && !r.stopped);
export function rosterBox(p) {
  return box(
    '프로젝트 구성원 · ' + (p.roster.length + 1) + '명',
    `
    <div class="pair"><span><strong>${esc(p.alias)}</strong> · 나 &nbsp; <small>프로젝트 일정 ${p.rows.length}건</small></span>
    <div class="pair"><a href="#devices">기기 연결 관리 →</a>
    ${p.team ? '<button id="leave-team">팀 탈퇴</button>' : ''}
    <button class="main" id="add-member">구성원 추가</button></div></div>
    <p class="note">팀원 누구나 초대하거나 제외할 수 있습니다. 초대를 수락하면 이 프로젝트의 팀원끼리 직접 연결됩니다.</p>
    <button type="button" id="share-roster" ${!candidates(p).length ? 'hidden' : ''}>기존 구성원 팀 초대 (${candidates(p).length}명)</button>
    <div id="member-help"></div>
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
    <p class="note">회사 보관 승인은 별도입니다. 승인한 기기는 30분 동안 공유 제외 자료를 포함한 이 프로젝트의 전체 기록을 받을 수 있습니다.</p>`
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
      return `<div><span class="${m.state === 'online' ? 'ok' : 'warn'}">${m.state === 'online' ? '수신 중 · 일정 ' + m.rows.length + '건' : m.state === 'withdrawn' ? '공유 종료' : '수신 끊김'}</span> ${name}
      <small>마지막 확인 ${esc(new Date(m.updated).toLocaleString('ko-KR'))}</small>
      <button data-disconnect="${m.id}">수신 해제</button>${history}</div>`;
    })
    .join('');
  return `<div class="roster-row" data-person="${r.id}">
    <div><strong>${esc(r.label)}</strong><small>${esc(d?.number || '기기 연결 해제')}</small>
      ${d ? `<span class="${d.online ? 'ok' : 'gold'}">${d.online ? '온라인' : '오프라인'}</span>` : ''}</div>
    <div><small>내 자료 공유</small>${
      g
        ? g.team === 'invited' && g.paused
          ? '팀 초대 중 · 수락 후 공유'
          : `<strong>${scopeName(g)}</strong>${g.paused ? ' · 팀 연결 대기' : g.team === 'peer' ? ' · 팀 자동 공유' : ' · 개별 공유'}
      <div><button data-collaboration="${g.id}">${g.collaboration ? '일정 요약만 공유' : '리포트 공유 켜기'}</button>
      <button data-stop="${g.id}">공유 중지</button></div>`
        : '공유 안 함'
    }</div>
    <div><small>상대 자료 수신</small>${incoming}${r.pending ? '<span class="gold">상대 수락 대기</span> <button data-cancel-request>요청 취소</button>' : r.declined ? '<span class="gold">상대가 거절함</span>' : incoming ? '' : '수신 미설정'}</div>
    <div class="member-actions">${d ? '<button data-configure>공유·수신 설정</button>' : ''}
      ${g && !g.paused ? approval(g) : ''}<button data-remove-member>${r.participating ? '팀에서 제외' : '구성원 제외'}</button></div>
  </div>`;
}

export function setupRoster(p, approval, approve) {
  const form = $('#member-form'),
    { device, scope, source } = form.elements;
  const base = { id: p.id, rev: p.rev };
  const deviceById = (id) => devices.find((d) => d.id === id);
  const rosterMember = (id) => p.roster.find((r) => r.device === id);
  const currentGrant = () => p.grants.find((g) => g.device === device.value);
  const selectedOffer = () =>
    deviceById(device.value)?.offers.find((o) => o.source === source.value);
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
  if (p.team)
    listen('#leave-team', 'click', async () => {
      if (
        confirm(
          '「' +
            p.name +
            '」 팀에서 탈퇴할까요? 이 프로젝트의 팀 자동 공유와 받은 팀 자료 연결이 종료됩니다. 내 원본과 개별 공유, 다른 프로젝트는 유지됩니다.'
        )
      )
        await save('leave-team', base);
    });
  listen('#share-roster', 'click', async () => {
    const names = candidates(p)
      .map((r) => r.label + ' · ' + (deviceById(r.device)?.number || ''))
      .join('\n');
    if (
      confirm(
        '「' +
          p.name +
          '」 기존 구성원 팀 초대\n' +
          names +
          '\n\n수락 후 팀 공유가 시작됩니다. 기존 개별 공개 범위는 유지하고, 공유를 중지한 사람과 거절·대기 중인 사람은 건너뜁니다.\n' +
          fullText +
          '\n' +
          teamText +
          '\n초대할까요?'
      )
    )
      await save('share-roster', base);
  });
  function teamSelected() {
    return source.value === 'team' || (!!selectedOffer()?.team && scope.value === 'full');
  }
  function describe() {
    const share = scope.value !== 'none',
      existing = currentGrant();
    const changing = existing && !!existing.collaboration !== (scope.value === 'full');
    const reply = selectedOffer()?.invite && share;
    const request = ['team', 'invite'].includes(source.value);
    const button = form.querySelector('[type=submit]');
    button.disabled =
      !device.value ||
      (!!existing && !changing && !source.value) ||
      (!!rosterMember(device.value) && !share && !source.value);
    button.textContent = teamSelected()
      ? request
        ? rosterMember(device.value)
          ? '팀 전체 공유 요청'
          : '추가하고 팀 초대'
        : '수락하고 팀 전체 공유'
      : reply
        ? '수락하고 서로 공유'
        : request
          ? '서로 공유 요청'
          : source.value
            ? share && !existing
              ? '공유하고 현황 받기'
              : '현황 받기'
            : existing
              ? '공유 설정 적용'
              : share
                ? '공유 시작'
                : '명단에만 추가';
    const note = teamSelected()
      ? (existing && !existing.collaboration ? summaryText : fullText) + ' ' + teamText
      : existing && !changing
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
  let manualSource;
  function sources() {
    const d = deviceById(device.value);
    const feeds = p.members.filter((m) => m.device === device.value);
    const pending = rosterMember(device.value)?.pending;
    const relation = currentGrant()?.team;
    const canInviteTeam =
      scope.value === 'full' && !relation && !pending && !rosterMember(device.value)?.participating;
    const choices = [];
    if (canInviteTeam) choices.push(['team', '팀 전체 공유 요청']);
    if (scope.value !== 'none' && !feeds.length && !pending)
      choices.push(['invite', '서로 공유 요청']);
    const status = pending
      ? relation === 'invited'
        ? '팀 전체 공유 요청 · 수락 대기'
        : '서로 공유 요청 · 수락 대기'
      : feeds.length
        ? relation
          ? '팀 전체 공유 유지'
          : '기존 수신 유지'
        : '지금 받지 않음';
    choices.push(['', status]);
    for (const o of d?.offers || []) {
      if (o.title === p.name && !o.invite && !feeds.some((m) => m.uid === o.source))
        choices.push([
          o.source,
          (o.team ? '팀 초대 · ' : o.invite ? '받은 요청 · ' : '') +
            o.title +
            ' · ' +
            o.source.slice(0, 6),
        ]);
    }
    // Preserve a deliberate choice while it remains valid for the same device.
    if (!choices.some(([value]) => value === manualSource)) manualSource = undefined;
    const preferred = canInviteTeam ? 'team' : '';
    source.innerHTML = opts(choices, manualSource ?? preferred);
    describe();
  }
  function scopes() {
    manualSource = undefined;
    const choices = [
      ['full', '일정 상세·리포트'],
      ['summary', '일정 요약'],
    ];
    if (!currentGrant()) choices.push(['none', '공유 안 함']);
    scope.innerHTML = opts(choices, 'full');
    sources();
  }
  function open(id) {
    const available = devices.filter((d) => (id ? d.id === id : !rosterMember(d.id)));
    device.innerHTML = opts(
      [...(id ? [] : [['', '기기 선택']]), ...available.map((d) => [d.id, person(d)])],
      id
    );
    form.hidden = false;
    scopes();
    form.scrollIntoView({ block: 'nearest' });
    device.focus();
  }
  device.onchange = scopes;
  scope.onchange = sources;
  source.onchange = () => {
    manualSource = source.value;
    describe();
  };
  $('#add-member').onclick = () => open();
  listen('#member-form', 'submit', async (e) => {
    e.preventDefault();
    const d = deviceById(device.value),
      o = selectedOffer();
    const invite = ['invite', 'team'].includes(source.value);
    if (!d || (source.value && !invite && !o))
      throw Error('기기와 상대 프로젝트를 다시 선택하세요.');
    const reply = scope.value !== 'none' ? o?.invite : undefined;
    if (
      (scope.value !== 'none' || o) &&
      !confirm(
        `「${p.name}」 · ${person(d)}\n내 자료 공유 · ${teamSelected() ? (currentGrant() ? scopeName(currentGrant()) : '일정 상세·리포트') : scope.selectedOptions[0].textContent}\n상대 자료 수신 · ${source.selectedOptions[0].textContent}\n\n${$('#member-explain').textContent}\n설정을 적용할까요?`
      )
    )
      return;
    await save('roster', {
      ...base,
      device: d.id,
      scope: scope.value,
      source: o?.source,
      invite,
      team: teamSelected(),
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
    const effect = r.participating ? '팀 참여는 유지됩니다. ' : '';
    if (b.hasAttribute('data-configure')) return open(r.device);
    if (b.hasAttribute('data-remove-member')) {
      if (
        confirm(
          name +
            (r.participating
              ? '이 프로젝트의 팀에서 제외할까요? 모든 팀원에게 전달되며 이 사람과의 팀 자동 공유가 종료됩니다. 기존 개별 공유와 다른 프로젝트는 유지됩니다.'
              : '이 프로젝트에서 제외할까요? 내 공유와 보관 승인을 중지하고 이 구성원의 수신 기록과 업무 관계를 삭제합니다. 다른 프로젝트와 기기 연결은 유지됩니다.')
        )
      )
        await save('remove-member', { ...base, person: r.id });
    } else if (b.dataset.disconnect) {
      if (
        confirm(
          name + effect + '이 수신 기록과 관련 업무 관계를 지울까요? 구성원 명단은 유지됩니다.'
        )
      )
        await save('disconnect', { id: +b.dataset.disconnect });
    } else if (b.dataset.stop) {
      if (
        confirm(
          name +
            effect +
            '내 자료 공유와 회사 보관 승인을 중지할까요? 구성원과 수신 기록은 유지됩니다.'
        )
      )
        await save('stop', { id: g.id });
    } else if (b.hasAttribute('data-cancel-request')) {
      if (confirm(name + '요청을 취소할까요? 기존 개별 공유는 유지됩니다.'))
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
    $('#member-help').innerHTML = !devices.length
      ? '<p><a href="#devices">연결 관리에서 팀원 기기를 먼저 연결하세요.</a></p>'
      : '';
  };
}

// Invitations belong to the offered project, even on an empty installation
// or while a different (possibly frozen) project is selected.
export function invitations(select) {
  const panel = $('#member-invitations');
  let incoming = [],
    previous;
  listen('#member-invitations', 'submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const { d, o, p } = incoming[Number(form.dataset.index)];
    if (e.submitter?.hasAttribute('data-decline')) {
      if (
        !confirm(
          person(d) +
            ' · ' +
            o.title +
            '\n이 공유 요청을 거절할까요? 기존 연결과 공유 설정은 유지됩니다.'
        )
      )
        return;
      await api(target + 'decline-invite', {
        device: d.id,
        source: o.source,
        reply: o.invite,
        title: o.title,
      });
      // Keep other invitations and unsaved project edits intact.
      form.remove();
      const peer = state.network.devices.find((item) => item.id === d.id);
      if (peer) peer.offers = peer.offers.filter((item) => item.invite !== o.invite);
      return;
    }
    const alias = p?.alias || form.elements.alias.value.trim();
    const scope = p?.grants.find((g) => g.device === d.id);
    const detail = !o.invite
      ? '내 공개 범위를 변경하지 않고 상대 자료만 받습니다.'
      : scope && !scope.collaboration
        ? summaryText
        : fullText;
    const message = [
      '「' + o.title + '」 · ' + person(d),
      p
        ? '같은 이름의 내 프로젝트에 참여합니다. 프로젝트 전체 일정 ' +
          p.rows.length +
          '건과 해당 리포트의 공개 범위를 확인하세요.'
        : '새 프로젝트를 만들고 참여합니다. 기존 프로젝트의 업무는 가져오지 않습니다.',
      detail,
      o.team ? teamText : '',
      '이 프로젝트에 참여할까요?',
    ];
    if (!confirm(message.filter(Boolean).join('\n\n'))) return;
    const { id } = await api(target + 'accept-invite', {
      id: p?.id,
      rev: p?.rev,
      device: d.id,
      source: o.source,
      reply: o.invite,
      title: o.title,
      alias,
    });
    select(id);
    await state.reload();
  });
  return (network) => {
    if (!panel.isConnected) return;
    const list = network.devices.flatMap((d) =>
      d.offers
        .filter(
          (o) =>
            o.invite ||
            !network.projects.some((x) =>
              x.members.some((m) => m.device === d.id && m.uid === o.source)
            )
        )
        .map((o) => ({ d, o, p: network.projects.find((x) => x.name === o.title) }))
    );
    const key = JSON.stringify(list.map(({ d, o, p }) => [d.id, o, p?.id, p?.rev]));
    if (previous === key) return;
    previous = key;
    incoming = list;
    panel.innerHTML = list
      .map(({ d, o, p }, i) => {
        const conflict = p?.frozenAt || (o.team && p?.team);
        return `<form data-index="${i}" class="tools member-invite">
    <div><b>${o.team ? '팀 초대' : o.invite ? '서로 공유 요청' : '받을 수 있는 프로젝트'} · ${esc(o.title)}</b><br><small>${esc(person(d))} · ${p ? '기존 프로젝트' : '새 프로젝트 생성'}</small></div>
    ${
      conflict
        ? '<span class="warn">같은 이름의 동결 프로젝트 또는 다른 팀이 있습니다. 기존 프로젝트를 확인하세요.</span>'
        : (p
            ? ''
            : `<label>내 표시 이름<input name="alias" required maxlength="50" value="${esc(network.projects[0]?.alias || '')}"></label>`) +
          `<button class="main" type="submit" ${o.invite ? 'data-incoming="' + d.id + '"' : 'data-receive'}>${o.invite ? '수락' : esc(o.title) + ' 현황 받기'}</button>`
    }
    ${o.invite ? '<button type="submit" formnovalidate data-decline>거절</button>' : ''}
    </form>`;
      })
      .join('');
  };
}
