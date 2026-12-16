import { $, api, box, esc, listen, msg, opts, state, view } from './base.js';
const post = (route, data = {}) => api('work/projects/' + route, data);
let timer;
export function stopDevices() {
  clearInterval(timer);
}
const displayName =
  '<label>상대에게 보일 내 이름<input name="name" required maxlength="50" placeholder="예) 김민수 · 맥 미니"></label>';
function list(network) {
  const requests = network.devices.filter((d) => d.state !== 'approved');
  const approved = network.devices.filter((d) => d.state === 'approved');
  const warning =
    !network.listening && network.devices.length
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
      p.grants.filter((g) => g.device === d.id).map((g) => g.title)
    );
    return `<div class="net-edge"><div class="pair"><strong>${esc(d.label)}</strong><span class="${d.online ? 'ok' : 'gold'}">${stateText}</span>
 <small>${esc(d.ip)}</small><span>확인 번호 <b>${esc(d.number)}</b></span>
 ${incoming ? `<button class="main" data-approve="${d.id}">번호 확인 후 승인</button>` : ''}
 <button data-forget="${d.id}">${approved ? '연결 해제' : incoming ? '거절' : '요청 취소'}</button></div>
 ${
   approved
     ? `<p>소속 프로젝트 · ${esc(memberships.join(', ') || '없음')}</p><p class="note">내가 공유 중인 프로젝트 · ${esc(shared.join(', ') || '없음')}</p>
 <p class="note"><a href="/">홈에서 프로젝트 공유·수락하기 →</a> · 온라인 상태만으로는 업무가 공개되지 않습니다.</p>
 <p>상대가 공개한 프로젝트 · ${esc(d.online ? d.offers.map((o) => o.title).join(', ') || '없음' : '연결 후 확인')}</p>`
     : ''
 }</div>`;
  };
  return (
    warning +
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
    `<p>두 기기 중 한쪽에서만 코드를 발급하세요. 상대가 요청하고 내가 승인하면 서로 연결됩니다. 프로젝트에 초대하면 해당 프로젝트의 기존 일정과 새 일정이 공유됩니다.</p>
 <div id="device-list"></div><div class="split">` +
    box(
      '일회용 코드 발급',
      `<form class="tools" id="issue">${displayName}<label>내 사설망 주소<select name="ip">${opts(addresses.map((ip) => [ip, ip]))}</select></label>
 <button class="main" ${addresses.length ? '' : 'disabled'}>코드 발급</button></form>
 <small>${addresses.length ? '코드는 10분 동안 한 번만 쓸 수 있습니다. 재발급하면 이전 코드는 만료됩니다.' : '사설망에 연결한 뒤 새로고침하세요.'}</small>
 <div id="grant-code"></div><div id="expiry"></div>`
    ) +
    box(
      '받은 코드로 연결',
      `<form id="join" class="tools">${displayName}<label>받은 연결 코드<input name="code" type="password" autocomplete="off" required placeholder="AL2:…"></label><button class="main">연결 요청</button></form>
 <small>같은 사설망에서 두 앱을 켜고 양쪽 TCP 3177 통신을 허용하세요. 구버전 AL1 코드는 사용할 수 없습니다.</small>`
    ) +
    '</div>';
  const panel = $('#device-list');
  let last,
    issued,
    seq = 0;
  function draw(network) {
    if (panel !== $('#device-list')) return;
    const html = list(network);
    if (last !== html) {
      panel.innerHTML = html;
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
  listen('#issue', 'submit', async (e) => {
    e.preventDefault();
    const { code, expires } = await post('invite', Object.fromEntries(new FormData(e.target)));
    if (panel !== $('#device-list')) return;
    ++seq;
    issued = expires;
    $('#grant-code').innerHTML =
      '<p>지금 복사해서 상대에게 직접 전달하세요.</p><div class="tools"><input readonly aria-label="발급된 코드"><button>복사</button></div>';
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
    await post('join', Object.fromEntries(new FormData(e.target)));
    e.target.reset();
    await update();
    msg('상대방에게 확인 번호를 알려주세요.');
  });
  listen('#device-list', 'click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const { approve, forget } = btn.dataset;
    if (approve) {
      if (!confirm('상대와 확인 번호가 일치하나요? 승인하면 두 기기가 연결됩니다.')) return;
      await post('approve', { id: approve });
    } else if (forget) {
      if (
        !confirm(
          '이 기기와 연결된 모든 프로젝트의 공유를 중지할까요? 한 프로젝트에서만 제외하려면 프로젝트 → 구성원 관리에서 변경하세요. 기존 명단과 수신 기록은 남습니다.'
        )
      )
        return;
      const result = await post('forget', { id: forget });
      if (result.offline)
        msg('이 기기에서 연결을 해제했습니다. 상대에게는 해제 사실이 전달되지 않았습니다.');
    } else if (btn.id === 'poll-devices') await post('poll');
    await update();
  });
}
