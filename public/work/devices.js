import { $, api, box, esc, listen, msg, opts, state, view } from './base.js';
const post = (route, data = {}) => api('work/projects/' + route, data);
let timer;
export function stopDevices() {
  clearInterval(timer);
}
const displayName =
  '<label>상대에게 보일 내 이름<input name="name" required maxlength="50" placeholder="예) 김민수 · 맥 미니"></label>';
function machineLabel(machine) {
  const { hostname, os, ip, id } = machine;
  return `<span class="machine-details"><strong>${esc(hostname || '기기 정보 대기 중')}</strong>
    ${os ? '<span>' + esc(os) + '</span>' : ''}<span>${esc(ip || '연결 IP 확인 중')}</span><small>ID ${esc(id)}</small></span>`;
}
const syncLabels = {
  matched: '자료 일치',
  transferring: '동기화 중',
  pending: '상대 PC 반영 대기',
  checking: '일치 여부 확인 중',
  offline: '연결 대기 중',
  conflict: '선택 필요',
  error: '동기화 보류',
  incoming: '받은 요청',
  waiting: '발급 PC 승인 대기',
};
const localTime = (at) => esc(new Date(at).toLocaleString('ko-KR'));
function comparison(group, d) {
  if (!d.conflicts?.length) return '';
  const machine = { local: group.computer, remote: d.computer };
  return `<form class="personal-conflicts" data-device="${d.id}">
    <p>서로 다른 자료 ${d.conflicts.length}건을 확인하세요. 각 항목에서 유지할 쪽을 선택하면 이 PC에 백업한 뒤 동기화합니다.</p>
    ${d.conflicts.some((c) => c.entry) ? '<p class="note">리포트는 서로 다르게 수정한 기록만 선택하세요. 별도로 추가한 기록은 양쪽 모두 남습니다.</p>' : ''}
    ${d.conflicts
      .map(
        (c) => `<fieldset>
      <legend>${esc(c.title)}${c.context ? ' · ' + esc(c.context) : ''}</legend>
      <div class="conflict-options">${c.options
        .map((o) => {
          const side = o.value;
          const pc = machine[side];
          return `<div>
          <strong>${side === 'local' ? '이 PC' : '상대 PC'} · ${esc(pc.hostname || pc.id)}</strong>
          <dl>${c.fields.map((field) => `<dt>${esc(field.label)}</dt><dd>${esc(field[side])}</dd>`).join('')}</dl>
          <label class="personal-toggle"><input required type="radio" name="${esc(c.token)}" value="${esc(side)}">${esc(o.label)}</label>
        </div>`;
        })
        .join('')}</div>
    </fieldset>`
      )
      .join('')}
    <button type="button" class="main" data-resolve="${d.id}">선택한 내용으로 동기화</button>
  </form>`;
}
function personalList(group) {
  if (!group?.devices?.length) return '';
  const linked = group.devices.filter((d) => d.state === 'approved');
  return box(
    '내 컴퓨터' + (group.name ? ' · ' + group.name : ''),
    `<div class="pair"><span class="ok">이 PC</span>${machineLabel(group.computer)}
      <button id="poll-personal">지금 동기화</button>
      ${linked.length > 1 ? `<button data-personal data-leave data-forget="${linked[0].id}">이 PC 분리</button>` : ''}</div>` +
      group.devices
        .map((d) => {
          const incoming = d.state === 'incoming',
            approved = d.state === 'approved';
          return `<div class="net-edge"><div class="pair">${machineLabel(d.computer)}
      <strong class="sync-state ${d.syncState === 'matched' ? 'ok' : 'gold'}">${esc(syncLabels[d.syncState])}${d.syncState === 'transferring' ? ' ' + d.percent + '%' : ''}</strong>
      <span>확인 번호 <b>${esc(d.number)}</b></span>
      ${incoming ? `<button class="main" data-personal data-approve="${d.id}">내 컴퓨터 승인</button>` : ''}
      <button data-personal data-forget="${d.id}" ${approved ? '' : 'data-cancel'}>${approved ? '연결 해제' : incoming ? '거절' : '요청 취소'}</button></div>
      ${d.matchedAt ? `<small>마지막 일치 확인 · ${localTime(d.matchedAt)}</small>` : ''}
      ${d.repaired ? `<p class="note">첨부파일 ${d.repaired}개 복구 · ${localTime(d.repairedAt)}</p>` : ''}
      ${d.syncState === 'error' ? `<p class="warn">${esc(d.error)}</p>` : ''}
      ${comparison(group, d)}</div>`;
        })
        .join('')
  );
}
function list(network) {
  const requests = network.devices.filter((d) => d.state !== 'approved');
  const approved = network.devices.filter((d) => d.state === 'approved');
  const warning =
    !network.listening && (network.devices.length || network.personal?.devices.length)
      ? '<p class="warn">연결 포트 3177을 확인하세요. 수신이 중단됐습니다.</p>'
      : '';
  const row = (d) => {
    const approved = d.state === 'approved',
      incoming = d.state === 'incoming';
    const stateText = approved
      ? d.online
        ? '온라인'
        : '오프라인'
      : incoming
        ? '받은 요청'
        : '상대 승인 대기';
    const memberships = state.network.projects
      .filter((p) => p.roster?.some((r) => r.device === d.id))
      .map((p) => p.name);
    const shared = state.network.projects.flatMap((p) =>
      p.grants.filter((g) => g.device === d.id && !g.paused).map((g) => g.title)
    );
    return `<div class="net-edge"><div class="pair"><strong>${esc(d.label)}</strong><span class="${d.online ? 'ok' : 'gold'}">${stateText}</span>
 <small>${esc(d.ip)}</small><span>확인 번호 <b>${esc(d.number)}</b></span>
 ${incoming ? `<button class="main" data-approve="${d.id}">번호 확인 후 승인</button>` : ''}
 <button data-forget="${d.id}">${approved ? '연결 해제' : incoming ? '거절' : '요청 취소'}</button></div>
 ${
   approved
     ? `<p>소속 프로젝트 · ${esc(memberships.join(', ') || '없음')}</p><p class="note">내가 공유 중인 프로젝트 · ${esc(shared.join(', ') || '없음')}</p>
 <p class="note"><a href="/">홈에서 프로젝트 공유·수락하기 →</a> · 온라인 상태만으로는 업무가 공개되지 않습니다.</p>
 <p>상대가 공유하거나 초대한 프로젝트 · ${esc(d.online ? d.offers.map((o) => o.title).join(', ') || '없음' : '연결 후 확인')}</p>`
     : ''
 }</div>`;
  };
  return (
    warning +
    personalList(network.personal) +
    (requests.length
      ? box(
          '연결 요청',
          '<p>상대와 직접 확인 번호를 대조하세요. 이름이 같아도 번호가 다르면 거절하세요.</p>' +
            requests.map(row).join('')
        )
      : '') +
    box(
      '연결된 기기 · ' + approved.length,
      `<div class="pair"><a href="#projects">프로젝트 구성원 관리 →</a><button id="poll-devices">지금 동기화</button></div>` +
        (approved.map(row).join('') || '<p class="note">아직 연결된 기기가 없습니다.</p>')
    )
  );
}
export function devices() {
  stopDevices();
  const { addresses } = state.network;
  view.innerHTML =
    `<p>두 기기 중 한쪽에서만 코드를 발급하세요. 상대가 요청하고 내가 승인하면 서로 연결됩니다. 기기 연결만으로는 업무가 공개되지 않습니다. 프로젝트를 선택하고 팀 초대를 수락하면 그 프로젝트의 자료를 주고받습니다.</p>
 <div id="device-list"></div><div class="split" id="device-actions">` +
    box(
      '일회용 코드 발급',
      `<form class="tools" id="issue">${displayName}<label>내 사설망 주소<select name="ip">${opts(addresses.map((ip) => [ip, ip]))}</select></label>
 <div class="pair personal-issue">
 <label class="personal-toggle"><input type="checkbox" name="personal" id="personal-mode">1인 다수 컴퓨터 사용</label>
 <button class="main" ${addresses.length ? '' : 'disabled'}>코드 발급</button></div></form>
 <dialog id="personal-warning" aria-labelledby="personal-title" aria-describedby="personal-detail">
  <h2 id="personal-title">1인 다수 컴퓨터 사용</h2>
  <p id="personal-detail">한 사람이 여러 컴퓨터를 사용하는 경우에만 체크하세요. 다른 사람의 컴퓨터를 연결하면 두 사람의 업무 자료가 섞이고, 비공개 자료까지 상대방에게 보일 수 있습니다.</p>
  <p>내 컴퓨터끼리 컴퓨터 이름, OS, 사설 IP와 기기 ID를 확인할 수 있습니다.</p>
  <p>본인 소유의 컴퓨터 한 대마다 새 코드를 발급하세요. 컴퓨터가 3대라면 코드가 2개 필요합니다.</p>
  <form method="dialog" class="pair"><button value="cancel" autofocus>취소</button><button class="main" value="ok">확인</button></form>
 </dialog>
 <small>${addresses.length ? '코드는 10분 동안 한 번만 쓸 수 있습니다. 재발급하면 이전 코드는 만료됩니다.' : '사설망에 연결한 뒤 새로고침하세요.'}</small>
 <div id="grant-code"></div><div id="expiry"></div>`
    ) +
    box(
      '받은 코드로 연결',
      `<form id="join" class="tools">${displayName}<label>받은 연결 코드<input name="code" type="password" autocomplete="off" required placeholder="AL2:… 또는 ALM1:…"></label><button class="main">연결 요청</button></form>
 <p id="personal-join" hidden>내 컴퓨터 전용 코드입니다. 기존 그룹이 있으면 그 이름을 유지하고, 처음 연결할 때는 발급한 PC의 이름을 사용합니다.</p>
 <small>같은 사설망에서 두 앱을 켜고 양쪽 TCP 3177 통신을 허용하세요. 구버전 AL1 코드는 사용할 수 없습니다.</small>`
    ) +
    '</div>';
  const panel = $('#device-list');
  let last,
    issued,
    seq = 0;
  function draw(network) {
    if (panel !== $('#device-list')) return;
    state.network.personal = network.personal;
    for (const name of panel.parentNode.querySelectorAll('#issue [name=name],#join [name=name]')) {
      const useGroup = name.form.id === 'issue' && $('#personal-mode').checked;
      const owner = useGroup ? network.personal?.savedName : network.personal?.name;
      if (owner) name.value = owner;
      name.readOnly = !!owner;
    }
    const html = list(network);
    if (last !== html) {
      const chosen = Array.from(panel.querySelectorAll('input:checked'), (input) => [
        input.form.dataset.device,
        input.name,
        input.value,
      ]);
      panel.innerHTML = html;
      for (const input of panel.querySelectorAll('.personal-conflicts input')) {
        input.checked = chosen.some(
          ([device, name, value]) =>
            device === input.form.dataset.device && name === input.name && value === input.value
        );
      }
      last = html;
    }
    if (issued !== network.expires) $('#grant-code').replaceChildren();
    $('#expiry').innerHTML = network.expires
      ? `<p class="pair">${esc(new Date(network.expires).toLocaleTimeString('ko-KR'))}까지 유효 <button>코드 취소</button></p>`
      : '';
  }
  draw(state.network);
  async function update() {
    const id = ++seq;
    const data = await api('work/projects/devices');
    if (seq === id) draw(data);
  }
  timer = setInterval(() => {
    if (!document.hidden) update().catch(() => msg('연결 상태를 확인할 수 없습니다.'));
  }, 2000);
  const mode = $('#personal-mode'),
    warning = $('#personal-warning');
  const issueName = $('#issue [name=name]');
  const joinName = $('#join [name=name]'),
    joinCode = $('#join [name=code]');
  let acknowledged = false;
  mode.checked = false;
  function applyMode() {
    mode.checked = acknowledged;
    $('#issue button').textContent = acknowledged ? '내 컴퓨터용 코드 발급' : '코드 발급';
    const owner = acknowledged ? state.network.personal?.savedName : state.network.personal?.name;
    if (owner) issueName.value = owner;
    issueName.readOnly = !!owner;
  }
  mode.onchange = () => {
    acknowledged = false;
    if (!mode.checked) return applyMode();
    warning.returnValue = 'cancel';
    warning.showModal();
  };
  warning.onclose = () => {
    acknowledged = warning.returnValue === 'ok';
    applyMode();
  };
  function receivingPersonal() {
    const personal = joinCode.value.trim().startsWith('ALM1:');
    joinName.disabled = personal;
    joinName.required = !personal;
    joinName.closest('label').hidden = personal;
    $('#personal-join').hidden = !personal;
    return personal;
  }
  joinCode.addEventListener('input', receivingPersonal);
  receivingPersonal();
  listen('#issue', 'submit', async (e) => {
    e.preventDefault();
    if (warning.open || mode.checked !== acknowledged) return;
    const personal = mode.checked;
    const { code, expires } = await post('invite', {
      ...Object.fromEntries(new FormData(e.target)),
      personal,
    });
    if (panel !== $('#device-list')) return;
    ++seq;
    issued = expires;
    $('#grant-code').innerHTML =
      (personal
        ? '<strong class="warn">내 컴퓨터 전용 · ALM1</strong><p>내 다른 컴퓨터 한 대에서만 사용하세요.</p>'
        : '<strong>팀원 연결용 · AL2</strong><p>지금 복사해서 상대에게 직접 전달하세요.</p>') +
      '<div class="tools"><input readonly aria-label="발급된 코드"><button>복사</button></div>';
    const field = $('#grant-code input');
    const feedback = $('#grant-code p');
    feedback.setAttribute('role', 'status');
    field.value = code;
    field.onclick = () => field.select();
    listen('#grant-code button', 'click', async () => {
      const copied = await copyPlannerText(code, field);
      if (!field.isConnected) return;
      feedback.textContent = copied
        ? '연결 코드를 복사했습니다.'
        : '자동 복사가 차단됐습니다. 선택된 코드를 Ctrl+C 또는 우클릭 → 복사로 복사하세요.';
    });
    await update();
  });
  listen('#expiry', 'click', async (e) => {
    if (e.target.closest('button')) {
      await post('cancel');
      await update();
    }
  });
  listen('#join', 'submit', async (e) => {
    e.preventDefault();
    const personal = receivingPersonal();
    if (
      personal &&
      !confirm(
        '본인이 발급한 내 컴퓨터용 코드인가요? 요청할 때 이 PC의 컴퓨터 이름과 OS를 전달합니다. 승인 후 비공개 리포트와 첨부파일을 포함한 업무 자료가 내 컴퓨터 그룹 전체에 동기화됩니다. 같은 프로젝트의 자료는 기존 공유 대상에게도 보일 수 있습니다.'
      )
    )
      return;
    await post('join', Object.fromEntries(new FormData(e.target)));
    e.target.reset();
    receivingPersonal();
    await update();
    msg(
      personal
        ? '발급한 컴퓨터에서 확인 번호를 대조하고 승인하세요.'
        : '상대방에게 확인 번호를 알려주세요.'
    );
  });
  listen('#device-list', 'click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const { approve, forget, resolve } = btn.dataset;
    const personal = btn.hasAttribute('data-personal');
    if (resolve) {
      if (!btn.form.reportValidity()) return;
      const answers = Object.fromEntries(new FormData(btn.form));
      if (!confirm('선택한 내용을 다른 내 컴퓨터에도 적용할까요?')) return;
      await post('personal-resolve', { id: resolve, answers });
    } else if (approve) {
      if (
        !confirm(
          personal
            ? '두 컴퓨터의 확인 번호가 같고, 모두 본인만 사용하는 컴퓨터인가요? 승인하면 같은 이름으로 비공개 자료까지 내 컴퓨터 그룹 전체에 동기화합니다.'
            : '상대와 확인 번호가 일치하나요? 승인하면 두 기기가 연결됩니다.'
        )
      )
        return;
      await post('approve', { id: approve, personal });
    } else if (forget) {
      const leave = btn.hasAttribute('data-leave');
      if (
        !confirm(
          personal
            ? btn.hasAttribute('data-cancel')
              ? '이 연결 요청을 종료할까요?'
              : (leave ? '이 PC를' : '선택한 PC를') +
                ' 내 컴퓨터 그룹에서 분리할까요? 기존 자료와 동기화 이력은 각 PC에 남습니다. 다시 연결하려면 새 코드와 승인이 필요합니다.'
            : '이 기기와 연결된 모든 프로젝트의 공유를 중지할까요? 팀 탈퇴나 구성원 제외는 프로젝트 → 구성원 관리에서 별도로 진행하세요. 기존 명단과 수신 기록은 남습니다.'
        )
      )
        return;
      const result = await post('forget', { id: forget, leave });
      if (result.offline)
        msg('이 기기에서 연결을 해제했습니다. 상대에게는 해제 사실이 전달되지 않았습니다.');
    } else if (btn.id === 'poll-devices' || btn.id === 'poll-personal') await post('poll');
    await update();
  });
}
