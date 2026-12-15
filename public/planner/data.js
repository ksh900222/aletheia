async function loadCategories() {
  state.categories = await api('GET', '/api/categories');
  renderCategories();
}
async function loadAllSchedules() {
  state.allSchedules = await api('GET', '/api/schedules');
}
async function loadDependencies() {
  state.dependencies = await api('GET', '/api/dependencies');
}
async function loadSchedules(categoryId) {
  if (!categoryId) {
    state.schedules = [];
    return;
  }
  state.schedules = await api(
    'GET',
    `/api/schedules?category_id=${categoryId}`
  );
}
async function loadReports(categoryId) {
  if (!categoryId) {
    state.reports = [];
    return;
  }
  state.reports = await api(
    'GET',
    `/api/reports?category_id=${categoryId}`
  );
}

async function refreshAll() {
  await Promise.all([
    loadCategories(),
    loadAllSchedules(),
    loadDependencies(),
    loadServerHolidays(),
  ]);
  if (state.selectedCategoryId) {
    await Promise.all([
      loadSchedules(state.selectedCategoryId),
      loadReports(state.selectedCategoryId),
    ]);
  }
  renderCategoryView();
}

async function selectCategory(id) {
  state.scope = 'category';
  state.selectedCategoryId = id;
  renderCategories();
  await Promise.all([loadSchedules(id), loadReports(id)]);
  renderCategoryView();
  queueSaveLastView();
}

function selectAllView() {
  state.scope = 'all';
  state.selectedCategoryId = null;
  state.expandConnected = false; // not meaningful in all-view
  // Clear per-category caches so they don't shadow the canonical state.allSchedules
  // when looking up by id (status-pill cycle, etc.).
  state.schedules = [];
  state.reports = [];
  // Entering all-view: default to a "ready-to-read" Gantt — bar view, arrows on,
  // chain sort on. Sync the toggle UI so they reflect the new state. Not
  // persisted to localStorage so per-category preferences survive reloads.
  if (state.scheduleView !== 'gantt') ganttScrollToTodayPending = true;
  state.scheduleView = 'gantt';
  state.showArrows = true;
  state.chainSort = true;
  els.viewBtns.forEach((b) => {
    b.classList.toggle('active', b.dataset.view === 'gantt');
  });
  els.showArrowsBtn.classList.add('active');
  els.showArrowsBtn.textContent = '화살표 ON';
  els.chainSortBtn.classList.add('active');
  els.chainSortBtn.textContent = '체인정렬 ON';
  renderCategories();
  renderCategoryView();
  queueSaveLastView();
}

async function selectAllReportsView() {
  state.scope = 'all-reports';
  state.selectedCategoryId = null;
  state.expandConnected = false;
  // scope 진입 시 「선택」 모드 초기화 — 이전 scope 에서 들어온 상태가 섞이지 않도록.
  state.sprintReview.mode = false;
  state.sprintReview.selected.clear();
  state.sprintReview.originalMembers = null;
  // 진입 시 기본 날짜 범위 = 최근 10일 (오늘−10일 ~ ). 과거 리포트가 쌓여도
  // 최근 작업이 바로 보이도록. 「날짜 해제」 버튼으로 전체 열람 가능.
  state.allReportsDateFrom = addDaysIso(todayIso(), -10);
  state.allReportsDateTo = '';
  els.allReportsDateFrom.value = state.allReportsDateFrom;
  els.allReportsDateTo.value = '';
  renderCategories();
  await loadAllReports();
  renderCategoryView();
  queueSaveLastView();
}

async function loadAllReports() {
  state.allReports = await api('GET', '/api/reports');
}
