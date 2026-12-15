(() => {
  const zoom = $('#gantt-zoom');
  zoom.value = String(GANTT_DAY_WIDTH);
  zoom.onchange = () => {
    GANTT_DAY_WIDTH = Number(zoom.value);
    localStorage.setItem('day-width', zoom.value);
    ganttScrollToTodayPending = true;
    els.viewBtns.forEach((b) => b.classList.toggle('active', b.dataset.view === 'gantt'));
    state.scheduleView = 'gantt';
    renderSchedules();
  };
  const width = $('#side-width');
  width.value = localStorage.getItem('side-width') || 280;
  const size = () => document.documentElement.style.setProperty('--side', width.value + 'px');
  size();
  width.oninput = () => {
    size();
    localStorage.setItem('side-width', width.value);
  };
  $('#theme-btn').onclick = () => {
    const theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  };
  $('#multi').onclick = async () => {
    const inputs = [...document.querySelectorAll('.batch-id')];
    const items = inputs
      .filter((b) => b.checked)
      .map((b) => ({
        id: Number(b.value),
        history_version: b.dataset.version ? Number(b.dataset.version) : undefined,
      }));
    if (!items.length) {
      showToast('리스트에서 일정을 선택하세요.');
      return;
    }
    const status = $('#multi-status').value;
    if (!confirm(items.length + '개 일정을 ' + status + ' 상태로 변경할까요?')) return;
    try {
      await api('POST', '/api/schedules/batch-status', { items, status });
      await refreshAll();
    } catch (e) {
      alert(mapServerError(e));
    }
  };
  $('#multi-select').onchange = (e) =>
    document.querySelectorAll('.batch-id').forEach((b) => (b.checked = e.target.checked));
  const dialog = $('#finder'),
    input = $('#find-text'),
    results = $('#find-results');
  let docs = [];
  function search() {
    const words = input.value.toLowerCase().trim().split(/\s+/);
    results.replaceChildren();
    for (const entry of docs
      .filter((r) => words.every((w) => r.text.toLowerCase().includes(w)))
      .slice(0, 100)) {
      const btn = document.createElement('button');
      btn.className = 'btn';
      btn.textContent = entry.kind + ' · ' + entry.text.slice(0, 150);
      btn.onclick = () => {
        dialog.close();
        entry.open();
      };
      results.append(btn);
    }
    if (!results.childElementCount) results.textContent = '검색 결과가 없습니다.';
  }
  async function find() {
    if (document.querySelector('dialog[open],.modal:not(.hidden)')) return;
    dialog.showModal();
    input.value = '';
    input.focus();
    docs = state.allSchedules.map((s) => ({
      kind: '일정',
      text: [s.title, s.description, s.status].join(' '),
      open: () => openScheduleModal(s, { readOnly: !state.canWrite }),
    }));
    for (const c of state.categories)
      docs.push({ kind: '카테고리', text: c.name, open: () => selectCategory(c.id) });
    search();
    try {
      for (const r of await api('GET', '/api/reports'))
        docs.push({
          kind: '리포트',
          text: [r.report_date, r.body, ...r.attachments.map((a) => a.display_name)].join(' '),
          open: () => openReportModal(r),
        });
      search();
    } catch (e) {
      showToast(mapServerError(e));
    }
  }
  input.oninput = search;
  input.onkeydown = (e) => {
    if (e.key === 'Enter') results.querySelector('button')?.click();
  };
  $('#find-btn').onclick = find;
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      find();
    }
  });
})();
