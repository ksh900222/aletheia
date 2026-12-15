// Switch documents so modal drafts, undo stacks, and pending requests from
// the last project cannot be applied inside another project's view.
async function initHomeProject() {
  await plannerAuth;
  if (!state.isOwner) return;
  const selector = $('#home-project');
  const network = await api('GET', '/api/work/projects');
  for (const project of network.projects) selector.add(new Option(project.name, String(project.id)));
  const requested = Number(localStorage.getItem('home-project'));
  const current = network.projects.find((p) => p.id === requested);
  selector.value = current ? String(current.id) : '';
  $('#home-scope').classList.remove('hidden');
  selector.onchange = () => {
    localStorage.setItem('home-project', selector.value);
    if (selector.value) localStorage.setItem('project-id', selector.value);
    saveLastView();
    location.assign(location.pathname);
  };
  if (!current) return;
  let initialRev = current.rev;
  state.projectId = current.id;
  localStorage.setItem('project-id', String(current.id));
  $('#work-link').onclick = () => sessionStorage.setItem('analysis-scope', 'project-' + current.id);
  document.body.classList.add('project-scope');
  els.allViewBtn.textContent = '프로젝트 간트';
  els.allReportsBtn.textContent = '프로젝트 리포트';
  els.deleteCategoryBtn.classList.add('hidden');
  els.editCategoryBtn.classList.add('hidden');
  $('#home-note').textContent = '새 업무는 기본 비공개 · 공유 설정은 프로젝트에서 변경';
  function peers(p) {
    const online = p.members.filter((m) => m.state === 'online');
    const owner = (m) => m.alias + ' #' + m.id;
    const rows = online.flatMap((m) =>
      m.rows.map((r) => ({ ...r, category_id: m.id, owner: owner(m) }))
    );
    const categories = online.map((m) => ({
      id: m.id,
      owner: owner(m),
      name: '공유 업무',
      color: '#34a59b',
    }));
    const changed = JSON.stringify(state.team.merged.schedules) !== JSON.stringify(rows);
    state.team.merged = { categories, schedules: rows, reports: [], dependencies: [] };
    state.team.mergedLoadedFor = null;
    state.team.peers = categories.map((c) => ({ name: c.owner }));
    state.projectName = p.name;
    return changed;
  }
  peers(current);
  setInterval(async () => {
    if (document.hidden || document.querySelector('.modal:not(.hidden),dialog[open]')) return;
    try {
      const next = (await api('GET', '/api/work/projects')).projects.find((p) => p.id === current.id);
      if (!next) {
        location.reload();
        return;
      }
      if (initialRev !== next.rev) {
        if (state.sprintReview.mode || state.depDraft || document.querySelector('.batch-id:checked')) {
          $('#home-note').textContent = '프로젝트가 변경됐습니다. 새로고침하세요.';
          return;
        }
        initialRev = next.rev;
        selector.selectedOptions[0].textContent = next.name;
        await refreshAll();
        if (state.scope === 'all-reports') await selectAllReportsView();
        if (state.scope === 'sprint-review') await selectSprintReviewView();
        if (state.scope === 'collab') await selectCollabView();
      }
      if (peers(next || { members: [], name: current.name })) {
        renderCategories();
        if (state.scope === 'all') renderCategoryView();
      }
    } catch {
      $('#home-note').textContent = '프로젝트 상태를 갱신하지 못했습니다.';
    }
  }, 10000);
}
