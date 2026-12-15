import { $, api, view, esc, state, box, opts, listen, msg, catOpts } from './base.js';
const root = 'work/connectors';
export async function connectors() {
  const { enabled, tasks } = await api(root);
  const button = (kind, action, label) =>
    `<button data-kind="${kind}" data-action="${action}" ${enabled[kind] ? '' : 'disabled'}>${label}</button>`;
  view.innerHTML =
    box(
      '연결 설정',
      `<div class="tools">${Object.entries(enabled)
        .map(
          ([k, v]) => `<span class="${v ? 'ok' : 'note'}">${esc(k)} · ${v ? '설정됨' : '미설정'}</span>`
        )
        .join('')}</div>
 <p class="note">설정은 서버의 환경 변수에서 읽습니다. 조회할 때 원본 서비스에 연결하며 SharePoint에는 이슈 키 또는 일정명이 전달됩니다. 로컬에 가져온 일정은 기존 팀 공유 설정을 따릅니다.</p>`
    ) +
    box(
      '일정 가져오기',
      `<div class="tools"><label>새 일정의 카테고리<select id="into">${catOpts()}</select></label>
 ${button('ics', 'pull', 'ICS 활성 스프린트 조회')}${button('outlook', 'pull', 'Outlook 31일 조회')}</div>
 <p class="note">이미 연결된 일정은 원래 카테고리에서 수정합니다. Outlook 시간 일정은 한국 날짜만 가져옵니다.</p>`
    ) +
    box(
      '일정 내보내기와 자료 연결',
      `<div class="tools"><label>내 일정<select id="outgoing">${opts(state.rows.map((t) => [t.id, t.title]))}</select></label>
 ${button('ics', 'push', 'ICS 제목·기한 검토')}${button('outlook', 'push', 'Outlook 종일 일정 검토')}${button('sharepoint', 'match', 'SharePoint 자료 찾기')}</div>`
    ) +
    box(
      'Teams 업무 요청',
      `<div class="tools"><label>기존 발신 요청<select id="request">${opts(tasks.map((t) => [t.id, t.recipient + ' · ' + t.body.slice(0, 70)]))}</select></label>
 ${button('teams', 'send', '전송 내용 검토')}</div>`
    ) +
    box('적용 전 검토', '<div id="review-list">조회한 항목이 여기에 표시됩니다.</div>');
  let epoch = 0;
  for (const b of view.querySelectorAll('[data-kind]')) {
    const { kind, action } = b.dataset;
    listen(`[data-kind="${kind}"][data-action="${action}"]`, 'click', async () => {
      const request = ++epoch,
        section = $('#review-list');
      section.textContent = '조회 중…';
      msg('');
      let list;
      try {
        list = await api(root + '/preview', {
          kind,
          action,
          id: +$(kind === 'teams' ? '#request' : '#outgoing').value,
          category: +$('#into').value,
        });
      } catch (e) {
        section.textContent = '조회 실패';
        throw e;
      }
      if (epoch !== request || !section.isConnected) return;
      section.innerHTML =
        list
          .map(
            (item, i) =>
              `<div><h3>${esc(item.label)}</h3><pre>${esc(item.details)}</pre><button id="confirm-${i}">이 항목 적용</button></div>`
          )
          .join('') || '일치하는 항목이 없습니다.';
      list.forEach((item, i) =>
        listen('#confirm-' + i, 'click', async () => {
          if (!confirm(item.label + '\n' + item.details + '\n적용할까요?')) return;
          const result = await api(root + '/apply', { ticket: item.ticket });
          await state.reload();
          msg(
            '적용을 완료했습니다.' + (result.conflicts ? ' 일정 충돌 ' + result.conflicts + '건' : '')
          );
        })
      );
      section.scrollIntoView();
    });
  }
}
