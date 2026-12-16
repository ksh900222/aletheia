// Switch documents so modal drafts, undo stacks, and pending requests from
// the last project cannot be applied inside another project's view.
async function initHomeProject() {
  await plannerAuth;
  if (!state.isOwner) return;
  const selector = $('#home-project');
  const network = await api('GET', '/api/work/projects');
  for (const project of network.projects) {
    const option = new Option(project.name + (project.frozenAt ? ' · 동결' : ''), String(project.id));
    if (project.frozenAt) option.dataset.frozen = '1';
    selector.add(option);
  }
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
  if (current.frozenAt) {
    document.body.classList.add('frozen-view');
    state.frozen = true;
    state.canWrite = false;
    state.canComment = false;
    $('#frozen-banner').classList.remove('hidden');
    $('#home-note').textContent = '데이터 보관에서 회사 DB를 다시 받을 수 있습니다.';
    const frame = document.createElement('iframe');
    frame.title = current.name + ' 동결 기록';
    frame.id = 'frozen-record';
    frame.src = '/api/work/projects/' + current.id + '/record/';
    frame.setAttribute('sandbox', 'allow-downloads');
    $('.content').append(frame);
    return;
  }
  document.body.classList.add('project-scope');
  els.allViewBtn.textContent = '프로젝트 간트';
  els.allReportsBtn.textContent = '프로젝트 리포트';
  els.deleteCategoryBtn.classList.add('hidden');
  els.editCategoryBtn.classList.add('hidden');
  $('#home-note').textContent = '새 일정은 기본 공유 · 일정 추가 시 비공개 선택 가능';
  const views = new Map();
  function sharingNote(p) {
    const names = p.grants.filter((g) => g.collaboration).map((g) => g.label);
    $('#report-project-sharing').textContent = names.length
      ? '리포트 공유 대상 · ' +
        names.join(', ') +
        ' · 공유 제외를 체크하면 본문과 첨부를 공개하지 않습니다. 비공개 일정에 연결한 리포트는 자동으로 제외됩니다.'
      : '';
  }
  sharingNote(current);
  let generation = 0;
  let previousKey;
  async function peers(p) {
    const run = ++generation;
    const online = p.members.filter((m) => m.state === 'online');
    const sources = await Promise.all(
      online.map(async (m) => {
        const old = views.get(m.id);
        try {
          const update = await api('GET', memberUrl(m.id) + (old ? '?known=' + old.revision : ''));
          return { m, view: update.unchanged ? old : update };
        } catch (err) {
          // Older peers can still publish the original schedule summary.
          return { m, withdrawn: err.status === 410 };
        }
      })
    );
    if (run !== generation) return;
    sharingNote(p);
    views.clear();
    const merged = { categories: [], schedules: [], reports: [], dependencies: [], groups: [] };
    const versions = [];
    for (const { m, view, withdrawn } of sources) {
      if (withdrawn) continue;
      const owner = (view?.alias || m.alias) + ' #' + m.id;
      const category = { id: m.id, owner, name: '공유 업무', color: '#34a59b' };
      const categories = view?.categories?.length
        ? view.categories.map((c) => ({ ...c, owner }))
        : [category];
      merged.categories.push(...categories);
      for (const edge of view?.dependencies || []) merged.dependencies.push({ ...edge, owner });
      const schedules = new Map();
      for (const row of view?.rows || m.rows) {
        const item = { ...row, category_id: row.category_id ?? m.id, owner };
        schedules.set(row.id, item);
        merged.schedules.push(item);
      }
      versions.push([m.id, view?.revision || [m.alias, m.rows]]);
      if (!view) continue;
      views.set(m.id, view);
      for (const r of view.reports) {
        merged.reports.push({
          ...r,
          owner,
          sourceId: m.id,
          categories: categories.filter(
            (c) =>
              r.category_ids?.includes(c.id) ||
              r.schedule_ids.some((id) => schedules.get(id)?.category_id === c.id)
          ),
          schedules: r.schedule_ids.map((id) => schedules.get(id)),
          attachments: r.attachments.map((a) => ({
            ...a,
            memberUrl: memberUrl(m.id) + '/' + r.id + '/files/' + a.id,
          })),
        });
      }
      for (const g of view.groups) {
        merged.groups.push({
          id: g.id,
          name: g.name,
          creator: owner,
          partial: true,
          member_count: g.ids.length,
          members: g.ids.map((report_id) => ({ report_id, report_owner: owner })),
        });
      }
    }
    const summary = sources.filter((x) => !x.view && !x.withdrawn).map((x) => x.m.alias);
    $('#member-report-status').textContent = p.roster.length
      ? '리포트 연결 ' +
        new Set(sources.filter((x) => x.view).map((x) => x.m.person)).size +
        ' / ' +
        p.roster.length +
        '명' +
        (summary.length
          ? ' · 일정만 표시 중 ' + summary.join(', ') + ' (상대 공유 설정과 앱 버전 확인)'
          : '')
      : '';
    state.projectName = p.name;
    const key = JSON.stringify(versions);
    if (key === previousKey) return;
    previousKey = key;
    state.team.merged = merged;
    state.team.peers = [...new Set(merged.categories.map((c) => c.owner))].map((name) => ({ name }));
    renderCategories();
    if (state.scope === 'sprint-review') {
      await loadSprintGroups();
      const keys = state.sprintGroups.map((g) => g.creator + ':' + g.id);
      if (!keys.includes(state.activeSprintGroupKey)) state.activeSprintGroupKey = keys[0] || null;
    }
    if (['all', 'all-reports', 'sprint-review'].includes(state.scope)) renderCategoryView();
    const modal = $('#team-report-viewer-modal');
    if (!modal.classList.contains('hidden')) {
      const r = merged.reports.find(
        (r) => r.sourceId === Number(modal.dataset.source) && r.id === Number(modal.dataset.reportId)
      );
      if (!r) {
        modal.classList.add('hidden');
        showToast('팀원 연결 또는 리포트 공유 범위가 변경되었습니다.');
      } else if (!modal.querySelector('.team-comment-edit-input')) {
        const draft = $('#team-comments-input').value;
        openTeamReportViewer(r);
        $('#team-comments-input').value = draft;
      }
    }
  }
  state.refreshMembers = async () => {
    const next = (await api('GET', '/api/work/projects')).projects.find((p) => p.id === current.id);
    if (!next || next.frozenAt) {
      location.reload();
      return;
    }
    await peers(next);
    if (initialRev !== next.rev && !document.querySelector('.modal:not(.hidden),dialog[open]')) {
      if (state.sprintReview.mode || state.depDraft || document.querySelector('.batch-id:checked')) {
        $('#home-note').textContent = '프로젝트가 변경됐습니다. 새로고침하세요.';
        return;
      }
      initialRev = next.rev;
      selector.selectedOptions[0].textContent = next.name;
      await refreshAll();
      if (state.scope === 'all-reports' || state.scope === 'sprint-review') {
        await loadAllReports();
        if (state.scope === 'sprint-review') await loadSprintGroups();
        renderCategoryView();
      }
      if (state.scope === 'collab') await selectCollabView();
    }
  };
  state.projectName = current.name;
  void peers(current).catch(() => {
    $('#home-note').textContent = '팀원 현황을 갱신하지 못했습니다.';
  });
  const poll = () => {
    if (!document.hidden)
      state.refreshMembers().catch(() => {
        $('#home-note').textContent = '프로젝트 상태를 갱신하지 못했습니다.';
      });
  };
  setInterval(poll, 10000);
  document.addEventListener('visibilitychange', poll);
}

function memberUrl(source) {
  return '/api/work/projects/members/' + state.projectId + '/' + source;
}

async function projectComment(action, id, text) {
  const modal = $('#team-report-viewer-modal');
  const source = Number(modal.dataset.source),
    report = Number(modal.dataset.reportId);
  if (!source || !report) return;
  if (text && text.length > 4000) return showToast('댓글은 4,000자까지 입력할 수 있습니다.', 'error');
  try {
    await api('POST', memberUrl(source) + '/' + report + '/comments', { action, id, text });
    if (Number(modal.dataset.source) === source && Number(modal.dataset.reportId) === report) {
      if (action === 'add' && $('#team-comments-input').value.trim() === text)
        $('#team-comments-input').value = '';
      modal.querySelector('.team-comment-edit-wrapper')?.remove();
    }
    showToast(action === 'delete' ? '댓글을 삭제했습니다.' : '댓글을 저장했습니다.');
  } catch (err) {
    showToast('댓글을 변경할 수 없습니다. ' + err.message, 'error');
  }
  await state.refreshMembers().catch(() => showToast('팀원 현황을 다시 확인하세요.', 'error'));
}
