// ---------- Team coworking UI ----------

state.team = {
  mode: 'OFF',
  self: { name: '', port: 0 },
  peers: [],
  lastSyncAt: null,
  pollTimer: null,
  merged: { categories: [], schedules: [], dependencies: [], reports: [] },
  mergedLoadedFor: null, // lastSyncAt that current merged data corresponds to
};

state.allReportsOwner = ''; // '' = all, '__self' = own only, '<peerName>' = that peer

// Keep archived/legacy data and the encrypted project feeds independent.
function mergeTeamViews() {
  const legacy = state.projectId ? null : state.team.legacy;
  const shared = state.team.shared;
  state.team.merged = Object.fromEntries(
    ['categories', 'schedules', 'reports', 'dependencies', 'groups', 'links'].map(key =>
      [key, (legacy?.[key] || []).concat(shared?.[key] || [])])
  );
}
function memberNames() {
  return [...new Set([...(state.projectId ? [] : state.team.peers.map(p => p.name)),
    ...(state.team.shared?.owners || [])])];
}

// Helper: should merged data (live team peers OR imported archived peers) be
// shown in integrated views? Returns true if the live team mode is ON, OR if
// at least one imported peer exists — imported peers are visible regardless
// of team mode so the archive survives even when team mode is off.
function teamOn() {
  if (state.team.shared?.owners.length) return true;
  if (state.projectId) return false;
  if (state.team.mode === 'ON') return true;
  if (state.archivedPeers && state.archivedPeers.length > 0) return true;
  return false;
}

// Helper: produce the owner suffix span for a team-owned item. Returns
// empty string for own items so renderers can blindly append the result.
function teamOwnerSuffix(owner) {
  if (!owner) return '';
  return `<span class="team-owner-suffix">${escapeHtml(owner)}</span>`;
}

async function loadTeamMerged() {
  try {
    const res = await fetch('/api/team/merged');
    if (!res.ok) return;
    const d = await res.json();
    if(state.projectId)return;
    state.team.legacy = {
      categories: d.categories || [],
      schedules: d.schedules || [],
      dependencies: d.dependencies || [],
      reports: d.reports || [],
    };
    mergeTeamViews();
    state.team.mergedLoadedFor = d.lastSyncAt || null;
    // Re-render anything currently visible so team data appears.
    if (typeof renderCategories === 'function') renderCategories();
    if (typeof renderCategoryView === 'function') renderCategoryView();
    if (typeof renderAllReportsView === 'function' && state.scope === 'all-reports') renderAllReportsView();
  } catch { /* network blip */ }
}

const teamEls = {
  toggleBtn:     document.getElementById('team-toggle-btn'),
  statusBtn:     document.getElementById('team-status-btn'),
  refreshTopbarBtn: document.getElementById('team-refresh-topbar-btn'),
  statusModal:   document.getElementById('team-status-modal'),
  statusSummary: document.getElementById('team-status-summary'),
  peerList:      document.getElementById('team-peer-status-list'),
  refreshNowBtn: document.getElementById('team-refresh-now-btn'),
  toastContainer: document.getElementById('toast-container'),
};

const TEAM_STATUS_LABELS = {
  ok: '연결됨', loading: '연결 중', fail: '연결 실패', timeout: '타임아웃',
};

function teamFormatTime(iso) {
  if (!iso) return '';
  try { return new Date(iso).toLocaleTimeString('ko-KR', { hour12: false }); }
  catch { return iso; }
}

function showToast(message, type = 'info', durationMs = 3000) {
  if (!teamEls.toastContainer) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  teamEls.toastContainer.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity 0.3s';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 320);
  }, durationMs);
}

let teamPrevSyncAt = null;
async function loadTeamState() {
  try {
    const res = await fetch('/api/team/state');
    if (!res.ok) return;
    applyTeamState(await res.json());
  } catch { /* network blip */ }
}

function applyTeamState(data) {
  state.team.mode = data.mode;
  if (data.self) state.team.self = data.self;
  if(state.projectId)return;
  state.team.peers = data.peers || [];
  state.team.lastSyncAt = data.lastSyncAt;

  teamEls.toggleBtn.textContent = `팀 전체계획 ${data.mode}`;
  teamEls.toggleBtn.classList.toggle('is-on', data.mode === 'ON');

  if (data.mode === 'ON') {
    teamEls.statusBtn.classList.remove('hidden');
    if (teamEls.refreshTopbarBtn) teamEls.refreshTopbarBtn.classList.remove('hidden');
    const total = state.team.peers.length;
    const okCount = state.team.peers.filter((p) => p.status === 'ok').length;
    const failed  = state.team.peers.filter((p) => p.status === 'fail' || p.status === 'timeout');
    teamEls.statusBtn.classList.toggle('has-failures', failed.length > 0);
    teamEls.statusBtn.textContent = total > 0 ? `상태 ${okCount}/${total}` : '상태';

    const allDone = total > 0 && state.team.peers.every((p) => p.status !== 'loading');
    if (allDone && data.lastSyncAt && data.lastSyncAt !== teamPrevSyncAt) {
      const failedNames = failed.map((p) => p.name).join(', ');
      if (failed.length === 0) {
        showToast(`팀원 ${total}명 동기화 완료`);
      } else if (okCount > 0) {
        showToast(`${okCount}명 동기화 완료 · 실패: ${failedNames}`);
      } else {
        showToast(`전원 연결 실패: ${failedNames}`, 'error');
      }
      teamPrevSyncAt = data.lastSyncAt;
    }
  } else {
    teamEls.statusBtn.classList.add('hidden');
    if (teamEls.refreshTopbarBtn) teamEls.refreshTopbarBtn.classList.add('hidden');
    teamPrevSyncAt = null;
  }

  renderTeamStatusModal();

  if (data.mode === 'ON' && !state.team.pollTimer) {
    // H-13: registerPoll 사용 — 탭 백그라운드 시 자동 정지.
    state.team.pollTimer = registerPoll(loadTeamState, 5000);
  } else if (data.mode === 'OFF' && state.team.pollTimer) {
    state.team.pollTimer.stop();
    // _polls 배열에 그대로 두면 visibilitychange 시 다시 살아남 — 제거.
    const idx = _polls.indexOf(state.team.pollTimer);
    if (idx >= 0) _polls.splice(idx, 1);
    state.team.pollTimer = null;
  }

  // Refresh merged data whenever the server's lastSyncAt advances. Also fetch
  // once on the first ON state observation. When OFF, we still load merged
  // if at least one archived peer exists — the server returns its imported
  // data and we want it visible regardless of team mode.
  if (data.mode === 'ON') {
    if (data.lastSyncAt && data.lastSyncAt !== state.team.mergedLoadedFor) {
      loadTeamMerged();
    }
  } else {
    // OFF + 보관된 팀원 있음 → 한 번 받아 와서 표시 유지
    if (state.archivedPeers && state.archivedPeers.length > 0) {
      loadTeamMerged();
    } else if (state.team.mergedLoadedFor !== null) {
      // OFF + 보관된 사람도 없음 → merged 비움
      state.team.legacy = null;
      mergeTeamViews();
      state.team.mergedLoadedFor = null;
      if (typeof renderCategories === 'function') renderCategories();
      if (typeof renderCategoryView === 'function') renderCategoryView();
      if (typeof renderAllReportsView === 'function' &&
          (state.scope === 'all-reports' || state.scope === 'sprint-review')) {
        renderAllReportsView();
      }
    }
  }
}

function renderTeamStatusModal() {
  if (!teamEls.peerList) return;
  const { peers, lastSyncAt } = state.team;
  teamEls.statusSummary.textContent = lastSyncAt
    ? `마지막 갱신: ${teamFormatTime(lastSyncAt)}`
    : '아직 갱신 전';
  teamEls.peerList.innerHTML = '';
  if (peers.length === 0) {
    const li = document.createElement('li');
    li.style.gridTemplateColumns = '1fr';
    li.className = 'muted';
    li.textContent = '등록된 팀원이 없습니다 (data/team_peers.csv 확인)';
    teamEls.peerList.appendChild(li);
    return;
  }
  for (const p of peers) {
    const li = document.createElement('li');
    const left = document.createElement('div');
    const nameDiv = document.createElement('div');
    nameDiv.className = 'team-peer-name';
    nameDiv.textContent = p.name;
    const hostDiv = document.createElement('div');
    hostDiv.className = 'team-peer-host';
    hostDiv.textContent = `${p.host || ''}:${p.port || ''}`;
    left.appendChild(nameDiv);
    left.appendChild(hostDiv);

    const stateLabel = document.createElement('span');
    stateLabel.className = `team-peer-state ${p.status}`;
    stateLabel.textContent = TEAM_STATUS_LABELS[p.status] || p.status;

    const time = document.createElement('span');
    time.className = 'team-peer-time';
    time.textContent = p.lastSuccessAt
      ? teamFormatTime(p.lastSuccessAt)
      : (p.lastError || '-');

    li.appendChild(left);
    li.appendChild(stateLabel);
    li.appendChild(time);
    teamEls.peerList.appendChild(li);
  }
}

async function toggleTeamMode() {
  try {
    const res = await fetch('/api/team/toggle', { method: 'POST' });
    if (!res.ok) { showToast('팀 모드 전환 실패', 'error'); return; }
    const data = await res.json();
    if (data.mode === 'ON') openTeamStatusModal();
    await loadTeamState();
  } catch (e) {
    showToast('팀 모드 전환 오류: ' + e.message, 'error');
  }
}

async function teamRefreshNow() {
  try {
    const res = await fetch('/api/team/sync', { method: 'POST' });
    if (!res.ok) { showToast('동기화 실패', 'error'); return; }
    await loadTeamState();
  } catch (e) {
    showToast('동기화 오류: ' + e.message, 'error');
  }
}

function openTeamStatusModal() {
  teamEls.statusModal.classList.remove('hidden');
  renderTeamStatusModal();
}
function closeTeamStatusModal() {
  teamEls.statusModal.classList.add('hidden');
}

// Sync the all-reports 담당자 dropdown options against the current peer list
// + own self.name. Hide the entire control when team mode is OFF (no peers
// to choose between). Preserve the current selection if the option still
// exists; otherwise fall back to "전체".
function syncAllReportsOwnerOptions() {
  const wrap = els.allReportsOwnerWrap;
  const sel = els.allReportsOwner;
  if (!wrap || !sel) return;
  if (!teamOn()) {
    wrap.classList.add('hidden');
    if (state.allReportsOwner) state.allReportsOwner = '';
    return;
  }
  wrap.classList.remove('hidden');

  const currentValue = state.allReportsOwner;
  const selfName = (state.team.self && state.team.self.name) || '';
  const peerNames = memberNames();

  sel.innerHTML = '';
  const opts = [
    { value: '', label: '전체' },
    { value: '__self', label: selfName ? `${selfName} (본인)` : '본인' },
    ...peerNames.map((n) => ({ value: n, label: n })),
  ];
  for (const o of opts) {
    const opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    sel.appendChild(opt);
  }
  sel.value = opts.some((o) => o.value === currentValue) ? currentValue : '';
  state.allReportsOwner = sel.value;
}

if (els.allReportsOwner) {
  els.allReportsOwner.addEventListener('change', () => {
    state.allReportsOwner = els.allReportsOwner.value;
    if (typeof renderAllReportsView === 'function') renderAllReportsView();
  });
}

// Mirrors syncAllReportsOwnerOptions, but for the 전체 간트 (scope === 'all')
// owner dropdown. Visible only when we're in 전체 간트 AND team mode is ON,
// since peers are the only thing to filter against. Resetting state.allOwner
// to '' when hidden keeps stale selections from leaking back when the user
// returns to 전체 간트.
function syncAllOwnerOptions() {
  const wrap = els.allOwnerWrap;
  const sel = els.allOwner;
  if (!wrap || !sel) return;
  const shouldShow = state.scope === 'all' && teamOn();
  if (!shouldShow) {
    wrap.classList.add('hidden');
    if (state.allOwner) state.allOwner = '';
    return;
  }
  wrap.classList.remove('hidden');

  const currentValue = state.allOwner;
  const selfName = (state.team.self && state.team.self.name) || '';
  const peerNames = memberNames();

  sel.innerHTML = '';
  const opts = [
    { value: '', label: '전체' },
    { value: '__self', label: selfName ? `${selfName} (본인)` : '본인' },
    ...peerNames.map((n) => ({ value: n, label: n })),
  ];
  for (const o of opts) {
    const opt = document.createElement('option');
    opt.value = o.value;
    opt.textContent = o.label;
    sel.appendChild(opt);
  }
  sel.value = opts.some((o) => o.value === currentValue) ? currentValue : '';
  state.allOwner = sel.value;
}

if (els.allOwner) {
  els.allOwner.addEventListener('change', () => {
    state.allOwner = els.allOwner.value;
    state.memberCategory = null;
    renderCategories();
    renderCategoryView();
  });
}

// Team server-side events: peer CSV reloads, peer-update broadcasts received,
// CSV validation errors. Polled every 8s regardless of toggle state. The first
// poll only catches up `seq` so already-buffered events from before this page
// loaded don't all dump as toasts.
let teamEventSeq = 0;
let teamEventInitial = true;
async function pollTeamEvents() {
  try {
    const res = await fetch(`/api/team/events?since=${teamEventSeq}`);
    if (!res.ok) return;
    const { events: list, latestSeq } = await res.json();
    if (typeof latestSeq === 'number') teamEventSeq = Math.max(teamEventSeq, latestSeq);
    if (teamEventInitial) {
      teamEventInitial = false;
      return;
    }
    for (const ev of list) handleTeamEvent(ev);
  } catch { /* network blip */ }
}

function handleTeamEvent(ev) {
  // db_changed 는 본인 서버에서 어떤 mutating 응답이 성공할 때마다 emit.
  // 즉시 version 비교 → 변경됐으면 refresh. 가장 빠른 반응 경로 (~50ms).
  // 3초 폴링은 SSE 가 끊겼을 때 안전망 역할.
  if (ev.kind === 'db_changed') {
    const personalChange = ev.detail?.source === 'personal';
    if (personalChange && state.editingReportId && !els.reportModal.classList.contains('hidden') &&
        !els.reportModal.inert) {
      const id = state.editingReportId;
      api('GET', '/api/reports/' + id).then(report => {
        if (state.editingReportId === id && !els.reportModal.inert)
          renderAttachmentList(report.attachments);
      }).catch(() => {});
    }
    if (typeof checkAndReloadIfChanged === 'function') checkAndReloadIfChanged(personalChange);
    return;
  }
  if (ev.kind === 'csv_reload') {
    showToast('peer 목록 갱신됨', 'info', 2500);
    refreshTeamManageListIfOpen();
  } else if (ev.kind === 'peer_update_received') {
    const origin = ev.detail.origin || '?';
    const names = (ev.detail.entries || []).map((e) => e.name).join(', ');
    showToast(`${origin}이(가) '${names}'의 정보를 갱신했습니다`, 'info', 4000);
    refreshTeamManageListIfOpen();
  } else if (ev.kind === 'peer_remove_received') {
    const origin = ev.detail.origin || '?';
    const names = (ev.detail.names || []).join(', ');
    showToast(`${origin}이(가) '${names}'을(를) 삭제했습니다`, 'info', 4000);
    refreshTeamManageListIfOpen();
  } else if (ev.kind === 'csv_validation_error') {
    const errs = (ev.detail.errors || [])
      .map((e) => `${e.line}행: ${e.message}`)
      .slice(0, 3)
      .join(' · ');
    showToast(`CSV 검증 실패 — ${errs}`, 'error', 6000);
  } else if (ev.kind === 'comment_received') {
    const author = ev.detail.author || '?';
    const preview = ev.detail.bodyPreview || '';
    const reportId = ev.detail.report_id;
    showToast(`${author}이(가) 리포트에 코멘트를 남겼습니다: ${preview}`, 'info', 5000);
    refreshAfterCommentEvent(reportId);
  } else if (ev.kind === 'comment_edited') {
    const author = ev.detail.author || '?';
    const preview = ev.detail.bodyPreview || '';
    const reportId = ev.detail.report_id;
    showToast(`${author} 코멘트 수정됨: ${preview}`, 'info', 4000);
    refreshAfterCommentEvent(reportId);
  } else if (ev.kind === 'comment_removed') {
    const author = ev.detail.author || '?';
    const reportId = ev.detail.report_id;
    showToast(`${author}이(가) 코멘트를 삭제했습니다`, 'info', 4000);
    refreshAfterCommentEvent(reportId);
  } else if (ev.kind === 'task_request_received') {
    const sender = ev.detail.sender || '?';
    const preview = ev.detail.bodyPreview || '';
    const dl = ev.detail.deadline ? ` (기한: ${ev.detail.deadline})` : '';
    showToast(`${sender}이(가) 업무를 요청했습니다${dl}: ${preview}`, 'info', 6000);
    // Pending count changed — refresh launcher / choice badges.
    refreshInboundPendingBadge();
    // If the inbound list modal is open, refresh it inline.
    if (taskInboundEls && taskInboundEls.modal &&
        !taskInboundEls.modal.classList.contains('hidden')) {
      loadAndRenderInbound().catch(() => {});
    }
  } else if (ev.kind === 'task_request_responded') {
    const responder = ev.detail.responder || '?';
    const status = ev.detail.status || '';
    const label = TASK_STATUS_LABEL ? (TASK_STATUS_LABEL[status] || status) : status;
    const preview = ev.detail.bodyPreview ? ` — ${ev.detail.bodyPreview}` : '';
    showToast(`${responder}: ${label}${preview}`, 'info', 5000);
    // If outbound list modal is open, refresh inline (status border updates).
    // The push has already updated local DB via /task-response-in so a plain
    // load-and-render is enough — no need to also pull.
    if (taskEls.outboundModal && !taskEls.outboundModal.classList.contains('hidden')) {
      loadAndRenderOutbound().catch(() => {});
    }
  }
}

// On any comment_* event, freshen our own data (own reports' comments[] now
// changed in our DB) and re-render whichever surface might display them.
async function refreshAfterCommentEvent(reportId) {
  try { await loadAllReports(); } catch {}
  if (state.scope === 'all-reports' && typeof renderAllReportsView === 'function') {
    renderAllReportsView();
  }
  if (state.editingReportId === Number(reportId) &&
      els.reportModal && !els.reportModal.classList.contains('hidden')) {
    await refreshOwnReportComments(reportId);
  }
}

async function refreshOwnReportComments(reportId) {
  try {
    const r = await api('GET', `/api/reports/${reportId}`);
    if (r && Array.isArray(r.comments) && state.editingReportId === Number(reportId)) {
      renderOwnReportComments(r.comments, reportId);
    }
  } catch { /* ignore — toast already informed user */ }
}

function refreshTeamManageListIfOpen() {
  if (teamManageEls && teamManageEls.modal &&
      !teamManageEls.modal.classList.contains('hidden') &&
      typeof refreshTeamManageList === 'function') {
    refreshTeamManageList();
  }
}

// Real-time team events via Server-Sent Events. Falls back to polling if
// EventSource init fails (very rare on modern browsers — kept as defense).
let teamEventSource = null;
function startTeamEventStream() {
  if (teamEventSource) return;
  try {
    teamEventSource = new EventSource('/api/team/events-stream');
    teamEventSource.addEventListener('message', (e) => {
      try { handleTeamEvent(JSON.parse(e.data)); }
      catch { /* malformed event payload — ignore */ }
    });
    // EventSource auto-reconnects on transient errors, so no error handler.
  } catch (e) {
    console.warn('[team] SSE 연결 실패 — 폴링 폴백:', e && e.message);
    registerPoll(pollTeamEvents, 5000); // H-13
    pollTeamEvents();
  }
}
startTeamEventStream();

teamEls.toggleBtn.addEventListener('click', toggleTeamMode);
teamEls.statusBtn.addEventListener('click', openTeamStatusModal);
teamEls.refreshNowBtn.addEventListener('click', teamRefreshNow);
if (teamEls.refreshTopbarBtn) {
  teamEls.refreshTopbarBtn.addEventListener('click', teamRefreshNow);
}
teamEls.statusModal.addEventListener('click', (e) => {
  if (e.target === teamEls.statusModal || e.target.matches('[data-close]')) {
    closeTeamStatusModal();
  }
});

const teamReportViewerModal = document.getElementById('team-report-viewer-modal');
if (teamReportViewerModal) {
  teamReportViewerModal.addEventListener('click', (e) => {
    if (e.target === teamReportViewerModal || e.target.matches('[data-close]')) {
      teamReportViewerModal.classList.add('hidden');
    }
  });
}

const teamCommentsSubmitBtn = document.getElementById('team-comments-submit');
if (teamCommentsSubmitBtn) {
  teamCommentsSubmitBtn.addEventListener('click', submitTeamComment);
}

// Edit/delete on own comments inside the team report viewer modal. Single
// delegated listener — renderCommentsInto wipes the list on each render so
// per-row listeners would leak.
// "확인" button on received comments inside the OWN report modal. Local
// action — POST /api/reports/:rid/comments/:cid/ack to flip acknowledged
// flag, then optimistically update local state so the unread indicator
// drops without a full reload.
const reportCommentsListEl = document.getElementById('report-comments-list');
if (reportCommentsListEl) {
  reportCommentsListEl.addEventListener('click', async (e) => {
    if (!e.target.matches('button[data-action="ack-comment"]')) return;
    const li = e.target.closest('li[data-comment-id]');
    if (!li) return;
    const commentId = Number(li.dataset.commentId);
    const reportId = Number(li.dataset.reportId);
    if (!commentId || !reportId || state.reportFrozen || reportId !== state.editingReportId) return;
    try {
      const res = await fetch(`/api/reports/${reportId}/comments/${commentId}/ack`, {
        method: 'POST',
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(`확인 실패: ${err.error || res.status}`, 'error');
        return;
      }
      // Optimistic local update — flip acknowledged in state.allReports[].comments[].
      const r = (state.allReports || []).find((x) => x.id === reportId);
      if (r && Array.isArray(r.comments)) {
        const idx = r.comments.findIndex((c) => Number(c.id) === commentId);
        if (idx >= 0) r.comments[idx] = { ...r.comments[idx], acknowledged: 1 };
        if (state.editingReportId === reportId) renderOwnReportComments(r.comments, reportId);
        if (state.scope === 'all-reports') renderAllReportsView();
      }
    } catch (e) {
      showToast(`확인 오류: ${e.message}`, 'error');
    }
  });
}

const teamCommentsListEl = document.getElementById('team-comments-list');
if (teamCommentsListEl) {
  teamCommentsListEl.addEventListener('click', async (e) => {
    const li = e.target.closest('li[data-comment-id]');
    if (!li) return;
    const commentId = Number(li.dataset.commentId);
    const owner = li.dataset.owner || '';

    if (e.target.matches('button[data-action="edit-comment"]')) {
      enterCommentEditMode(li);
      return;
    }
    if (e.target.matches('button[data-action="cancel-comment"]')) {
      // Revert to the canonical render via the cached merged report.
      const reportId = Number(document.getElementById('team-report-viewer-modal')?.dataset.reportId || 0);
      const r = state.team.merged.reports.find((x) => x.id === reportId && x.owner === owner);
      if (r) renderTeamCommentsList(r.comments || [], owner);
      return;
    }
    if (e.target.matches('button[data-action="save-comment"]')) {
      const ta = li.querySelector('.team-comment-edit-input');
      const newBody = ta ? ta.value.trim() : '';
      if (!newBody) { showToast('내용을 입력하세요', 'error'); return; }
      await saveCommentEdit(owner, commentId, newBody);
      return;
    }
    if (e.target.matches('button[data-action="remove-comment"]')) {
      if (!confirm('이 코멘트를 삭제할까요?')) return;
      await removeOwnComment(owner, commentId);
      return;
    }
  });
}

function enterCommentEditMode(li) {
  const body = li.querySelector('.team-comment-body');
  const actions = li.querySelector('.team-comment-actions');
  if (!body) return;
  const original = body.textContent || '';
  const wrapper = document.createElement('div');
  wrapper.className = 'team-comment-edit-wrapper';
  wrapper.innerHTML =
    '<textarea class="team-comment-edit-input" rows="3"></textarea>' +
    '<div class="team-comment-edit-actions">' +
      '<button type="button" class="btn" data-action="cancel-comment">취소</button>' +
      '<button type="button" class="btn btn-primary" data-action="save-comment">저장</button>' +
    '</div>';
  wrapper.querySelector('textarea').value = original;
  body.replaceWith(wrapper);
  if (actions) actions.style.display = 'none';
  wrapper.querySelector('textarea').focus();
}

async function saveCommentEdit(owner, commentId, newBody) {
  if ($('#team-report-viewer-modal').dataset.source) return projectComment('edit', commentId, newBody);
  try {
    const res = await fetch('/api/team/comment-edit-out', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ owner, comment_id: commentId, body: newBody }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const detail = err.detail && err.detail.error || err.error || res.status;
      showToast(`코멘트 수정 실패: ${detail}`, 'error');
      return;
    }
    showToast('코멘트가 수정되었습니다');
    // Optimistic update — patch whichever store holds this report.
    const reportId = Number(document.getElementById('team-report-viewer-modal')?.dataset.reportId || 0);
    const teamReport = state.team.merged.reports.find((x) => x.id === reportId && x.owner === owner);
    const localReport = teamReport ? null : state.allReports.find((x) => x.id === reportId);
    const target = teamReport || localReport;
    if (target && Array.isArray(target.comments)) {
      target.comments = target.comments.map((c) =>
        Number(c.id) === Number(commentId) ? { ...c, body: newBody } : c
      );
      renderTeamCommentsList(target.comments, owner);
      if (state.scope === 'all-reports') renderAllReportsView();
    }
    (async () => {
      if (teamReport) {
        try { await fetch('/api/team/sync', { method: 'POST' }); } catch {}
        try { await loadTeamMerged(); } catch {}
      } else if (localReport) {
        try { state.allReports = await api('GET', '/api/reports'); } catch {}
        if (state.scope === 'all-reports') renderAllReportsView();
      }
    })();
  } catch (e) {
    showToast(`코멘트 수정 오류: ${e.message}`, 'error');
  }
}

async function removeOwnComment(owner, commentId) {
  if ($('#team-report-viewer-modal').dataset.source) return projectComment('delete', commentId);
  try {
    const res = await fetch('/api/team/comment-remove-out', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ owner, comment_id: commentId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      const detail = err.detail && err.detail.error || err.error || res.status;
      showToast(`코멘트 삭제 실패: ${detail}`, 'error');
      return;
    }
    showToast('코멘트가 삭제되었습니다');
    const reportId = Number(document.getElementById('team-report-viewer-modal')?.dataset.reportId || 0);
    const teamReport = state.team.merged.reports.find((x) => x.id === reportId && x.owner === owner);
    const localReport = teamReport ? null : state.allReports.find((x) => x.id === reportId);
    const target = teamReport || localReport;
    if (target && Array.isArray(target.comments)) {
      target.comments = target.comments.filter((c) => Number(c.id) !== Number(commentId));
      renderTeamCommentsList(target.comments, owner);
      if (state.scope === 'all-reports') renderAllReportsView();
    }
    (async () => {
      if (teamReport) {
        try { await fetch('/api/team/sync', { method: 'POST' }); } catch {}
        try { await loadTeamMerged(); } catch {}
      } else if (localReport) {
        try { state.allReports = await api('GET', '/api/reports'); } catch {}
        if (state.scope === 'all-reports') renderAllReportsView();
      }
    })();
  } catch (e) {
    showToast(`코멘트 삭제 오류: ${e.message}`, 'error');
  }
}

// ───── Team peer management modal (CRUD + CSV bulk import) ─────
