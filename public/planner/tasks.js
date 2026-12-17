// ───── Task request (업무 요청) ─────

const TASK_REQUEST_DEFAULT_BODY = '업무를 최대한 명확하게 작성 바랍니다';

const taskEls = {
  launcher:        document.getElementById('task-request-launcher'),
  choiceModal:     document.getElementById('task-choice-modal'),
  composeChoice:   document.getElementById('task-choice-compose'),
  outboundChoice:  document.getElementById('task-choice-outbound'),
  inboundChoice:   document.getElementById('task-choice-inbound'),
  requestModal:    document.getElementById('task-request-modal'),
  outboundModal:   document.getElementById('task-outbound-modal'),
  outboundList:    document.getElementById('task-outbound-list'),
  outboundCount:   document.getElementById('task-outbound-count'),
  outboundRefresh: document.getElementById('task-outbound-refresh'),
  outboundSelectAll:    document.getElementById('task-outbound-select-all'),
  outboundDelSelected:  document.getElementById('task-outbound-delete-selected'),
  recipientsBox:   document.getElementById('task-request-recipients'),
  recipientCount:  document.getElementById('task-request-recipient-count'),
  selectAll:       document.getElementById('task-request-select-all'),
  body:            document.getElementById('task-request-body'),
  deadlineDate:    document.getElementById('task-request-deadline-date'),
  deadlineHour:    document.getElementById('task-request-deadline-hour'),
  deadlineMinute:  document.getElementById('task-request-deadline-minute'),
  deadlineClear:   document.getElementById('task-request-deadline-clear'),
  files:           document.getElementById('task-request-files'),
  fileList:        document.getElementById('task-request-file-list'),
  submitBtn:       document.getElementById('task-request-submit'),
};

// Populate hour (00..23) and minute (5-min steps) selects once.
(function fillDeadlineSelects() {
  const pad = (n) => String(n).padStart(2, '0');
  if (taskEls.deadlineHour && taskEls.deadlineHour.options.length === 0) {
    for (let h = 0; h < 24; h++) {
      const opt = document.createElement('option');
      opt.value = pad(h); opt.textContent = pad(h);
      taskEls.deadlineHour.appendChild(opt);
    }
  }
  if (taskEls.deadlineMinute && taskEls.deadlineMinute.options.length === 0) {
    for (let m = 0; m < 60; m += 5) {
      const opt = document.createElement('option');
      opt.value = pad(m); opt.textContent = pad(m);
      taskEls.deadlineMinute.appendChild(opt);
    }
  }
})();

let taskPendingFiles = [];
// When set, the next submit is a 다시 요청 — backend should copy the prior
// thread's comments into the newly-created outbound rows (and forward the
// same to the recipient so their inbound row mirrors it).
let taskReissueFromGroupId = null;

function openTaskChoiceModal() {
  if (!taskEls.choiceModal) return;
  // 「요청할 업무」 는 팀 전체계획 ON 일 때만 활성. cross-peer 전송이
  // 필요하기 때문. 「요청한/받은 업무」 는 로컬 DB 조회라 OFF 에서도
  // 그대로 열람 가능.
  const teamOn = state.team && state.team.mode === 'ON';
  if (taskEls.composeChoice) {
    taskEls.composeChoice.disabled = !teamOn;
    taskEls.composeChoice.title = teamOn
      ? '새 업무를 요청 작성'
      : '팀 전체계획을 ON 으로 켜야 사용할 수 있습니다';
  }
  taskEls.choiceModal.classList.remove('hidden');
}
function closeTaskChoiceModal() {
  if (taskEls.choiceModal) taskEls.choiceModal.classList.add('hidden');
}

function openTaskRequestModal() {
  if (!taskEls.requestModal) return;
  populateTaskRecipients();
  taskEls.body.value = TASK_REQUEST_DEFAULT_BODY;
  taskEls.deadlineDate.value = '';
  if (taskEls.deadlineHour) taskEls.deadlineHour.value = '09';
  if (taskEls.deadlineMinute) taskEls.deadlineMinute.value = '00';
  taskPendingFiles = [];
  renderTaskFileList();
  // Fresh open — hide the history pane and shrink the modal back.
  setTaskRequestHistoryMode(null);
  taskReissueFromGroupId = null;
  taskEls.requestModal.classList.remove('hidden');
}

// Toggle the optional "이전 응답 / 코멘트" right pane. groupOrNull = the
// group object when re-issuing (shows pane); null for fresh compose (hide).
function setTaskRequestHistoryMode(group) {
  const card = taskEls.requestModal && taskEls.requestModal.querySelector('.task-request-card');
  const grid = taskEls.requestModal && taskEls.requestModal.querySelector('.task-request-grid');
  const right = document.getElementById('task-request-history');
  const titleEl = document.getElementById('task-request-title');
  if (!card || !grid || !right) return;
  if (!group) {
    right.classList.add('hidden');
    grid.classList.remove('with-history');
    card.classList.remove('with-history');
    if (titleEl) titleEl.textContent = '업무 요청 작성';
    return;
  }
  // Re-issue mode — collect the comments from this group's outbound rows.
  // Each outbound row in this group has its own comments[]; combine all
  // (sorted by created_at). We'll fetch them via /api/tasks/:id since the
  // group cached object does not currently include per-row comments.
  right.classList.remove('hidden');
  grid.classList.add('with-history');
  card.classList.add('with-history');
  if (titleEl) titleEl.textContent = '업무 다시 요청';
  loadAndRenderReissueHistory(group);
}

async function loadAndRenderReissueHistory(group) {
  const list = document.getElementById('task-request-history-list');
  if (!list) return;
  list.innerHTML = '<li class="empty">불러오는 중...</li>';
  // Fetch comments for each row in the group. Rows may have come from
  // disparate recipients; we tag each comment with the recipient name so
  // the user can tell who wrote what.
  const all = [];
  await Promise.all((group.rowIds || []).map(async (rid) => {
    try {
      const r = await fetch(`/api/tasks/${rid}`);
      if (!r.ok) return;
      const data = await r.json();
      const recipient = data.recipient || '?';
      for (const c of (data.comments || [])) {
        all.push({ ...c, recipient });
      }
    } catch { /* ignore single-row errors */ }
  }));
  all.sort((a, b) => {
    const ka = a.created_at || ''; const kb = b.created_at || '';
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  // Reuse the comments list rendering (read-only), but tweak so the body
  // also shows which recipient this came from.
  list.innerHTML = '';
  if (all.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '코멘트 없음';
    list.appendChild(li);
    return;
  }
  for (const c of all) {
    const li = document.createElement('li');
    const head = document.createElement('div');
    head.className = 'team-comment-head';
    const author = document.createElement('span');
    author.className = 'team-comment-author';
    author.textContent = `${c.recipient} → ${c.author}`;
    const ts = document.createElement('span');
    ts.textContent = formatCommentTimestamp(c.created_at);
    head.appendChild(author);
    head.appendChild(ts);
    const body = document.createElement('div');
    body.className = 'team-comment-body';
    body.textContent = c.body || '';
    li.appendChild(head);
    li.appendChild(body);
    // Recipient-proposed deadline — render with a 「수락」 button that
    // pushes the value into the left compose form's deadline fields.
    if (c.proposed_deadline) {
      const row = document.createElement('div');
      row.className = 'task-history-proposed';
      row.innerHTML =
        '<span class="task-history-proposed-label">제안 기한</span>' +
        `<span class="task-history-proposed-value">${escapeHtml(c.proposed_deadline)}</span>` +
        '<button type="button" class="btn task-history-proposed-apply">수락</button>';
      row.querySelector('button').addEventListener('click', () => {
        applyProposedDeadlineToCompose(c.proposed_deadline);
      });
      li.appendChild(row);
    }
    list.appendChild(li);
  }
}

// Copy a "YYYY-MM-DD HH:MM" string into the compose form's deadline date /
// hour / minute selects. Minutes are snapped to the 5-min grid the picker
// uses.
function applyProposedDeadlineToCompose(s) {
  const m = String(s || '').match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (!m) {
    showToast('기한 형식이 올바르지 않습니다', 'error');
    return;
  }
  taskEls.deadlineDate.value = m[1];
  if (taskEls.deadlineHour) taskEls.deadlineHour.value = String(m[2] || '09').padStart(2, '0');
  if (taskEls.deadlineMinute && m[3] != null) {
    const mm = Math.round(Number(m[3]) / 5) * 5;
    const clamped = Math.min(55, Math.max(0, mm));
    taskEls.deadlineMinute.value = String(clamped).padStart(2, '0');
  }
  showToast(`기한을 ${m[1]} ${(m[2]||'09').padStart(2,'0')}:${(m[3]||'00').padStart(2,'0')} 으로 적용했습니다`, 'info', 2500);
}
function closeTaskRequestModal() {
  if (taskEls.requestModal) taskEls.requestModal.classList.add('hidden');
  setTaskRequestHistoryMode(null);
}

async function populateTaskRecipients() {
  taskEls.recipientsBox.innerHTML = '<div class="empty">불러오는 중...</div>';
  let peers = [];
  try {
    const res = await fetch('/api/team/peers');
    if (res.ok) {
      const data = await res.json();
      peers = (data.peers || []).filter((p) => !p.isSelf);
    }
  } catch { /* network blip */ }
  taskEls.recipientsBox.innerHTML = '';
  if (peers.length === 0) {
    taskEls.recipientsBox.innerHTML = '<div class="empty">등록된 팀원이 없습니다 (팀원 관리에서 추가 필요)</div>';
    taskEls.recipientCount.textContent = '';
    if (taskEls.selectAll) taskEls.selectAll.checked = false;
    updateTaskSubmitDisabled();
    return;
  }
  for (const p of peers) {
    const id = `task-recip-${p.name}`;
    const wrap = document.createElement('label');
    wrap.htmlFor = id;
    wrap.innerHTML = `<input type="checkbox" id="${id}" data-recipient="${escapeHtml(p.name)}" /> <span>${escapeHtml(p.name)}</span>`;
    taskEls.recipientsBox.appendChild(wrap);
  }
  taskEls.recipientsBox.querySelectorAll('input[type=checkbox]').forEach((cb) => {
    cb.addEventListener('change', () => {
      updateTaskRecipientCount();
      updateTaskSelectAllState();
      updateTaskSubmitDisabled();
    });
  });
  if (taskEls.selectAll) taskEls.selectAll.checked = false;
  updateTaskRecipientCount();
  updateTaskSubmitDisabled();
}

function selectedRecipientNames() {
  return Array.from(
    taskEls.recipientsBox.querySelectorAll('input[type=checkbox]:checked')
  ).map((cb) => cb.dataset.recipient);
}

function updateTaskRecipientCount() {
  const total = taskEls.recipientsBox.querySelectorAll('input[type=checkbox]').length;
  const sel = selectedRecipientNames().length;
  taskEls.recipientCount.textContent = total > 0 ? `(${sel} / ${total})` : '';
}

function updateTaskSelectAllState() {
  if (!taskEls.selectAll) return;
  const all = taskEls.recipientsBox.querySelectorAll('input[type=checkbox]');
  if (all.length === 0) { taskEls.selectAll.checked = false; return; }
  const sel = selectedRecipientNames().length;
  taskEls.selectAll.checked = sel === all.length;
  taskEls.selectAll.indeterminate = sel > 0 && sel < all.length;
}

function updateTaskSubmitDisabled() {
  if (!taskEls.submitBtn) return;
  const sel = selectedRecipientNames().length;
  const body = (taskEls.body.value || '').trim();
  taskEls.submitBtn.disabled = sel === 0 || !body;
}

function renderTaskFileList() {
  if (!taskEls.fileList) return;
  taskEls.fileList.innerHTML = '';
  taskPendingFiles.forEach((entry, idx) => {
    const li = document.createElement('li');
    const sizeKb = (entry.file.size / 1024).toFixed(0);
    li.innerHTML = `${escapeHtml(entry.displayName)} <span class="muted">(${sizeKb} KB)</span> <button type="button" class="remove-file" data-idx="${idx}" title="제거">×</button>`;
    taskEls.fileList.appendChild(li);
  });
}

if (taskEls.launcher) {
  taskEls.launcher.addEventListener('click', openTaskChoiceModal);
}
if (taskEls.choiceModal) {
  taskEls.choiceModal.addEventListener('click', (e) => {
    if (e.target === taskEls.choiceModal || e.target.matches('[data-close]')) {
      closeTaskChoiceModal();
    }
  });
}
if (taskEls.composeChoice) {
  taskEls.composeChoice.addEventListener('click', () => {
    closeTaskChoiceModal();
    openTaskRequestModal();
  });
}
if (taskEls.outboundChoice) {
  taskEls.outboundChoice.addEventListener('click', async () => {
    closeTaskChoiceModal();
    await openTaskOutboundModal();
  });
}
if (taskEls.inboundChoice) {
  taskEls.inboundChoice.addEventListener('click', async () => {
    closeTaskChoiceModal();
    await openTaskInboundModal();
  });
}
if (taskEls.outboundModal) {
  taskEls.outboundModal.addEventListener('click', (e) => {
    if (e.target === taskEls.outboundModal || e.target.matches('[data-close]')) {
      taskEls.outboundModal.classList.add('hidden');
    }
  });
}
if (taskEls.outboundRefresh) {
  taskEls.outboundRefresh.addEventListener('click', syncAndRenderOutbound);
}

async function openTaskOutboundModal() {
  if (!taskEls.outboundModal) return;
  taskEls.outboundModal.classList.remove('hidden');
  await syncAndRenderOutbound();
}

// Pull-style reconcile + render. Runs sync-outbound (best-effort across all
// peers; offline peers don't break it) so that responses pushed earlier
// while we were unreachable still show up. Sync errors are logged but
// don't block rendering — we still show whatever's in our local DB.
async function syncAndRenderOutbound() {
  try {
    await fetch('/api/tasks/sync-outbound', { method: 'POST' });
  } catch (e) {
    // network failure of the sync itself — fine, fall through
  }
  await loadAndRenderOutbound();
}

// Group raw outbound rows by group_id (1 logical request = N rows, one per
// recipient). Each group becomes a card that lists all recipients and the
// shared body / deadline / attachments.
// Cached groups from the last render — lookup table for re-issue clicks.
let lastOutboundGroups = [];

async function loadAndRenderOutbound() {
  if (!taskEls.outboundList) return;
  taskEls.outboundList.innerHTML = '<div class="empty">불러오는 중...</div>';
  let rows = [];
  try {
    const res = await fetch('/api/tasks/outbound');
    if (res.ok) rows = await res.json();
  } catch (e) {
    taskEls.outboundList.innerHTML = `<div class="empty">불러오기 실패: ${escapeHtml(e.message)}</div>`;
    lastOutboundGroups = [];
    resetTaskOutboundSelection();
    return;
  }
  // Group by group_id (fallback: row id) — one request to N recipients
  // creates N rows sharing a group_id. Each recipient may have their own
  // status + comments, so we track them per-recipient inside the group.
  const groups = new Map();
  for (const r of rows) {
    const key = r.group_id || `solo-${r.id}`;
    if (!groups.has(key)) {
      groups.set(key, {
        groupId: key,
        body: r.body,
        deadline: r.deadline,
        created_at: r.created_at,
        recipients: [],
        attachments: r.attachments || [],
        rowIds: [],
        recipientStatus: {},   // recipient → status
        recipientComments: {}, // recipient → array of comments
      });
    }
    const g = groups.get(key);
    g.recipients.push(r.recipient);
    g.rowIds.push(r.id);
    g.recipientStatus[r.recipient] = r.status || 'pending';
    g.recipientComments[r.recipient] = r.comments || [];
  }
  const ordered = Array.from(groups.values()).sort((a, b) =>
    a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0
  );
  if (taskEls.outboundCount) {
    taskEls.outboundCount.textContent = ordered.length > 0 ? `(${ordered.length}건)` : '';
  }
  lastOutboundGroups = ordered;
  if (ordered.length === 0) {
    taskEls.outboundList.innerHTML = '<div class="empty">아직 보낸 업무 요청이 없습니다</div>';
    resetTaskOutboundSelection();
    return;
  }
  taskEls.outboundList.innerHTML = '';
  for (const g of ordered) {
    const item = document.createElement('div');
    // Aggregate group status for the right-edge color: rejected > adjusted >
    // accepted > pending (worst case wins so requester sees red if any
    // recipient pushed back).
    const statuses = new Set(Object.values(g.recipientStatus));
    let aggregate = 'pending';
    if (statuses.has('rejected')) aggregate = 'rejected';
    else if (statuses.has('adjusted')) aggregate = 'adjusted';
    else if (statuses.has('accepted') && statuses.size === 1) aggregate = 'accepted';
    else if (statuses.has('accepted')) aggregate = 'pending'; // partial accept
    item.className = `task-outbound-item status-${aggregate}`;
    const recipientsHtml = g.recipients
      .map((r) => {
        const s = g.recipientStatus[r] || 'pending';
        const label = { pending: '', accepted: '✓', adjusted: '↺', rejected: '✕' }[s] || '';
        const cls = `task-outbound-recipient-pill task-recipient-${s}`;
        return `<span class="${cls}" title="상태: ${s}">${escapeHtml(r)}${label ? ' ' + label : ''}</span>`;
      })
      .join('');
    const attachmentsHtml = (g.attachments || [])
      .map((a) => {
        if (a.kind === 'upload') {
          return uploadAttachmentLinkHtml(a, { className: 'att-chip', prefix: '📎 ' });
        }
        return `<span class="att-chip" title="${escapeHtml(a.path)}">📁 ${escapeHtml(a.display_name)}</span>`;
      }).join('');
    const dlHtml = g.deadline
      ? `<span class="task-outbound-item-deadline">기한 ${escapeHtml(g.deadline)}</span>`
      : '';
    // 거부/조정이 하나라도 있으면 「다시 요청」 버튼 노출.
    const canReissue = aggregate === 'rejected' || aggregate === 'adjusted';
    const reissueHtml = canReissue
      ? `<button type="button" class="btn task-reissue-btn" data-group-id="${escapeHtml(g.groupId)}" title="거부/조정된 수신자에게 다시 요청">다시 요청</button>`
      : '';
    // 어느 수신자라도 코멘트(수락 코멘트 포함)를 남겼다면 「응답 보기」
    // 버튼 노출. 모달에서 수신자별로 묶여 보임.
    const totalComments = Object.values(g.recipientComments || {})
      .reduce((sum, arr) => sum + (arr ? arr.length : 0), 0);
    const detailHtml = totalComments > 0
      ? `<button type="button" class="btn task-detail-btn" data-group-id="${escapeHtml(g.groupId)}" title="수신자가 남긴 응답 코멘트 보기">응답 보기 ${totalComments}</button>`
      : '';
    item.innerHTML = `
      <div class="task-outbound-item-head">
        <label class="task-row-select" title="선택 (전체 그룹의 모든 row 삭제)">
          <input type="checkbox" class="task-outbound-row-check" data-row-ids="${g.rowIds.join(',')}" />
        </label>
        <span class="task-outbound-item-time">${escapeHtml(formatCommentTimestamp(g.created_at))} 작성</span>
        <div class="task-outbound-item-head-right">
          ${dlHtml}
          ${detailHtml}
          ${reissueHtml}
        </div>
      </div>
      <div class="task-outbound-item-recipients">${recipientsHtml}</div>
      <div class="task-outbound-item-body">${escapeHtml(g.body || '')}</div>
      ${attachmentsHtml ? `<div class="task-outbound-item-attachments">${attachmentsHtml}</div>` : ''}
    `;
    taskEls.outboundList.appendChild(item);
  }
  resetTaskOutboundSelection();
}

function resetTaskOutboundSelection() {
  if (taskEls.outboundSelectAll) {
    taskEls.outboundSelectAll.checked = false;
    taskEls.outboundSelectAll.indeterminate = false;
  }
  refreshTaskOutboundDeleteButtons();
}

// Event delegation — 「다시 요청」 / 「응답 보기」 buttons on cards.
if (taskEls.outboundList) {
  taskEls.outboundList.addEventListener('click', (e) => {
    const reissueBtn = e.target.closest('.task-reissue-btn');
    if (reissueBtn) {
      const g = lastOutboundGroups.find((x) => x.groupId === reissueBtn.dataset.groupId);
      if (!g) { showToast('그룹 정보를 찾을 수 없음', 'error'); return; }
      openTaskRequestForReissue(g);
      return;
    }
    const detailBtn = e.target.closest('.task-detail-btn');
    if (detailBtn) {
      const g = lastOutboundGroups.find((x) => x.groupId === detailBtn.dataset.groupId);
      if (!g) { showToast('그룹 정보를 찾을 수 없음', 'error'); return; }
      openTaskOutboundDetail(g);
      return;
    }
  });
  // Per-card checkbox change → sync 「전체 선택」 indeterminate / checked
  // and refresh button enabled state.
  taskEls.outboundList.addEventListener('change', (e) => {
    if (!e.target.classList.contains('task-outbound-row-check')) return;
    const all = document.querySelectorAll('#task-outbound-list .task-outbound-row-check');
    const checked = document.querySelectorAll('#task-outbound-list .task-outbound-row-check:checked');
    if (taskEls.outboundSelectAll) {
      taskEls.outboundSelectAll.checked = all.length > 0 && checked.length === all.length;
      taskEls.outboundSelectAll.indeterminate = checked.length > 0 && checked.length < all.length;
    }
    refreshTaskOutboundDeleteButtons();
  });
}
if (taskEls.outboundSelectAll) {
  taskEls.outboundSelectAll.addEventListener('change', () => {
    document.querySelectorAll('#task-outbound-list .task-outbound-row-check').forEach((cb) => {
      cb.checked = taskEls.outboundSelectAll.checked;
    });
    taskEls.outboundSelectAll.indeterminate = false;
    refreshTaskOutboundDeleteButtons();
  });
}
if (taskEls.outboundDelSelected) {
  taskEls.outboundDelSelected.addEventListener('click', async () => {
    const ids = getSelectedOutboundIds();
    if (ids.length === 0) return;
    if (!confirm(`선택한 그룹의 row ${ids.length}개를 삭제합니다.\n(내 PC 데이터만 삭제 — 수신자 PC 의 inbound row 는 그대로 남음)\n\n계속할까요?`)) return;
    const ok = await deleteTaskRowIds(ids);
    if (ok) await loadAndRenderOutbound();
  });
}

// Outbound detail modal — view-only display of a sent request grouped by
// recipient: each recipient shows status + their comments (수락 with comment,
// 조정 사유, 거부 사유 모두 포함).
const taskOutboundDetailEls = {
  modal:        document.getElementById('task-outbound-detail-modal'),
  created:      document.getElementById('task-outbound-detail-created'),
  deadline:     document.getElementById('task-outbound-detail-deadline'),
  body:         document.getElementById('task-outbound-detail-body'),
  attachments:  document.getElementById('task-outbound-detail-attachments'),
  recipients:   document.getElementById('task-outbound-detail-recipients'),
  reissueBtn:   document.getElementById('task-outbound-detail-reissue'),
};

function openTaskOutboundDetail(group) {
  const m = taskOutboundDetailEls.modal;
  if (!m) return;
  taskOutboundDetailEls.created.textContent = formatCommentTimestamp(group.created_at);
  taskOutboundDetailEls.deadline.textContent = group.deadline || '(없음)';
  taskOutboundDetailEls.body.textContent = group.body || '';

  // Attachments — same self-server links as the outbound list (sender side).
  taskOutboundDetailEls.attachments.innerHTML = '';
  for (const a of (group.attachments || [])) {
    if (a.kind === 'upload') {
      const link = document.createElement('a');
      link.className = 'att-chip';
      bindUploadAttachmentLink(link, a, '', '📎 ');
      taskOutboundDetailEls.attachments.appendChild(link);
    } else {
      const span = document.createElement('span');
      span.className = 'att-chip';
      span.textContent = `📁 ${a.display_name}`;
      span.title = a.path;
      taskOutboundDetailEls.attachments.appendChild(span);
    }
  }

  // Per-recipient block: status badge + comments.
  taskOutboundDetailEls.recipients.innerHTML = '';
  for (const name of group.recipients) {
    const status = (group.recipientStatus || {})[name] || 'pending';
    const comments = (group.recipientComments || {})[name] || [];
    const block = document.createElement('div');
    block.className = 'task-outbound-detail-recipient-block';
    const head = document.createElement('div');
    head.className = 'task-outbound-detail-recipient-head';
    head.innerHTML = `
      <span>${escapeHtml(name)}</span>
      <span class="task-status-badge" data-status="${status}">${TASK_STATUS_LABEL[status] || status}</span>
    `;
    block.appendChild(head);

    const list = document.createElement('ul');
    list.className = 'task-outbound-detail-recipient-comments';
    if (comments.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = '코멘트 없음';
      list.appendChild(li);
    } else {
      for (const c of comments) {
        const li = document.createElement('li');
        const head2 = document.createElement('div');
        head2.className = 'team-comment-head';
        const author = document.createElement('span');
        author.className = 'team-comment-author';
        author.textContent = c.author || '?';
        const ts = document.createElement('span');
        ts.textContent = formatCommentTimestamp(c.created_at);
        head2.appendChild(author);
        head2.appendChild(ts);
        const body = document.createElement('div');
        body.className = 'team-comment-body';
        body.textContent = c.body || '';
        li.appendChild(head2);
        li.appendChild(body);
        // Read-only proposed-deadline display (no 수락 button — only the
        // 다시 요청 modal exposes that, since only there can a deadline
        // be applied to the new request).
        if (c.proposed_deadline) {
          const dl = document.createElement('div');
          dl.className = 'task-history-proposed';
          dl.innerHTML =
            '<span class="task-history-proposed-label">제안 기한</span>' +
            `<span class="task-history-proposed-value">${escapeHtml(c.proposed_deadline)}</span>`;
          li.appendChild(dl);
        }
        list.appendChild(li);
      }
    }
    block.appendChild(list);
    taskOutboundDetailEls.recipients.appendChild(block);
  }

  // 「다시 요청」 inside the detail modal — show only when this group has
  // at least one rejected/adjusted recipient (same rule as the list card).
  const statuses = new Set(Object.values(group.recipientStatus || {}));
  const canReissue = statuses.has('rejected') || statuses.has('adjusted');
  if (taskOutboundDetailEls.reissueBtn) {
    taskOutboundDetailEls.reissueBtn.classList.toggle('hidden', !canReissue);
    taskOutboundDetailEls.reissueBtn.onclick = canReissue
      ? () => { m.classList.add('hidden'); openTaskRequestForReissue(group); }
      : null;
  }

  m.classList.remove('hidden');
}

if (taskOutboundDetailEls.modal) {
  taskOutboundDetailEls.modal.addEventListener('click', (e) => {
    if (e.target === taskOutboundDetailEls.modal || e.target.matches('[data-close]')) {
      taskOutboundDetailEls.modal.classList.add('hidden');
    }
  });
}

// Re-issue a previously-sent request whose recipients rejected or asked for
// adjustment. Closes the outbound list, opens the compose modal pre-filled
// with the original body / deadline, and pre-checks ONLY the recipients
// whose status was rejected/adjusted/pending (accepted ones are excluded —
// no need to bother them again). Files aren't auto-re-attached; user can
// re-add what's relevant.
async function openTaskRequestForReissue(group) {
  if (!taskEls.requestModal) return;
  // 팀 ON 가드는 기존 openTaskChoiceModal 패턴을 재사용 — OFF 면 차단.
  if (!(state.team && state.team.mode === 'ON')) {
    showToast('팀 전체계획을 ON 으로 켜야 사용할 수 있습니다', 'error');
    return;
  }
  // Hide the outbound modal so the compose modal isn't visually buried.
  if (taskEls.outboundModal) taskEls.outboundModal.classList.add('hidden');

  await populateTaskRecipients();

  const wanted = new Set(
    (group.recipients || []).filter((r) => {
      const s = (group.recipientStatus || {})[r];
      return s === 'rejected' || s === 'adjusted' || s === 'pending';
    })
  );
  taskEls.recipientsBox.querySelectorAll('input[type=checkbox]').forEach((cb) => {
    if (wanted.has(cb.dataset.recipient)) cb.checked = true;
  });
  updateTaskRecipientCount();
  updateTaskSelectAllState();

  taskEls.body.value = group.body || TASK_REQUEST_DEFAULT_BODY;

  taskEls.deadlineDate.value = '';
  if (taskEls.deadlineHour) taskEls.deadlineHour.value = '09';
  if (taskEls.deadlineMinute) taskEls.deadlineMinute.value = '00';
  if (group.deadline) {
    const m = String(group.deadline).match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}):(\d{2}))?/);
    if (m) {
      taskEls.deadlineDate.value = m[1];
      if (m[2] && taskEls.deadlineHour) taskEls.deadlineHour.value = String(m[2]).padStart(2, '0');
      if (m[3] && taskEls.deadlineMinute) {
        const mm = Math.round(Number(m[3]) / 5) * 5;
        const clamped = Math.min(55, Math.max(0, mm));
        taskEls.deadlineMinute.value = String(clamped).padStart(2, '0');
      }
    }
  }

  taskPendingFiles = [];
  renderTaskFileList();
  // Show the history pane and load comments from each row in the group.
  setTaskRequestHistoryMode(group);
  taskReissueFromGroupId = group.groupId;
  taskEls.requestModal.classList.remove('hidden');
  updateTaskSubmitDisabled();
  showToast('이전 요청 내용을 불러왔습니다. 수정 후 「요청」을 누르세요.', 'info', 3500);
}
if (taskEls.requestModal) {
  taskEls.requestModal.addEventListener('click', (e) => {
    if (e.target === taskEls.requestModal || e.target.matches('[data-close]')) {
      closeTaskRequestModal();
    }
  });
}
if (taskEls.selectAll) {
  taskEls.selectAll.addEventListener('change', () => {
    const checked = taskEls.selectAll.checked;
    taskEls.recipientsBox.querySelectorAll('input[type=checkbox]').forEach((cb) => {
      cb.checked = checked;
    });
    updateTaskRecipientCount();
    updateTaskSubmitDisabled();
  });
}
if (taskEls.body) {
  taskEls.body.addEventListener('input', updateTaskSubmitDisabled);
}
if (taskEls.deadlineClear) {
  taskEls.deadlineClear.addEventListener('click', () => {
    taskEls.deadlineDate.value = '';
    if (taskEls.deadlineHour) taskEls.deadlineHour.value = '09';
    if (taskEls.deadlineMinute) taskEls.deadlineMinute.value = '00';
  });
}
if (taskEls.files) {
  taskEls.files.addEventListener('change', (e) => {
    const skipped = [];
    for (const file of e.target.files) {
      if (file.size > attachmentLimit.bytes) skipped.push(file.name);
      else taskPendingFiles.push({ file, displayName: file.name });
    }
    if (skipped.length) alert(attachmentLimit.message + ' 제외된 파일\n' + skipped.join('\n'));
    e.target.value = '';
    renderTaskFileList();
  });
}
if (taskEls.fileList) {
  taskEls.fileList.addEventListener('click', (e) => {
    const btn = e.target.closest('.remove-file');
    if (!btn) return;
    const idx = Number(btn.dataset.idx);
    if (Number.isInteger(idx) && idx >= 0) {
      taskPendingFiles.splice(idx, 1);
      renderTaskFileList();
    }
  });
}
if (taskEls.submitBtn) {
  taskEls.submitBtn.addEventListener('click', submitTaskRequest);
}

async function submitTaskRequest() {
  const recipients = selectedRecipientNames();
  if (recipients.length === 0) { showToast('수신자를 한 명 이상 선택하세요', 'error'); return; }
  const body = (taskEls.body.value || '').trim();
  if (!body) { showToast('본문을 입력하세요', 'error'); return; }
  const d = (taskEls.deadlineDate.value || '').trim();
  if (!d) { showToast('기한 지정 필요', 'error'); return; }
  const hh = (taskEls.deadlineHour && taskEls.deadlineHour.value) || '00';
  const mm = (taskEls.deadlineMinute && taskEls.deadlineMinute.value) || '00';
  const deadline = `${d} ${hh}:${mm}`;

  const fd = new FormData();
  fd.append('recipients', JSON.stringify(recipients));
  fd.append('body', body);
  if (deadline) fd.append('deadline', deadline);
  if (taskReissueFromGroupId) {
    console.log('[task] submit: 다시 요청 from_group_id =', taskReissueFromGroupId);
    fd.append('from_group_id', taskReissueFromGroupId);
  }
  for (const entry of taskPendingFiles) {
    fd.append('files', entry.file, entry.displayName);
  }

  taskEls.submitBtn.disabled = true;
  taskEls.submitBtn.textContent = '전송 중...';
  try {
    const res = await fetch('/api/tasks/request', { method: 'POST', body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(`요청 실패: ${data.detail || data.error || res.status}`, 'error');
      return;
    }
    const delivered = (data.delivered_to || []).length;
    showToast(`업무 요청을 ${delivered}명에게 전송했습니다`, 'info', 3500);
    closeTaskRequestModal();
  } catch (e) {
    showToast(`요청 오류: ${e.message}`, 'error');
  } finally {
    taskEls.submitBtn.disabled = false;
    taskEls.submitBtn.textContent = '요청';
  }
}

// ───── Inbound pending badge (launcher + choice button) ─────
async function refreshInboundPendingBadge() {
  let pending = 0;
  try {
    const res = await fetch('/api/tasks/inbound-stats');
    if (res.ok) {
      const d = await res.json();
      pending = Number(d.pending) || 0;
    }
  } catch { /* network blip — skip update */ return; }
  const apply = (id) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (pending > 0) {
      el.textContent = pending > 99 ? '99+' : String(pending);
      el.classList.remove('hidden');
    } else {
      el.classList.add('hidden');
    }
  };
  apply('task-launcher-badge');
  apply('task-inbound-pending-badge');
}

// Initial paint + periodic refresh as a safety net (events should already
// keep it accurate, but a 30s tick covers SSE drops / clock skew).
refreshInboundPendingBadge();
registerPoll(refreshInboundPendingBadge, 30000); // H-13

// ───── Inbound (요청받은 업무) list + detail ─────

const taskInboundEls = {
  modal:        document.getElementById('task-inbound-modal'),
  rows:         document.getElementById('task-inbound-rows'),
  count:        document.getElementById('task-inbound-count'),
  refreshBtn:   document.getElementById('task-inbound-refresh'),
  selectAll:    document.getElementById('task-inbound-select-all'),
  delSelected:  document.getElementById('task-inbound-delete-selected'),
};
const taskDetailEls = {
  modal:         document.getElementById('task-detail-modal'),
  card:          () => document.querySelector('#task-detail-modal .task-detail-card'),
  grid:          () => document.querySelector('#task-detail-modal .task-detail-grid'),
  status:        document.getElementById('task-detail-status'),
  sender:        document.getElementById('task-detail-sender'),
  deadline:      document.getElementById('task-detail-deadline'),
  created:       document.getElementById('task-detail-created'),
  body:          document.getElementById('task-detail-body'),
  attachments:   document.getElementById('task-detail-attachments'),
  commentsList:  document.getElementById('task-detail-comments-list'),
  commentInput:  document.getElementById('task-detail-comment-input'),
  proposedDate:  document.getElementById('task-detail-deadline-date'),
  proposedHour:  document.getElementById('task-detail-deadline-hour'),
  proposedMin:   document.getElementById('task-detail-deadline-minute'),
  proposedClear: document.getElementById('task-detail-deadline-clear'),
  // Schedule pane (shown when task is accepted)
  schedPane:     document.getElementById('task-detail-schedule-pane'),
  schedCategory: document.getElementById('task-sched-category'),
  schedCatCreate: document.getElementById('task-sched-cat-create'),
  schedTitle:    document.getElementById('task-sched-title'),
  schedDesc:     document.getElementById('task-sched-desc'),
  schedStart:    document.getElementById('task-sched-start'),
  schedEnd:      document.getElementById('task-sched-end'),
  schedStatus:   document.getElementById('task-sched-status'),
  schedSave:     document.getElementById('task-sched-save'),
};

// Populate hour/minute selects on the inbound detail modal once.
(function fillTaskDetailDeadline() {
  const pad = (n) => String(n).padStart(2, '0');
  if (taskDetailEls.proposedHour && taskDetailEls.proposedHour.options.length === 0) {
    for (let h = 0; h < 24; h++) {
      const o = document.createElement('option');
      o.value = pad(h); o.textContent = pad(h);
      taskDetailEls.proposedHour.appendChild(o);
    }
  }
  if (taskDetailEls.proposedMin && taskDetailEls.proposedMin.options.length === 0) {
    for (let m = 0; m < 60; m += 5) {
      const o = document.createElement('option');
      o.value = pad(m); o.textContent = pad(m);
      taskDetailEls.proposedMin.appendChild(o);
    }
  }
})();

let taskDetailCurrent = null; // currently open inbound row id

const TASK_STATUS_LABEL = {
  pending: '대기', accepted: '수락', adjusted: '조정', rejected: '거부',
};
