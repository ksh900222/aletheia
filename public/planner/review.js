// ---------- Sprint review ----------

async function loadSprintGroups() {
  try {
    state.sprintGroups = await api('GET', '/api/sprint-groups');
  } catch {
    state.sprintGroups = [];
  }
  state.sprintGroups.push(...(state.team.merged.groups || []));
}

async function selectSprintReviewView() {
  state.scope = 'sprint-review';
  if (state.projectId || state.team.shared?.owners.length) state.allReportsOwner = '';
  state.selectedCategoryId = null;
  state.expandConnected = false;
  // 진입 시 선택/모드 초기화
  state.sprintReview.mode = false;
  state.sprintReview.selected.clear();
  state.sprintReview.originalMembers = null;
  // 전체 리포트의 기본 최근-10일 필터가 남아 스프린트 그룹 멤버를 가리지
  // 않도록, 스프린트 리뷰 진입 시 날짜 범위는 해제.
  state.allReportsDateFrom = '';
  state.allReportsDateTo = '';
  els.allReportsDateFrom.value = '';
  els.allReportsDateTo.value = '';
  renderCategories();
  await Promise.all([loadAllReports(), loadSprintGroups()]);
  // 활성 그룹이 사라졌으면 첫 그룹으로 폴백, 처음 진입이면 첫 그룹 자동 선택
  const allKeys = state.sprintGroups.map((g) => `${g.creator}:${g.id}`);
  if (
    !state.activeSprintGroupKey ||
    !allKeys.includes(state.activeSprintGroupKey)
  ) {
    state.activeSprintGroupKey = allKeys[0] || null;
  }
  renderCategoryView();
  queueSaveLastView();
}

function syncSprintReviewToolbar() {
  const toggleBtn = els.sprintReviewToggleBtn;
  if (els.allReportsTitle) {
    els.allReportsTitle.textContent =
      state.scope === 'sprint-review' ? '스프린트 리뷰' : state.projectId ? state.projectName+' · 리포트' : '전체 리포트';
  }
  if (!toggleBtn) return;
  toggleBtn.classList.toggle('active', state.sprintReview.mode);
  toggleBtn.textContent = state.sprintReview.mode ? '선택 확인' : '선택';
  // 스프린트 리뷰 scope 에서는 본인 소유 그룹이 활성일 때만 「선택」 노출.
  // peer 그룹은 본인이 편집할 수 없으므로 버튼을 숨긴다. 전체 리포트 에서는 항상 노출.
  if (state.scope === 'sprint-review') {
    const me = selfDisplayName();
    const grp = state.activeSprintGroupKey
      ? state.sprintGroups.find((g) => `${g.creator}:${g.id}` === state.activeSprintGroupKey)
      : null;
    const editable = !!grp && !grp.partial && grp.creator === me;
    toggleBtn.classList.toggle('hidden', !editable);
  } else {
    toggleBtn.classList.remove('hidden');
  }
}

// 본인 self.name — 본인 그룹은 creator 가 이 이름과 같은 항목.
function selfDisplayName() {
  return (state.team && state.team.self && state.team.self.name) || '';
}

function renderSprintReviewGroupChips() {
  const root = els.sprintReviewGroups;
  if (!root) return;
  if (state.scope !== 'sprint-review') {
    root.classList.add('hidden');
    return;
  }
  root.classList.remove('hidden');
  root.innerHTML = '';
  if (state.sprintGroups.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'muted-empty';
    empty.textContent = '아직 만들어진 스프린트 그룹이 없습니다. 전체 리포트에서 「스프린트 리뷰」 모드로 그룹을 만들어보세요.';
    root.appendChild(empty);
    return;
  }
  const me = selfDisplayName();
  for (const g of state.sprintGroups) {
    const chip = document.createElement('span');
    chip.className = 'sprint-group-chip';
    const key = `${g.creator}:${g.id}`;
    if (key === state.activeSprintGroupKey) chip.classList.add('active');
    chip.dataset.groupKey = key;
    const isOwn = !g.partial && g.creator === me;
    // 이름 뒤에 만든 사람을 접미사로 붙여 chip 하나에서 출처 식별 가능.
    // creator 가 비어 있으면 (self.name 미설정 등) suffix 생략.
    const creatorName = g.creator || '';
    const displayName = creatorName
      ? `${g.name}_${creatorName}`
      : g.name;
    const delBtn = isOwn
      ? `<span class="delete" data-action="delete-sprint-group" title="그룹 삭제">×</span>`
      : '';
    chip.innerHTML = `
      <span class="name">${escapeHtml(displayName)}</span>
      <span class="count">(${g.member_count}건)</span>
      ${delBtn}
    `;
    root.appendChild(chip);
  }
}

if (els.sprintReviewGroups) {
  els.sprintReviewGroups.addEventListener('click', async (e) => {
    const delBtn = e.target.closest('[data-action="delete-sprint-group"]');
    if (delBtn) {
      const chip = delBtn.closest('.sprint-group-chip');
      const key = chip && chip.dataset.groupKey;
      const g = state.sprintGroups.find((x) => `${x.creator}:${x.id}` === key);
      if (!g) return;
      // 본인 그룹만 삭제 가능 — UI 에서 본인 chip 에만 × 가 붙음.
      if (g.partial || g.creator !== selfDisplayName()) return;
      if (!confirm(`「${g.name}」을 삭제할까요? 그룹에 속한 리포트 자체는 삭제되지 않습니다.`)) return;
      try {
        await api('DELETE', `/api/sprint-groups/${g.id}`);
      } catch (err) {
        alert('그룹 삭제 실패: ' + (err && err.message));
        return;
      }
      if (state.activeSprintGroupKey === key) state.activeSprintGroupKey = null;
      await loadSprintGroups();
      if (!state.activeSprintGroupKey && state.sprintGroups[0]) {
        state.activeSprintGroupKey = `${state.sprintGroups[0].creator}:${state.sprintGroups[0].id}`;
      }
      renderAllReportsView();
      return;
    }
    const chip = e.target.closest('.sprint-group-chip');
    if (!chip) return;
    state.activeSprintGroupKey = chip.dataset.groupKey;
    if (state.projectId || state.team.shared?.owners.length) state.allReportsOwner = '';
    // 그룹 전환 시 진행 중인 「선택」 편집 모드는 취소.
    state.sprintReview.mode = false;
    state.sprintReview.selected.clear();
    state.sprintReview.originalMembers = null;
    renderAllReportsView();
    queueSaveLastView();
  });
}

if (els.sprintReviewBtn) {
  els.sprintReviewBtn.addEventListener('click', () => {
    selectSprintReviewView();
  });
}

if (els.sprintReviewToggleBtn) {
  els.sprintReviewToggleBtn.addEventListener('click', async () => {
    // 「선택」 동작은 scope 에 따라 달라진다.
    //   전체 리포트: 빈 set 으로 시작 → 확인 시 새 그룹 저장 모달
    //   스프린트 리뷰: 현재 그룹 멤버를 pre-check → 확인 시 체크 해제된 항목만 그룹에서 제거
    if (state.scope === 'sprint-review') {
      await handleSprintReviewToggleInGroupView();
      return;
    }
    // 전체 리포트 분기
    if (state.sprintReview.mode) {
      if (state.sprintReview.selected.size > 0) {
        openSprintGroupModal();
        return;
      }
      state.sprintReview.mode = false;
      state.sprintReview.selected.clear();
      renderAllReportsView();
      return;
    }
    state.sprintReview.mode = true;
    renderAllReportsView();
  });
}

async function handleSprintReviewToggleInGroupView() {
  const me = selfDisplayName();
  const grp = state.activeSprintGroupKey
    ? state.sprintGroups.find((g) => `${g.creator}:${g.id}` === state.activeSprintGroupKey)
    : null;
  if (!grp || grp.partial || grp.creator !== me) return; // 안전장치 — 버튼이 보이지 않아야 정상

  if (!state.sprintReview.mode) {
    // 진입: 현재 그룹 멤버를 모두 pre-check
    const memberKeys = (grp.members || []).map(
      (m) => `${m.report_owner || ''}:${m.report_id}`
    );
    state.sprintReview.mode = true;
    state.sprintReview.selected = new Set(memberKeys);
    state.sprintReview.originalMembers = new Set(memberKeys);
    renderAllReportsView();
    return;
  }

  // 확인: 원본 - 현재선택 = 제거할 멤버
  const original = state.sprintReview.originalMembers || new Set();
  const toRemove = [...original].filter((k) => !state.sprintReview.selected.has(k));
  if (toRemove.length === 0) {
    // 변경 없음 → 모드 종료
    state.sprintReview.mode = false;
    state.sprintReview.selected.clear();
    state.sprintReview.originalMembers = null;
    renderAllReportsView();
    return;
  }
  const members = toRemove.map((k) => {
    const idx = k.indexOf(':');
    return { owner: k.slice(0, idx), report_id: Number(k.slice(idx + 1)) };
  });
  try {
    await api('POST', `/api/sprint-groups/${grp.id}/remove-members`, { members });
  } catch (err) {
    alert('멤버 제거 실패: ' + (err && err.message));
    return;
  }
  state.sprintReview.mode = false;
  state.sprintReview.selected.clear();
  state.sprintReview.originalMembers = null;
  await loadSprintGroups();
  renderAllReportsView();
}

// 기존 별도 「확인」 버튼은 사용처가 없어 클릭 핸들러도 제거. DOM 은 hidden 으로 유지.

if (els.allReportsContent) {
  els.allReportsContent.addEventListener('change', (e) => {
    const cb = e.target.closest('input.sprint-review-check');
    if (!cb) return;
    const key = cb.dataset.reportKey;
    if (cb.checked) state.sprintReview.selected.add(key);
    else state.sprintReview.selected.delete(key);
    // 같은 리포트가 여러 카테고리 섹션에 등장하는 경우 모두 동기화
    els.allReportsContent
      .querySelectorAll(`input.sprint-review-check[data-report-key="${CSS.escape(key)}"]`)
      .forEach((c) => { c.checked = cb.checked; });
  });
}

function openSprintGroupModal() {
  if (!els.sprintGroupModal) return;
  els.sprintGroupForm.reset();
  if (els.sprintGroupModalHint) {
    els.sprintGroupModalHint.textContent =
      `선택한 ${state.sprintReview.selected.size}건의 리포트를 새 그룹으로 묶습니다.`;
  }
  els.sprintGroupModal.classList.remove('hidden');
  setTimeout(() => {
    const input = els.sprintGroupForm.querySelector('input[name="name"]');
    if (input) input.focus();
  }, 0);
}

function closeSprintGroupModal() {
  if (els.sprintGroupModal) els.sprintGroupModal.classList.add('hidden');
}

// 선택한 composite key → 그 리포트의 현재 body·date 를 찾아 snapshot 으로 첨부.
// 본인 리포트는 state.allReports, peer 리포트는 state.team.merged.reports 에서 lookup.
function snapshotForKey(key) {
  const idx = key.indexOf(':');
  const owner = key.slice(0, idx);
  const report_id = Number(key.slice(idx + 1));
  let r;
  if (owner === '') {
    r = state.allReports.find((x) => x.id === report_id);
  } else {
    r = state.team.merged.reports.find((x) => x.owner === owner && x.id === report_id);
  }
  return {
    report_id,
    owner,
    snapshot_date: (r && r.report_date) || '',
    snapshot_body: (r && r.body) || '',
  };
}

if (els.sprintGroupForm) {
  els.sprintGroupForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = (new FormData(els.sprintGroupForm).get('name') || '').toString().trim();
    if (!name) return;
    const members = [...state.sprintReview.selected].map(snapshotForKey);
    try {
      await api('POST', '/api/sprint-groups', { name, members });
    } catch (err) {
      if (err && err.status === 409) {
        alert(`이미 존재하는 그룹 이름입니다: "${name}". 다른 이름을 사용해주세요.`);
      } else {
        alert('그룹 생성 실패: ' + (err && err.message));
      }
      return;
    }
    closeSprintGroupModal();
    state.sprintReview.mode = false;
    state.sprintReview.selected.clear();
    await loadSprintGroups();
    renderAllReportsView();
  });
}

if (els.sprintGroupModal) {
  els.sprintGroupModal.addEventListener('click', (e) => {
    if (e.target === els.sprintGroupModal) closeSprintGroupModal();
    if (e.target.matches('[data-close]')) closeSprintGroupModal();
  });
}

function openTeamReportViewer(r) {
  const m = document.getElementById('team-report-viewer-modal');
  if (!m) return;
  // Comment-only viewers see local reports here; r.owner is empty. Resolve to
  // the host's self-name so the comment-out → self-peer → comment-in loop has
  // a target to look up.
  const effectiveOwner = r.owner || (state.team.self && state.team.self.name) || '';
  document.getElementById('team-report-viewer-owner').textContent = effectiveOwner;
  document.getElementById('team-report-viewer-date').textContent = r.report_date || '';

  const catsEl = document.getElementById('team-report-viewer-cats');
  const scheds = r.schedules || [];
  const cats = r.categories || [];
  catsEl.innerHTML = cats.length
    ? `<span class="muted">카테고리</span> ${cats.map((c) => {
        const bg = c.color || '#9aa1ad';
        return `<span class="cat-tag mini" style="background:${escapeHtml(bg)};color:${inkOn(bg)};">${escapeHtml(c.name)}</span>`;
      }).join(' ')}`
    : '';

  const schedsEl = document.getElementById('team-report-viewer-scheds');
  schedsEl.innerHTML = scheds.length
    ? `<span class="muted">스케줄</span> ${scheds.map((s) => {
        const sCat = findCategoryForSchedule(s);
        const bg = (sCat && sCat.color) || '#1f5fc9';
        const statusAttr = s.status ? ` data-status="${escapeHtml(s.status)}"` : '';
        return `<span class="schedule-pill"${statusAttr} style="background:${escapeHtml(bg)};color:${inkOn(bg)};">${escapeHtml(s.title)}</span>`;
      }).join(' ')}`
    : '';

  const body = (r.body || '').trim();
  document.getElementById('team-report-viewer-body').innerHTML = body
    ? linkifyHtml(body)
    : '<span class="muted">(빈 본문)</span>';

  const attEl = document.getElementById('team-report-viewer-attachments');
  attEl.innerHTML = '';
  for (const a of (r.attachments || [])) {
    if (a.kind === 'upload') {
      // Peer-imported uploads carry peerHost/peerPort; local reports (e.g.,
      // comment-only viewer browsing this host's own reports) have neither,
      // so fall back to same-origin /uploads/.
      const link = document.createElement('a');
      link.className = 'att-chip';
      const base = (a.peerHost && a.peerPort)
        ? `http://${encodeURIComponent(a.peerHost)}:${Number(a.peerPort)}`
        : '';
      bindUploadAttachmentLink(link, a, base, '📎 ');
      attEl.appendChild(link);
    } else {
      // local_path attachments live on the peer's filesystem and aren't
      // reachable from here. Show as text-only with a hint.
      const span = document.createElement('span');
      span.className = 'att-chip-readonly';
      span.title = `원격 사용자 로컬 경로: ${a.path}`;
      span.textContent = `📁 ${a.display_name} (원격 로컬)`;
      attEl.appendChild(span);
    }
  }
  if (!r.attachments || r.attachments.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'muted';
    empty.style.fontSize = '12px';
    empty.textContent = '첨부 없음';
    attEl.appendChild(empty);
  }

  // Comments panel — track which report we're commenting on so the submit
  // handler can route to the right peer and report. For local reports viewed
  // by comment-only users, fall back to self.name (the host's own peer entry)
  // so submitTeamComment → /api/team/comment-out resolves a target.
  m.dataset.project = r.projectId || '';
  m.dataset.source = r.sourceId || '';
  m.dataset.owner = effectiveOwner;
  m.dataset.reportId = String(r.id);
  renderTeamCommentsList(r.comments || [], effectiveOwner);
  const inputEl = document.getElementById('team-comments-input');
  if (inputEl) inputEl.value = '';

  m.classList.remove('hidden');
}

function renderCommentsInto(listId, countId, comments, opts) {
  const list = document.getElementById(listId);
  const count = document.getElementById(countId);
  if (!list) return;
  const arr = comments || [];
  // editable=true → 본인이 작성한 코멘트에 「편집/삭제」 버튼
  // ackable=true  → 타인이 작성한 미확인 코멘트에 「확인」 버튼 (본인 리포트 모달 전용)
  // reportId=N    → ack 요청에 사용할 리포트 ID
  const editable = !!(opts && opts.editable);
  const ackable = !!(opts && opts.ackable);
  const owner = (opts && opts.owner) || '';
  const reportId = (opts && opts.reportId) || '';
  // selfName drives "본인 코멘트" matching for editable + ack visibility.
  // state.commenterName (from /api/auth/me) is the canonical author the server
  // uses for OUR posts — for canWrite users it's self.name, for COMMENT-only
  // IPs it's "외부(<ip>)". Falling back to state.team.self.name keeps older
  // call sites working before commenterName is loaded.
  const selfName = state.commenterName || (state.team.self && state.team.self.name) || '';
  list.innerHTML = '';
  if (count) count.textContent = arr.length > 0 ? `(${arr.length})` : '';
  if (arr.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '아직 코멘트가 없습니다';
    list.appendChild(li);
    return;
  }
  // Render in chronological order (oldest first).
  const ordered = arr.slice().sort((a, b) => {
    const ka = a.created_at || '';
    const kb = b.created_at || '';
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  for (const c of ordered) {
    const li = document.createElement('li');
    li.dataset.commentId = String(c.id);
    if (owner) li.dataset.owner = owner;
    if (reportId) li.dataset.reportId = String(reportId);
    if (c.acknowledged) li.classList.add('comment-acked');
    const head = document.createElement('div');
    head.className = 'team-comment-head';
    const author = document.createElement('span');
    author.className = 'team-comment-author';
    author.textContent = c.author || '?';
    const ts = document.createElement('span');
    ts.textContent = formatCommentTimestamp(c.created_at);
    head.appendChild(author);
    head.appendChild(ts);
    const body = document.createElement('div');
    body.className = 'team-comment-body';
    body.textContent = c.body || '';
    li.appendChild(head);
    li.appendChild(body);

    const actionParts = [];
    if (editable && ('mine' in c ? c.mine : selfName && c.author === selfName)) {
      actionParts.push('<button type="button" class="btn-link" data-action="edit-comment">편집</button>');
      actionParts.push('<button type="button" class="btn-link btn-link-danger" data-action="remove-comment">삭제</button>');
    }
    if (ackable && c.author !== selfName && !c.acknowledged) {
      actionParts.push('<button type="button" class="btn-link" data-action="ack-comment">확인</button>');
    }
    if (ackable && c.acknowledged) {
      actionParts.push('<span class="muted" style="font-size:11px;">확인됨</span>');
    }
    if (actionParts.length > 0) {
      const actions = document.createElement('div');
      actions.className = 'team-comment-actions';
      actions.innerHTML = actionParts.join('');
      li.appendChild(actions);
    }
    list.appendChild(li);
  }
}

function renderTeamCommentsList(comments, owner) {
  renderCommentsInto('team-comments-list', 'team-comments-count', comments, {
    editable: true,
    owner: owner || (document.getElementById('team-report-viewer-modal')?.dataset.owner || ''),
  });
}

function renderOwnReportComments(comments, reportId) {
  renderCommentsInto('report-comments-list', 'report-comments-count', comments, {
    editable: false,
    ackable: !state.reportFrozen && !!reportId,
    reportId: reportId || '',
  });
}

// SQLite stores datetime('now') in UTC as "YYYY-MM-DD HH:MM:SS". Convert to
// local "YYYY-MM-DD HH:MM:SS" so users see when they actually saw it.
function formatCommentTimestamp(s) {
  if (!s) return '';
  // Treat SQLite UTC strings ("YYYY-MM-DD HH:MM:SS") as UTC explicitly.
  const iso = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s)
    ? s.replace(' ', 'T') + 'Z'
    : s;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return s;
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function submitTeamComment() {
  const m = document.getElementById('team-report-viewer-modal');
  const input = document.getElementById('team-comments-input');
  const submitBtn = document.getElementById('team-comments-submit');
  if (!m || !input) return;
  const owner = m.dataset.owner || '';
  const reportId = Number(m.dataset.reportId);
  const body = input.value.trim();
  if (!owner || !reportId) {
    showToast('대상 리포트 정보 없음', 'error');
    return;
  }
  if (!body) {
    showToast('코멘트를 입력하세요', 'error');
    return;
  }
  if (submitBtn) submitBtn.disabled = true;
  try {
    if (m.dataset.source) return await projectComment('add', null, body);
    const res = await fetch('/api/team/comment-out', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ owner, report_id: reportId, body }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const detail = err.detail && typeof err.detail === 'string' ? err.detail
                   : err.detail && err.detail.error ? err.detail.error
                   : err.error || res.status;
      showToast(`코멘트 전송 실패: ${detail}`, 'error');
      return;
    }
    const data = await res.json().catch(() => ({}));
    input.value = '';
    showToast('코멘트가 전송되었습니다');

    // Optimistic update — append the comment to local merged cache and
    // re-render immediately. A's server already accepted it; the next
    // background sync will reconcile against canonical data. The author
    // string came back from A (resolved via IP), and we approximate the
    // timestamp client-side. formatCommentTimestamp() handles both ISO
    // and SQLite formats.
    const optimistic = {
      id: data.id || `local-${Date.now()}`,
      report_id: reportId,
      author: data.author || state.commenterName || (state.team.self && state.team.self.name) || '?',
      body,
      created_at: new Date().toISOString(),
      owner,
    };
    // Peer-imported reports live in state.team.merged.reports; local reports
    // (comment-only viewers commenting on this host's own reports) live in
    // state.allReports. Update whichever holds this id.
    const teamReport = state.team.merged.reports.find(
      (x) => x.id === reportId && x.owner === owner
    );
    const localReport = teamReport
      ? null
      : state.allReports.find((x) => x.id === reportId);
    const target = teamReport || localReport;
    if (target) {
      target.comments = [...(target.comments || []), optimistic];
      renderTeamCommentsList(target.comments, owner);
      if (state.scope === 'all-reports' && typeof renderAllReportsView === 'function') {
        renderAllReportsView();
      }
    }

    // Background sync to canonicalize without blocking the UI. For peer reports
    // we re-pull the team merge; for local reports we refresh state.allReports.
    (async () => {
      if (teamReport) {
        try { await fetch('/api/team/sync', { method: 'POST' }); } catch {}
        try { await loadTeamMerged(); } catch {}
      } else if (localReport) {
        try { state.allReports = await api('GET', '/api/reports'); } catch {}
        if (state.scope === 'all-reports' && typeof renderAllReportsView === 'function') {
          renderAllReportsView();
        }
      }
    })();
  } catch (e) {
    showToast(`코멘트 오류: ${e.message}`, 'error');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}
