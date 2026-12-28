// Switch documents so modal drafts, undo stacks, and pending requests from
// the last project cannot be applied inside another project's view.
async function initHomeProject() {
  await plannerAuth;
  if (!state.isOwner) return;
  const selector = $('#home-project');
  const network = await api('GET', '/api/work/projects');
  let knownProjects;
  function showProjects(projects) {
    const key = JSON.stringify(projects.map(p => [p.id, p.name, !!p.frozenAt]));
    if (knownProjects === key) return;
    knownProjects = key;
    const previous = selector.value;
    while (selector.options.length > 1) selector.remove(1);
    for (const project of projects) {
      const option = new Option(
        project.name + (project.frozenAt ? ' · 동결' : ''),
        String(project.id)
      );
      if (project.frozenAt) option.dataset.frozen = '1';
      selector.add(option);
    }
    selector.value = previous;
  }
  showProjects(network.projects);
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
  let initialRev = current?.rev;
  if (current) {
    state.projectId = current.id;
    localStorage.setItem('project-id', String(current.id));
    $('#work-link').onclick = () =>
      sessionStorage.setItem('analysis-scope', 'project-' + current.id);
    if (current.frozenAt) {
      document.body.classList.add('frozen-view');
      state.frozen = true;
      state.canWrite = false;
      state.canComment = false;
      $('#frozen-banner').classList.remove('hidden');
      const frame = document.createElement('iframe');
      frame.title = current.name + ' 동결 기록';
      frame.id = 'frozen-record';
      frame.src = '/api/work/projects/' + current.id + '/record/';
      frame.setAttribute('sandbox', 'allow-downloads');
      $('.content').append(frame);
      return;
    }
    setupLegacyAssignment(current);
    document.body.classList.add('project-scope');
    els.allViewBtn.textContent = '프로젝트 간트';
    els.allReportsBtn.textContent = '프로젝트 리포트';
  }
  const tools = $('#home-tools');
  document.addEventListener('click', (event) => {
    if (tools.open && !tools.contains(event.target)) tools.open = false;
  });
  // Sync temporarily disables its button, which can move focus back to the document.
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || !tools.open) return;
      if (event.target !== document.body && !tools.contains(event.target)) return;
      event.stopPropagation();
      tools.open = false;
      tools.querySelector('summary').focus();
    },
    true
  );
  mergeTeamViews();
  const views = new Map();
  function sharingNote(p) {
    const names = p.grants.filter((g) => g.collaboration && !g.paused).map((g) => g.label);
    $('#report-project-sharing').textContent = names.length
      ? '리포트 공유 대상 · ' +
        names.join(', ') +
        ' · 공유 제외를 체크하면 본문과 첨부를 공개하지 않습니다.'
      : '';
  }
  if (current) sharingNote(current);
  let generation = 0;
  let previousKey;
  async function peers(data) {
    const run = ++generation;
    const projects = data.projects.filter((p) => !p.frozenAt && (!current || p.id === current.id));
    const members = projects.flatMap((p) =>
      p.members.map((m) => ({ ...m, project: p.id, title: p.name }))
    );
    state.hasProjectFeeds = members.length > 0;
    homeOffers(data, projects);
    const online = members.filter((m) => m.state === 'online');
    const sources = await Promise.all(
      online.map(async (m) => {
        const old = views.get(m.id);
        try {
          const update = await api(
            'GET',
            memberUrl(m.project, m.id) + (old ? '?known=' + old.revision : '')
          );
          return { m, view: update.unchanged ? old : update };
        } catch (err) {
          // Older peers can still publish the original schedule summary.
          return { m, withdrawn: err.status === 410, summary: err.status === 409 };
        }
      })
    );
    if (run !== generation) return;
    if (current && projects[0]) sharingNote(projects[0]);
    views.clear();
    const merged = {
      categories: [],
      schedules: [],
      reports: [],
      dependencies: [],
      groups: [],
      links: [],
      owners: [],
    };
    const versions = [];
    for (const { m, view, withdrawn, summary } of sources) {
      if (withdrawn || (!view && !summary)) continue;
      const owner = (view?.alias || m.alias) + ' #' + m.id + (current ? '' : ' · ' + m.title);
      merged.owners.push(owner);
      const category = { id: m.id, owner, sourceId: m.id, name: '공유 업무', color: '#34a59b' };
      const categories = view?.categories?.length
        ? view.categories.map((c) => ({ ...c, owner, sourceId: m.id }))
        : (view?.rows || m.rows).length
          ? [category]
          : [];
      merged.categories.push(...categories);
      for (const edge of view?.dependencies || []) merged.dependencies.push({ ...edge, owner });
      const schedules = new Map();
      for (const row of view?.rows || m.rows) {
        const item = { ...row, category_id: row.category_id ?? m.id, owner };
        schedules.set(row.id, item);
        merged.schedules.push(item);
      }
      versions.push([m.id, owner, view?.revision || [m.alias, m.rows]]);
      if (!view) continue;
      views.set(m.id, view);
      for (const link of view.links || []) {
        const cat = categories.find((c) => c.id === link.category_id);
        merged.links.push({ ...link, owner, category_name: cat?.name, category_color: cat?.color });
      }
      for (const r of view.reports) {
        merged.reports.push({
          ...r,
          owner,
          projectId: m.project,
          sourceId: m.id,
          categories: categories.filter(
            (c) =>
              r.category_ids?.includes(c.id) ||
              r.schedule_ids.some((id) => schedules.get(id)?.category_id === c.id)
          ),
          schedules: r.schedule_ids.map((id) => schedules.get(id)),
          attachments: r.attachments.map((a) => ({
            ...a,
            memberUrl: memberUrl(m.project, m.id) + '/' + r.id + '/files/' + a.id,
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
    const details = members.map((m) => {
      const source = sources.find((s) => s.m.id === m.id);
      const name = (current ? '' : m.title + ' · ') + m.alias;
      if (!source || source.withdrawn)
        return (
          name + ' · ' + (m.state === 'withdrawn' || source?.withdrawn ? '공유 종료' : '수신 끊김')
        );
      const view = source.view;
      if (!view) return name + (source.summary
        ? ' · 일정 ' + m.rows.length + '건 · 상대가 일정 요약만 공유 중'
        : ' · 상세 자료 수신 실패');
      return (
        name +
        ' · 일정 ' +
        view.rows.length +
        ' · 리포트 ' +
        view.reports.length +
        ' · 링크 ' +
        (view.links?.length || 0) +
        (!view.rows.length ? ' · 상대 PC의 프로젝트에 등록된 일정이 없습니다.' : '')
      );
    });
    for (const p of projects)
      for (const r of p.roster) {
        if (r.declined || !p.members.some((m) => m.person === r.id))
          details.push(
            (current ? '' : p.name + ' · ') +
              r.label +
              ' · ' +
              (r.declined ? '상대가 거절함' : r.pending ? '상대 수락 대기' : '수신 미설정')
          );
      }
    $('#home-received').textContent = details.join('\n');
    $('#member-report-status').textContent = members.length
      ? '상세 수신 ' + views.size + ' / ' + members.length
      : '';
    if (current && projects[0]) state.projectName = projects[0].name;
    const key = JSON.stringify(versions);
    if (key === previousKey) return;
    previousKey = key;
    state.team.shared = merged;
    mergeTeamViews();
    if (state.memberCategory) {
      const selected = state.memberCategory;
      state.memberCategory = merged.categories.find(
        (c) => c.owner === selected.owner && c.id === selected.id
      );
      if (!state.memberCategory) state.allOwner = '';
    }
    renderCategories();
    if (state.scope === 'sprint-review') {
      await loadSprintGroups();
      const keys = state.sprintGroups.map((g) => g.creator + ':' + g.id);
      if (!keys.includes(state.activeSprintGroupKey)) state.activeSprintGroupKey = keys[0] || null;
    }
    if (['all', 'all-reports', 'sprint-review', 'collab'].includes(state.scope))
      renderCategoryView();
    const modal = $('#team-report-viewer-modal');
    if (modal.dataset.source && !modal.classList.contains('hidden')) {
      const r = merged.reports.find(
        (r) =>
          r.sourceId === Number(modal.dataset.source) && r.id === Number(modal.dataset.reportId)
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
    const data = await api('GET', '/api/work/projects');
    showProjects(data.projects);
    const next = data.projects.find((p) => p.id === current?.id);
    if (current && (!next || next.frozenAt)) {
      location.reload();
      return;
    }
    await peers(data);
    if (!current) return homeWarning('');
    if (initialRev !== next.rev && !document.querySelector('.modal:not(.hidden),dialog[open]')) {
      if (
        state.sprintReview.mode ||
        state.depDraft ||
        document.querySelector('.batch-id:checked')
      ) {
        homeWarning('프로젝트가 변경됐습니다. 새로고침하세요.');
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
    homeWarning('');
  };
  state.projectName = current?.name;
  let busy = true;
  void peers(network)
    .catch(() => {
      homeWarning('팀원 현황을 갱신하지 못했습니다.');
    })
    .finally(() => {
      busy = false;
    });
  const poll = async () => {
    if (document.hidden || busy) return;
    busy = true;
    try {
      await state.refreshMembers();
    } catch {
      homeWarning('프로젝트 상태를 갱신하지 못했습니다.');
    } finally {
      busy = false;
    }
  };
  $('#home-sync').onclick = async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await api('POST', '/api/work/projects/poll', {});
      await state.refreshMembers();
      showToast('프로젝트 수신 상태를 확인했습니다.');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      button.disabled = false;
    }
  };
  setInterval(poll, 10000);
  document.addEventListener('visibilitychange', poll);
}

function memberUrl(project, source) {
  return '/api/work/projects/members/' + project + '/' + source;
}

async function projectComment(action, id, text) {
  const modal = $('#team-report-viewer-modal');
  const source = Number(modal.dataset.source),
    report = Number(modal.dataset.reportId);
  if (!source || !report) return;
  if (text && text.length > 4000)
    return showToast('댓글은 4,000자까지 입력할 수 있습니다.', 'error');
  try {
    await api(
      'POST',
      memberUrl(Number(modal.dataset.project), source) + '/' + report + '/comments',
      {
        action,
        id,
        text,
      }
    );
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

function updateHomeTools() {
  const tools = $('#home-tools');
  const empty =
    $('#home-sharing').classList.contains('hidden') &&
    $('#home-legacy').classList.contains('hidden') &&
    !$('#home-note').textContent;
  if (empty) tools.open = false;
  tools.classList.toggle('hidden', empty);
}

function homeWarning(message) {
  const note = $('#home-note');
  if (message && note.textContent !== message) showToast(message, 'error');
  note.textContent = message;
  updateHomeTools();
}

function setupLegacyAssignment(project) {
  const button = $('#home-legacy');
  const preview = () => api('POST', '/api/work/projects/legacy-preview', { id: project.id });
  const count = (p) => p.tasks + p.reports + p.categories.length;
  preview()
    .then((p) => {
      if (count(p)) button.classList.remove('hidden');
    })
    .catch(() => button.classList.remove('hidden'))
    .finally(updateHomeTools);
  button.onclick = async () => {
    button.disabled = true;
    try {
      const p = await preview();
      if (!count(p)) {
        button.classList.add('hidden');
        updateHomeTools();
        return showToast('연결할 기존 자료가 없습니다.');
      }
      const source = [...p.sources, '미배정 자료'].join(' · ');
      const lines = [
        '「' + p.name + '」에 기존 자료를 모두 연결할까요?',
        source,
        '카테고리 ' +
          p.categories.length +
          '개 · 일정 ' +
          p.tasks +
          '건 · 리포트 ' +
          p.reports +
          '건',
        p.categories.slice(0, 8).join(', ') + (p.categories.length > 8 ? ' 외' : ''),
        '자료의 소속을 이 프로젝트로 변경합니다. 기존 일정과 연결된 리포트, 업로드한 첨부가 팀원에게 공개됩니다.',
        '다른 프로젝트 소속 자료와 공동작업 링크는 그대로 둡니다.' +
          (p.excluded ? ' 공유 제외 리포트 ' + p.excluded + '건은 계속 제외됩니다.' : ''),
      ];
      if (!confirm(lines.filter(Boolean).join('\n'))) return;
      await api('POST', '/api/work/projects/legacy-assign', { id: project.id, token: p.token });
      location.reload();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      button.disabled = false;
    }
  };
}

// Keep invitation tokens in memory only. Polls replace the offer buttons,
// so always point the notification at the latest button for the same request.
const dismissedRequests = new Set();
let focusedRequest;
function showProjectRequests(requests) {
  const panel = $('#project-request');
  const unseen = requests.filter((r) => !dismissedRequests.has(r.token));
  const first = unseen[0];
  panel.classList.toggle('hidden', !first);
  if (!first) return;
  const text =
    first.label +
    ' · ' +
    first.project +
    ' · ' +
    (first.team ? '팀 전체 공유 요청' : '서로 공유 요청') +
    (unseen.length > 1 ? ' 외 ' + (unseen.length - 1) + '건' : '');
  const status = $('#project-request-text');
  if (status.textContent !== text) status.textContent = text;
  function dismiss() {
    for (const r of unseen) dismissedRequests.add(r.token);
    panel.classList.add('hidden');
  }
  $('#project-request-close').onclick = dismiss;
  $('#project-request-open').onclick = (event) => {
    event.stopPropagation();
    dismiss();
    $('#home-tools').open = true;
    first.group.classList.add('request-target');
    first.group.onblur = () => first.group.classList.remove('request-target');
    first.group.focus({ preventScroll: true });
    first.group.scrollIntoView({ block: 'nearest' });
  };
}

// A blank installation must be able to receive its first project from Home.
// Online is only a device relationship. Never publish records on that basis.
function homeOffers(data, projects) {
  const root = $('#home-offers');
  const devices = data.devices.filter((d) => d.state === 'approved');
  $('#home-sharing').classList.toggle(
    'hidden',
    !devices.length && !projects.some((p) => p.roster.length)
  );
  const requests = [];
  const restoreFocus = focusedRequest?.group.contains(document.activeElement)
    ? focusedRequest
    : null;
  const focused = document.activeElement;
  focusedRequest = null;
  root.replaceChildren();
  function action(text, work, container = root) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    button.textContent = text;
    button.onclick = async () => {
      button.disabled = true;
      try {
        await work();
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        button.disabled = false;
      }
    };
    container.append(button);
    return button;
  }
  let incoming = 0;
  for (const d of devices) {
    for (const o of d.offers) {
      const p = data.projects.find((x) => x.name === o.title);
      if (
        !o.invite &&
        data.projects.some((x) => x.members.some((m) => m.uid === o.source && m.device === d.id))
      )
        continue;
      if (p?.frozenAt || (o.team && p?.team)) continue;
      incoming++;
      const name = d.label + ' · ' + o.title;
      const group = o.invite ? document.createElement('div') : root;
      if (o.invite) {
        group.className = 'home-invite';
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', name);
        group.tabIndex = -1;
        const caption = document.createElement('strong');
        caption.textContent = name + (o.team ? ' · 팀 전체 공유 요청' : ' · 서로 공유 요청');
        group.append(caption);
        root.append(group);
      }
      const accept = action(
        o.invite ? '수락' : name + ' 현황 받기',
        async () => {
          const alias =
            p?.alias ||
            prompt(
              '「' + o.title + '」에서 사용할 내 표시 이름',
              data.projects[0]?.alias || ''
            )?.trim();
          if (!alias) return;
          const message = o.invite
            ? '현재와 앞으로 공유할 일정, 카테고리 설명, 리포트, 첨부, 댓글과 직접 선택한 공동작업 링크를 ' +
              (o.team
                ? '초대를 수락하는 모든 팀원과 공유합니다. 팀원 누구나 초대와 제외가 가능합니다. 기존 개별 공유 설정은 유지됩니다. 팀원끼리 표시 이름과 사설망 주소, 기기 공개키를 교환합니다.'
                : '상대에게 공유합니다.')
            : '상대 자료만 받습니다. 내 자료는 공개하지 않습니다.';
          if (
            !confirm(
              d.label +
                ' · ' +
                d.number +
                '\n「' +
                o.title +
                '」' +
                (p ? ' 기존 프로젝트 · 내 공유 일정 ' + p.rows.length + '건' : ' 새 프로젝트') +
                '\n' +
                message +
                '\n참여할까요?'
            )
          )
            return;
          const { id } = await api('POST', '/api/work/projects/accept-invite', {
            id: p?.id,
            rev: p?.rev,
            device: d.id,
            source: o.source,
            reply: o.invite,
            title: o.title,
            alias,
          });
          localStorage.setItem('home-project', String(id));
          localStorage.setItem('project-id', String(id));
          state.scope = 'all';
          saveLastView();
          location.assign(location.pathname);
        },
        group
      );
      if (o.invite) {
        const decline = action(
          '거절',
          async () => {
            if (!confirm(name + '\n이 공유 요청을 거절할까요? 기존 연결과 공유 설정은 유지됩니다.'))
              return;
            await api('POST', '/api/work/projects/decline-invite', {
              device: d.id,
              source: o.source,
              reply: o.invite,
              title: o.title,
            });
            await state.refreshMembers();
            showToast('공유 요청을 거절했습니다.');
          },
          group
        );
        const request = {
          token: o.invite,
          label: d.label,
          project: o.title,
          team: o.team,
          group,
          accept,
          decline,
        };
        requests.push(request);
        group.addEventListener('focusin', () => {
          focusedRequest = request;
        });
        if (restoreFocus?.token === o.invite) {
          const target =
            focused === restoreFocus.accept
              ? accept
              : focused === restoreFocus.decline
                ? decline
                : group;
          target.focus({ preventScroll: true });
        }
      }
    }
  }
  showProjectRequests(requests);
  const project = projects.find((p) => p.id === state.projectId);
  if (project) {
    if (project.grants.some((g) => !g.collaboration)) {
      const settings = document.createElement('a');
      settings.href = '/work.html#projects';
      settings.textContent = '일정 요약만 공유 중 · 구성원 설정 →';
      settings.onclick = () => localStorage.setItem('project-id', String(project.id));
      root.append(settings);
    }
    for (const d of devices) {
      if (
        project.roster.some((r) => r.device === d.id && (r.participating || r.stopped)) ||
        project.grants.some((g) => g.device === d.id) ||
        d.offers.some((o) => o.title === project.name)
      )
        continue;
      action(d.label + '에게 ' + project.name + ' 공유', async () => {
        if (
          !confirm(
            d.label +
              ' · ' +
              d.number +
              '\n「' +
              project.name +
              '」 공유 일정 ' +
              project.rows.length +
              '건\n상대가 수락하면 공유 일정과 카테고리 설명, 리포트, 첨부, 댓글 및 선택한 링크를 공개합니다. 수락한 팀원끼리 표시 이름, 사설망 주소, 기기 공개키를 교환하고 자동 연결됩니다. 팀 초대를 보낼까요?'
          )
        )
          return;
        await api('POST', '/api/work/projects/roster', {
          id: project.id,
          rev: project.rev,
          device: d.id,
          scope: 'full',
          invite: true,
          team: true,
        });
        await state.refreshMembers();
        showToast('상대 PC의 홈에서 ⋯ → 지금 동기화를 누르고 초대를 수락하세요.');
      });
    }
  }
  const tools = $('#home-tools');
  tools.classList.toggle('pending', incoming > 0);
  const toggle = tools.querySelector('summary');
  toggle.title = incoming ? '프로젝트 메뉴 · 새 초대 및 공유 ' + incoming + '건' : '프로젝트 메뉴';
  toggle.setAttribute('aria-label', toggle.title);
  updateHomeTools();
}

function renderMemberCategory(category) {
  const panel = $('#shared-category-records');
  panel.replaceChildren();
  panel.classList.toggle('hidden', !category);
  if (!category) return;
  const reports = state.team.merged.reports
    .filter((r) => r.owner === category.owner && r.categories.some((c) => c.id === category.id))
    .sort((a, b) => b.report_date.localeCompare(a.report_date));
  const links = state.team.merged.links.filter(
    (l) => l.owner === category.owner && l.category_id === category.id
  );
  const title = document.createElement('h3');
  title.textContent = '리포트 ' + reports.length + '건 · 공동작업 ' + links.length + '건';
  panel.append(title);
  for (const r of reports) {
    const button = document.createElement('button');
    button.className = 'btn';
    button.textContent = r.report_date + ' · ' + (r.body || '첨부와 댓글').slice(0, 100);
    button.onclick = () => openTeamReportViewer(r);
    panel.append(button);
  }
  for (const link of links) {
    const a = document.createElement('a');
    a.href = link.url;
    a.textContent = link.title || link.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    panel.append(a);
  }
}
