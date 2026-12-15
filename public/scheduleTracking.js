// Private schedule dates and history, separate from the team-facing Gantt.
const scheduleTracking = (() => {
  const form = document.querySelector('#schedule-form');
  const panel = form.querySelector('#tracking-panel');
  const summary = form.querySelector('#tracking-summary');
  const details = form.querySelector('#tracking-history');
  const entries = form.querySelector('#tracking-entries');
  const more = form.querySelector('#tracking-more');
  const notice = form.querySelector('#tracking-notice');
  const field = key => form.elements.namedItem(key);
  const labels = {
    title: '제목', description: '설명', priority: '우선순위', category_id: '카테고리 ID',
    planned_start: '계획 시작', planned_end: '계획 종료', status: '상태',
    forecast_start: '예상 시작', forecast_end: '예상 종료',
    performed_start: '실제 시작', performed_end: '실제 완료',
  };
  const sources = { created: '일정 등록', edit: '일정 변경', task: '업무 요청 반영',
    cascade: '의존성 자동 조정', dependency: '의존성 변경', category: '카테고리 변경',
    recompute: '일정 재계산' };
  const fmt = new Intl.DateTimeFormat('ko-KR', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  let selected, generation = 0, cursor, loading;
  function element(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }
  function refresh() {
    const start = field('performed_start').value;
    const end = field('performed_end').value;
    field('performed_end').min = start;
    field('performed_start').required = !!end;
    const diff = form.querySelector('#tracking-diff');
    diff.textContent = '';
    diff.classList.remove('late');
    if (!selected) return;
    const days = Math.round((Date.parse(end || selected.forecast_end) -
      Date.parse(selected.baseline_end)) / 86400000);
    if (!Number.isFinite(days)) return;
    diff.textContent = (end ? '완료' : '예상 종료') + ' · 기준 대비 ' +
      (days === 0 ? '변동 없음' : Math.abs(days) + (days > 0 ? '일 늦음' : '일 빠름'));
    diff.classList.toggle('late', days > 0);
  }
  function renderEntry(item) {
    const row = document.createElement('li');
    const head = element('div', sources[item.source] || '일정 변경');
    head.append(element('time', fmt.format(new Date(item.recorded_at))));
    row.append(head);
    const editable = [];
    for (const [key, [prev, next]] of Object.entries(item.changes)) {
      if (!labels[key]) continue;
      const value = v => v == null || v === '' ? '없음' : String(v);
      const text = item.source === 'created' ? value(next) : value(prev) + ' → ' + value(next);
      row.append(element('p', labels[key] + '   ' + text));
      if (field(key) && item.source !== 'created') editable.push([key, prev]);
    }
    if (editable.length) {
      const button = element('button', '변경 전 값 불러오기');
      button.type = 'button';
      button.className = 'btn';
      button.addEventListener('click', () => {
        for (const [key, value] of editable) field(key).value = value ?? '';
        field('planned_days').value = daysBetweenInclusive(
          field('planned_start').value, field('planned_end').value) || '';
        refresh();
        details.open = false;
        notice.textContent = editable.map(([k]) => labels[k]).join(', ') +
          ' 항목을 되돌렸습니다. 저장하면 반영됩니다.';
        field(editable[0][0]).focus();
      });
      row.append(button);
    }
    entries.append(row);
  }
  async function load() {
    if (loading || cursor === null || !selected || panel.hidden) return;
    loading = true;
    const token = generation;
    more.hidden = true;
    notice.textContent = '이력 불러오는 중…';
    try {
      const query = cursor ? '?before=' + cursor : '';
      const data = await api('GET', '/api/schedules/' + selected.id + '/history' + query);
      if (generation !== token) return;
      data.items.forEach(renderEntry);
      cursor = data.next;
      more.textContent = '이전 기록 더 보기';
      more.hidden = !cursor;
      notice.textContent = entries.childElementCount ? '' : '아직 변경 기록이 없습니다.';
    } catch {
      if (generation !== token) return;
      notice.textContent = '변경 이력을 불러오지 못했습니다.';
      more.hidden = false;
      more.textContent = '다시 시도';
    } finally {
      if (generation === token) loading = false;
    }
  }
  details.addEventListener('toggle', () => {
    if (details.open && cursor === undefined) load();
  });
  more.addEventListener('click', load);
  for (const key of ['performed_start','performed_end']) field(key).addEventListener('input', refresh);
  function open(schedule, readOnly) {
    generation++;
    selected = schedule;
    loading = false;
    cursor = undefined;
    notice.textContent = '';
    entries.replaceChildren();
    details.open = false;
    more.hidden = true;
    panel.hidden = readOnly || (schedule ? schedule.history_version == null : !state.isOwner);
    for (const key of ['performed_start','performed_end']) {
      field(key).disabled = panel.hidden;
      field(key).value = schedule?.[key] || '';
    }
    if (panel.hidden) return;
    details.hidden = summary.hidden = !schedule;
    if (schedule) {
      const s = schedule;
      form.querySelector('#tracking-origin').textContent =
        s.baseline_source === 'migration' ? '도입 시 계획' : '최초 계획';
      form.querySelector('#tracking-base').textContent = s.baseline_start + ' – ' + s.baseline_end;
      form.querySelector('#tracking-forecast').textContent = s.forecast_start + ' – ' + s.forecast_end;
    }
    refresh();
  }
  function values(fd) {
    if (panel.hidden) return {};
    return { performed_start: fd.get('performed_start') || null,
      performed_end: fd.get('performed_end') || null, history_version: selected?.history_version };
  }
  return { open, values };
})();
