import { $, api, view, esc, state, box, opts, msg, listen, catOpts } from './base.js';
export async function assistant() {
  const { daily, weekly, model } = await api('work/assistant');
  const reports = await api('reports');
  view.innerHTML =
    box(
      '자동 업무 보고',
      `<div class="tools"><button id="daily">일일</button><button id="weekly">최근 7일</button><button id="send-summary">요약할 글로 사용</button><button id="copy">복사</button></div>
 <textarea id="brief" rows="10"></textarea><p class="note">열 때마다 갱신합니다. 지연 위험은 기한과 차단 상태, 같은 카테고리의 이전 실적으로 추정한 신호입니다.</p>`
    ) +
    box(
      '작성 도우미',
      `<div class="tools"><select id="mode"><option value="summary">요약</option><option value="qa">과거 기록 질문</option><option value="schedule">일정 추가·변경</option><option value="meeting">회의 할 일 추출</option></select>
 <select id="source"><option value="">리포트에서 가져오기</option>${opts(reports.map((r, i) => [i, r.report_date + ' · ' + r.body.slice(0, 45)]))}</select></div>
 <textarea id="input" rows="5" placeholder="다음 주 월요일부터 3일간 시제품 검토&#10;TODO: 내일 시험 결과 확인"></textarea>
 <div class="tools"><button class="main" id="run">분석</button><span><input type="checkbox" id="ai" ${model ? '' : 'disabled'}> ${model ? esc(model) + ' · 로컬 Ollama 사용' : '로컬 모델 미설정'}</span></div>
 <p class="note">기본 분석은 날짜 규칙, 핵심 문장과 기록 검색을 사용합니다. 모델을 켜면 입력문과 질문에 관련된 자료가 로컬 Ollama에 전달됩니다.</p><div id="output"></div>`
    );
  $('#brief').value = daily;
  $('#daily').onclick = () => ($('#brief').value = daily);
  $('#weekly').onclick = () => ($('#brief').value = weekly);
  $('#send-summary').onclick = () => {
    $('#input').value = $('#brief').value;
    $('#mode').value = 'summary';
    $('#input').focus();
  };
  listen('#copy', 'click', async () => {
    const field = $('#brief');
    const copied = await copyPlannerText(field.value, field);
    msg(copied ? '복사했습니다.' : '선택된 내용을 Ctrl+C 또는 우클릭 → 복사로 복사하세요.');
  });
  $('#source').onchange = (e) => {
    if (e.target.value !== '') $('#input').value = reports[+e.target.value].body;
  };
  listen('#run', 'click', async () => {
    msg('');
    $('#output').textContent = '분석 중…';
    let data;
    try {
      data = await api('work/assistant', {
        mode: $('#mode').value,
        text: $('#input').value,
        useModel: $('#ai').checked,
      });
    } catch (e) {
      $('#output').textContent = '';
      throw e;
    }
    if (!data.drafts) {
      $('#output').innerHTML = '<pre>' + esc(data.text) + '</pre>';
      return;
    }
    $('#output').innerHTML = data.drafts
      .map(
        (d, i) => `<form class="draft" id="draft-${i}">
   <div class="tools"><label>저장 방식<select name="target"><option value="">새 일정</option>${opts(state.rows.map((t) => [t.id, '변경 · ' + t.title]))}</select></label>
   <label>카테고리<select name="category" required>${catOpts()}</select></label><label>제목<input name="subject" required value="${esc(d.title)}"></label>
   <label>시작<input name="start" type="date" required value="${d.start}"></label><label>종료<input name="end" type="date" required value="${d.end}"></label><button>검토 후 저장</button></div>
   ${d.assumed ? '<p class="warn">입력에서 날짜를 찾지 못해 오늘로 표시했습니다.</p>' : ''}</form>`
      )
      .join('');
    data.drafts.forEach((d, i) => {
      const f = $('#draft-' + i),
        el = (k) => f.elements.namedItem(k);
      el('target').onchange = () => {
        const t = state.rows.find((t) => t.id === +el('target').value);
        el('subject').value = t?.title || d.title;
        if (t) el('category').value = t.category_id;
      };
      listen('#draft-' + i, 'submit', async (e) => {
        e.preventDefault();
        const id = +el('target').value;
        const body = {
          category_id: +el('category').value,
          title: el('subject').value,
          planned_start: el('start').value,
          planned_end: el('end').value,
        };
        let details = '';
        if (id) {
          body.history_version = state.rows.find((t) => t.id === id).history_version;
          const preview = await api('schedules/preview', { moves: [{ ...body, id }] });
          body.preview_version = preview.version;
          details =
            '\n' +
            preview.changes.map((r) => r.title + ' → ' + r.after.join(' ~ ')).join('\n') +
            '\n충돌 ' +
            preview.conflicts.length +
            '건';
        }
        if (
          !confirm(
            body.title +
              ' · ' +
              body.planned_start +
              ' ~ ' +
              body.planned_end +
              details +
              '\n저장할까요?'
          )
        )
          return;
        await api('schedules' + (id ? '/' + id : ''), body, id ? 'PUT' : 'POST');
        f.textContent = '저장 완료 · ' + body.title;
      });
    });
  });
}
