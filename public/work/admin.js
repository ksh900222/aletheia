import { api, box, esc, view, table, msg } from './base.js';
export async function admin() {
  const { accounts, backups, trash, peers, autoUpdate } = await api('work/admin');
  const roles = { read: '열람', comment: '댓글', edit: '댓글 (기존 편집 계정)' };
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
       `<tr><td>${esc(new Date(b.created).toLocaleString())}</td><td>${b.upgradeTo ? esc(b.upgradeTo) + ' 업데이트 전' : '수동'}</td><td>${b.count}</td><td>${b.id === backups.pending ? '다음 시작 때 복원' : action('restore', b.id, '복원 예약')}</td></tr>`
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
      `<p class="note">기존 LAN 모드를 켰을 때만 사용합니다. 원격 계정은 열람 또는 댓글만 가능합니다. 같은 계정명을 저장하면 비밀번호와 역할이 변경됩니다. 신뢰하는 네트워크에서만 사용하세요.</p>
 <form class="tools"><input name="name" placeholder="계정명" autocomplete="off" required>
 <input type="password" name="password" autocomplete="new-password" minlength="12" placeholder="비밀번호 12자 이상" required>
 <select name="role"><option value="read">열람</option><option value="comment">댓글</option></select>
 <button class="main">계정 저장</button></form>
 ${table(
   ['계정', '권한', ''],
   accounts.map(
     (r) =>
       `<tr><td>${esc(r.name)}</td><td>${roles[r.role]}</td><td>${action('revoke', r.name, '계정 삭제')}</td></tr>`
   )
 )}`
    );
  async function send(op, body) {
    try {
      await api('work/admin/' + op, body);
      await admin();
      msg(op === 'check' ? 'DB 무결성 검사를 통과했습니다.' : '요청을 처리했습니다.');
    } catch (e) {
      msg(e.message);
    }
    window.scrollTo(0, 0);
  }
  view.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    send('account', Object.fromEntries(new FormData(e.target)));
  };
  view.querySelectorAll('[data-op]').forEach(
    (b) =>
      (b.onclick = async () => {
        const { op, id } = b.dataset;
        const warnings = {
          restore:
            '다음 서버 시작 때 선택한 백업으로 교체합니다. 이전 데이터는 별도 폴더에 보존됩니다. 예약할까요?',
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
