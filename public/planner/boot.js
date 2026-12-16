// ---------- Init ----------
initHomeProject().then(() => state.frozen ? null : refreshAll()).then(() => {
  if (state.frozen) return;
  const linked = findScheduleById(Number(new URLSearchParams(location.search).get('schedule')));
  if (linked) {
    selectCategory(linked.category_id);
    openScheduleModal(linked,{readOnly:!state.canWrite});
    history.replaceState(null,'',location.pathname);
    return;
  }
  const saved = readLastView();
  if (saved) {
    if (saved.scope === 'category' && saved.categoryId) {
      const exists = state.categories.find((c) => c.id === saved.categoryId);
      if (exists) { selectCategory(saved.categoryId); return; }
    }
    if (saved.scope === 'all') { selectAllView(); return; }
    if (saved.scope === 'all-reports') { selectAllReportsView(); return; }
    if (saved.scope === 'collab') { selectCollabView(); return; }
    if (saved.scope === 'sprint-review') {
      // activeSprintGroupKey 는 selectSprintReviewView 가 그룹 로드 후 결정.
      // 저장된 키가 살아 있으면 그 그룹으로 자동 활성.
      if (saved.sprintGroupKey) state.activeSprintGroupKey = saved.sprintGroupKey;
      selectSprintReviewView();
      return;
    }
  }
  // 저장된 게 없거나 무효 → 기본 동작 (첫 카테고리)
  if(state.projectId || state.hasProjectFeeds){selectAllView();return;}
  if (!state.selectedCategoryId && state.categories.length > 0) {
    selectCategory(state.categories[0].id);
  }
 }).catch(err=>{els.emptyState.textContent='홈을 불러올 수 없습니다. '+err.message;});

// Make all resizable tables actually resizable (idempotent — runs once).
document.querySelectorAll('table.schedules.resizable').forEach(makeTableResizable);
