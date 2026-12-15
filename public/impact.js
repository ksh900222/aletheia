// Modal review is intentionally separate from the edit form: cancel keeps
// the draft intact and Escape never commits a drag.
const scheduleImpact = (() => {
  const dialog = document.querySelector('#impact-dialog');
  const title = dialog.querySelector('h2');
  const content = dialog.querySelector('.impact-content');
  const accept = dialog.querySelector('#impact-apply');
  const close = dialog.querySelector('#impact-dismiss');
  const kinds = {selected:'편집',direct:'직접',indirect:'간접',upstream:'선행',related:'연결'};
  const delta = n => n == null ? '—' : n === 0 ? '변동 없음' : (n > 0 ? '+' : '') + n + '일';
  const range = dates => dates.map(d => d || '미정').join(' – ');
  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function stats(pairs) {
    const grid = el('div',null,'impact-stats');
    for (const [key,value] of pairs) {
      const card = el('div');
      card.append(el('span',key),el('strong',value));
      grid.append(card);
    }
    content.append(grid);
  }
  function open(label, review) {
    title.textContent = label;
    accept.hidden = !review;
    close.textContent = review ? '취소' : '닫기';
    dialog.returnValue = '';
    dialog.showModal();
    content.scrollTop = 0;
    return new Promise(resolve => dialog.addEventListener('close',
      () => resolve(dialog.returnValue === 'apply'), {once:true}));
  }
  function warnings(lines) {
    if (!lines.length) return;
    const section = el('div',null,'impact-warnings');
    section.append(el('strong','충돌 ' + lines.length + '건'));
    for (const line of lines) section.append(el('p',line));
    content.append(section);
  }
  async function preview(moves) {
    const data = await api('POST','/api/schedules/preview',{moves});
    if (dialog.open) throw new Error('먼저 열려 있는 분석 창을 닫아주세요.');
    content.replaceChildren();
    const {counts,finish} = data;
    stats([['직접 영향', counts.direct],['간접 영향',counts.indirect],
      ['선행·기타',counts.upstream+counts.related],['전체 종료일',delta(finish.days)]]);
    content.append(el('p','내 전체 일정의 마지막 예상 종료일   ' + finish.before + ' → ' + finish.after,'impact-note'));
    warnings(data.conflicts.map(c => c.predecessor_label + ' → ' + c.label +
      ' · ' + c.relation + ' · 시작 ' + c.current_start + ' / 최소 ' + c.required_min_start));
    content.append(el('h3','예상 일정 비교 · ' + data.changes.length + '건'));
    for (const c of data.changes) {
      const line = el('article',null,'impact-change');
      const info = el('div');
      info.append(el('strong',c.title),el('small',c.category));
      const dates = el('div',null,'impact-dates');
      dates.append(el('div',range(c.before)),el('b',range(c.after)));
      if (range(c.plan) !== range(c.after)) dates.append(el('small','계획 ' + range(c.plan)));
      line.append(el('span',kinds[c.kind]),info,dates,el('b',delta(c.days),c.days>0?'impact-late':''));
      content.append(line);
    }
    content.append(el('p','날짜 옆 숫자는 예상 종료일의 변화입니다. 적용 전에는 저장되지 않습니다.','impact-note'));
    return await open('일정 변경 미리보기',true) ? data.version : null;
  }

  async function ranking() {
    const data = await api('GET','/api/schedules/analysis/bottlenecks');
    if (dialog.open) return;
    content.replaceChildren();
    stats([['미완료 일정',data.active],['후속 일정 보유',data.ranking.length],
      ['여유 없는 연결 보유',data.ranking.filter(r=>r.exposed).length],['충돌',data.conflicts.length]]);
    content.append(el('p','내 전체 일정 기준입니다. 하루만 늦어져도 자동 조정될 수 있는 미완료 후속 일정 수로 정렬합니다.','impact-note'));
    warnings(data.conflicts.map(c => c.pred + ' → ' + c.succ + ' · ' + c.relation +
      ' · 시작 ' + c.current + ' / 최소 ' + c.required));
    if (!data.ranking.length) {
      content.append(el('p','미완료 일정 사이에 연결된 강한 의존성이 없습니다.'));
    } else {
      const max = Math.max(1, data.ranking[0].exposed);
      data.ranking.forEach((r,i) => {
        const item = el('details',null,'impact-rank');
        const head = el('summary');
        const info = el('div');
        info.append(el('strong',r.title),el('small',r.category + ' · 직접 ' + r.direct + ' · 간접 ' + r.indirect));
        const meter = el('div',null,'impact-meter');
        const bar = el('i');
        bar.style.width = (100*r.exposed/max) + '%';
        meter.append(bar);
        head.append(el('span',String(i+1)),info,meter,el('b',r.exposed+'건'));
        item.append(head,el('p','후속 일정 · ' + r.sample.join(', ') +
          (r.direct+r.indirect>r.sample.length ? ' 외 ' + (r.direct+r.indirect-r.sample.length) + '건' : '')));
        content.append(item);
      });
      content.append(el('p','직접·간접은 강한 연결을 따라 중복 없이 집계합니다. 막대는 여유가 없는 자동 조정 경로만 세며 경고 전용·카테고리 연결을 제외합니다.','impact-note'));
    }
    await open('병목 분석',false);
  }
  document.querySelector('#impact-ranking').addEventListener('click', () =>
    ranking().catch(err => alert(mapServerError(err))));
  return {preview};
})();
