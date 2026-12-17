import { api, box, esc, view, table, msg, state } from './base.js';
// The admin form is replaced after each save. Keep a single outside-click handler.
document.addEventListener('click', (event) => {
  const picker = view.querySelector('.account-projects[open]');
  if (picker && !picker.contains(event.target)) picker.open = false;
});

function setupProjectPicker(picker) {
  if (!picker) return;
  const summary = picker.querySelector('summary');
  const caption = summary.querySelector('span');
  picker.ontoggle = () => {
    if (!picker.open) return;
    const bounds = summary.getBoundingClientRect();
    const below = innerHeight - bounds.bottom;
    picker.classList.toggle('above', below < 270 && bounds.top > below);
  };
  picker.onkeydown = (event) => {
    if (event.key !== 'Escape' || !picker.open) return;
    picker.open = false;
    summary.focus();
  };
  picker.onchange = () => {
    const names = Array.from(
      picker.querySelectorAll('input:checked'),
      (el) => el.labels[0].textContent
    );
    caption.textContent =
      names.length > 1
        ? names[0] + ' 외 ' + (names.length - 1) + '개'
        : names[0] || '공개할 프로젝트';
    summary.title = names.join(', ') || '공개할 프로젝트';
    summary.setAttribute(
      'aria-label',
      names.length ? '공개할 프로젝트, ' + summary.title : summary.title
    );
  };
}

export async function admin() {
  const { accounts, backups, trash, peers, autoUpdate } = await api('work/admin');
  const projects = state.network.projects.filter((p) => !p.frozenAt);
  const roles = { read: '열람', comment: '댓글', edit: '댓글 (기존 편집 계정)' };
  const backupType = (b) => {
    if (b.upgradeTo) return b.upgradeTo + ' 업데이트 전';
    if (b.purpose === 'pairing') return '내 컴퓨터 연결 전';
    if (b.purpose === 'conflict') return '충돌 해결 전';
    return b.purpose === 'manual' ? '수동' : '기존 백업';
  };
  const action = (code, id, label) =>
    `<button type="button" data-op="${code}" data-id="${esc(id)}">${label}</button>`;
  view.innerHTML =
    (typeof autoUpdate === 'boolean'
      ? box(
          '앱 자동 업데이트',
          `<p>앱 시작 시 GitHub에서 새 버전을 확인하고 서명을 검증한 뒤 설치합니다. 연결되지 않으면 설치된 버전으로 시작합니다.</p>
      <div class="tools"><strong>${autoUpdate ? '켜짐' : '꺼짐'}</strong>${action('updates', autoUpdate ? 'off' : 'on', autoUpdate ? '자동 업데이트 끄기' : '자동 업데이트 켜기')}</div>`
        )
      : '') +
    box(
      '통합 백업 · 서버 PC',
      `
 <p>일정 DB, 팀원 DB, 팀 설정, 공휴일과 업로드 파일을 함께 복사합니다. 백업 중에는 서버 작업이 잠시 대기합니다.</p>
 <div class="tools">${action('check', '', '무결성 검사')}${action('backup', '', '지금 백업')}${backups.pending ? action('cancel', '', '복원 예약 취소') : ''}</div>
 ${table(
   ['백업 시각', '구분', '파일', '복원'],
   backups.items.map(
     (b) =>
       `<tr><td>${esc(new Date(b.created).toLocaleString())}</td><td>${esc(backupType(b))}</td><td>${b.count}</td><td>${action('verify-backup', b.id, '백업 검사')} ${b.id === backups.pending ? '다음 시작 때 복원' : action('restore', b.id, '복원 예약')}</td></tr>`
   )
 )}`
    ) +
    box(
      '휴지통',
      table(
        ['유형', '이름', '삭제 시각 (UTC)', ''],
        trash.map(
          (t) =>
            `<tr><td>${esc(t.kind)}</td><td>${esc(t.label)}</td><td>${esc(t.created)}</td><td>${action('recover', t.id, '복원')}</td></tr>`
        )
      )
    ) +
    box(
      '동기화',
      table(
        ['팀원', '상태', '마지막 성공', '상세', ''],
        peers.map(
          (r) =>
            `<tr><td>${esc(r.name)}</td><td>${esc(r.status)}</td><td>${esc(r.lastSuccessAt)}</td><td>${esc(r.lastError)}</td><td>${action('retry', r.name, '다시 시도')} ${r.status === 'conflict' ? action('accept', r.name, '변경된 원본 수락') : ''}</td></tr>`
        )
      )
    ) +
    box(
      '원격 사용자 계정',
      `<p>접속 주소 · ${state.network.addresses.map((ip) => 'http://' + esc(ip) + ':' + (location.port || 80)).join(' · ') || '사설망 연결 확인'}</p>
 <p class="note">다른 기기에서 내 IP로 접속할 때 사용합니다. 선택한 프로젝트의 공개 자료만 열람·다운로드할 수 있습니다. 같은 계정명을 저장하면 비밀번호, 권한과 프로젝트 목록을 교체합니다. HTTP 연결이므로 신뢰하는 사설망에서만 사용하세요.</p>
 <form class="tools"><input name="name" placeholder="계정명" autocomplete="off" required>
 <input type="password" name="password" autocomplete="new-password" minlength="12" placeholder="비밀번호 12자 이상" required>
 <select name="role"><option value="comment">열람·다운로드·댓글</option><option value="read">열람·다운로드</option></select>
 ${
   projects.length
     ? `<details class="account-projects">
   <summary><span>공개할 프로젝트</span></summary>
   <div role="group" aria-label="공개할 프로젝트">${projects
     .map(
       (p) =>
         `<label><input type="checkbox" name="projects" value="${p.id}"><span>${esc(p.name)}</span></label>`
     )
     .join('')}</div>
 </details>`
     : '<button type="button" disabled>먼저 프로젝트를 만드세요</button>'
 }
 <button class="main">계정 저장</button></form>
 <div class="account-table">${table(
   ['계정', '권한', '공개 프로젝트', ''],
   accounts.map(
     (r) =>
       `<tr><td>${esc(r.name)}</td><td>${roles[r.role]}</td><td>${esc(
         projects
           .filter((p) => r.projects.includes(p.id))
           .map((p) => p.name)
           .join(', ') || '없음'
       )}</td><td>${action('revoke', r.name, '계정 삭제')}</td></tr>`
   )
 )}</div>`
    );
  setupProjectPicker(view.querySelector('.account-projects'));
  async function send(op, body) {
    try {
      await api('work/admin/' + op, body);
      await admin();
      const result = {
        check: 'DB 무결성 검사를 통과했습니다.',
        'verify-backup': '선택한 백업의 파일과 DB 무결성을 확인했습니다.',
        restore: '다음 앱 시작 때 복원합니다. 그전까지 예약을 취소할 수 있습니다.',
        cancel: '복원 예약을 취소했습니다.',
      };
      msg(result[op] || '요청을 처리했습니다.');
    } catch (e) {
      msg(e.message);
    }
    window.scrollTo(0, 0);
  }
  view.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    const data = new FormData(e.target);
    send('account', { ...Object.fromEntries(data), projects: data.getAll('projects').map(Number) });
  };
  view.querySelectorAll('[data-op]').forEach(
    (b) =>
      (b.onclick = async () => {
        const { op, id } = b.dataset;
        const warnings = {
          restore:
            '다음 서버 시작 때 선택한 백업으로 교체합니다. 이전 데이터는 별도 폴더에 보존됩니다. 복원 후 내 컴퓨터와 팀원은 다시 연결하고 원격 계정의 공개 프로젝트를 다시 지정해야 합니다. 예약할까요?',
          revoke: '이 계정을 삭제하고 세션을 종료할까요?',
          accept: '기존 캐시를 변경된 원본으로 교체할까요?',
        };
        if (warnings[op] && !confirm(warnings[op])) return;
        b.disabled = true;
        await send({ accept: 'retry', cancel: 'restore' }[op] || op, {
          id: op === 'cancel' ? null : id,
          name: id,
          accept: op === 'accept',
        });
        b.disabled = false;
      })
  );
}
