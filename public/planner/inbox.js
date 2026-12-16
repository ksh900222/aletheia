async function openTaskInboundModal() {
  if (!taskInboundEls.modal) return;
  taskInboundEls.modal.classList.remove('hidden');
  await loadAndRenderInbound();
}

async function loadAndRenderInbound() {
  if (!taskInboundEls.rows) return;
  taskInboundEls.rows.innerHTML = '<tr><td colspan="5" class="muted" style="text-align:center; padding:14px;">불러오는 중...</td></tr>';
  let rows = [];
  try {
    const res = await fetch('/api/tasks/inbound');
    if (res.ok) rows = await res.json();
  } catch (e) {
    taskInboundEls.rows.innerHTML = `<tr><td colspan="5" class="muted" style="text-align:center; padding:14px;">불러오기 실패: ${escapeHtml(e.message)}</td></tr>`;
    return;
  }
  if (taskInboundEls.count) {
    taskInboundEls.count.textContent = rows.length > 0 ? `(${rows.length}건)` : '';
  }
  // Cache the visible row ids so 「전체 삭제」 can target them without
  // re-querying the DOM.
  lastInboundRowIds = rows.map((r) => Number(r.id)).filter((n) => Number.isInteger(n));
  taskInboundEls.rows.innerHTML = '';
  if (rows.length === 0) {
    taskInboundEls.rows.innerHTML = '<tr><td colspan="5" class="muted" style="text-align:center; padding:14px;">받은 요청이 없습니다</td></tr>';
    refreshTaskInboundDeleteButtons();
    return;
  }
  for (const r of rows) {
    const tr = document.createElement('tr');
    tr.dataset.id = String(r.id);
    const preview = (r.body || '').replace(/\s+/g, ' ').trim();
    const status = r.status || 'pending';
    tr.innerHTML = `
      <td class="task-row-select-cell"><input type="checkbox" class="task-inbound-row-check" data-id="${r.id}" /></td>
      <td>${escapeHtml(r.sender)}</td>
      <td><div class="task-inbound-body-preview">${escapeHtml(preview)}</div></td>
      <td>${escapeHtml(r.deadline || '')}</td>
      <td><span class="task-status-badge" data-status="${status}">${TASK_STATUS_LABEL[status] || status}</span></td>
    `;
    // Open detail only if click did not originate from the checkbox cell.
    tr.addEventListener('click', (e) => {
      if (e.target.closest('.task-row-select-cell')) return;
      openTaskDetail(r.id);
    });
    taskInboundEls.rows.appendChild(tr);
  }
  refreshTaskInboundDeleteButtons();
}

let lastInboundRowIds = [];

function getSelectedOutboundIds() {
  const ids = new Set();
  document.querySelectorAll('#task-outbound-list .task-outbound-row-check:checked').forEach((cb) => {
    String(cb.dataset.rowIds || '').split(',').forEach((s) => {
      const n = Number(s);
      if (Number.isInteger(n) && n > 0) ids.add(n);
    });
  });
  return Array.from(ids);
}
function getSelectedInboundIds() {
  const ids = [];
  document.querySelectorAll('#task-inbound-rows .task-inbound-row-check:checked').forEach((cb) => {
    const n = Number(cb.dataset.id);
    if (Number.isInteger(n) && n > 0) ids.push(n);
  });
  return ids;
}
function refreshTaskOutboundDeleteButtons() {
  if (!taskEls.outboundDelSelected) return;
  taskEls.outboundDelSelected.disabled = getSelectedOutboundIds().length === 0;
}
function refreshTaskInboundDeleteButtons() {
  if (!taskInboundEls.delSelected) return;
  taskInboundEls.delSelected.disabled = getSelectedInboundIds().length === 0;
}
async function deleteTaskRowIds(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return false;
  try {
    const res = await fetch('/api/tasks/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(`삭제 실패: ${err.error || res.status}`, 'error');
      return false;
    }
    const data = await res.json().catch(() => ({}));
    showToast(`${data.deleted || ids.length}건 삭제됨`);
    return true;
  } catch (e) {
    showToast(`삭제 오류: ${e.message}`, 'error');
    return false;
  }
}

async function openTaskDetail(reqId) {
  if (!taskDetailEls.modal) return;
  let r = null;
  try {
    const res = await fetch(`/api/tasks/${reqId}`);
    if (res.ok) r = await res.json();
  } catch (e) {
    showToast(`불러오기 실패: ${e.message}`, 'error');
    return;
  }
  if (!r) return;
  taskDetailCurrent = r.id;
  taskDetailEls.sender.textContent = r.sender || '';
  taskDetailEls.deadline.textContent = r.deadline || '(없음)';
  taskDetailEls.created.textContent = formatCommentTimestamp(r.created_at);
  taskDetailEls.body.textContent = r.body || '';
  taskDetailEls.status.textContent = TASK_STATUS_LABEL[r.status] || r.status;
  taskDetailEls.status.dataset.status = r.status || 'pending';

  // Attachments — sender-side files reachable via cross-peer URL only if we
  // know sender's host:port. Resolve from current peer list.
  taskDetailEls.attachments.innerHTML = '';
  const senderPeer = (state.team && state.team.peers || []).find((p) => p.name === r.sender);
  for (const a of (r.attachments || [])) {
    if (a.kind === 'upload' && senderPeer) {
      const link = document.createElement('a');
      link.className = 'att-chip';
      const base = `http://${encodeURIComponent(senderPeer.host)}:${Number(senderPeer.port)}`;
      bindUploadAttachmentLink(link, a, base, '📎 ');
      taskDetailEls.attachments.appendChild(link);
    } else {
      const span = document.createElement('span');
      span.className = 'att-chip-readonly';
      span.title = a.path;
      span.textContent = `📁 ${a.display_name} ${senderPeer ? '' : '(원격 위치 미상)'}`;
      taskDetailEls.attachments.appendChild(span);
    }
  }

  renderCommentsInto('task-detail-comments-list', null, r.comments || [], { editable: false });
  if (taskDetailEls.commentInput) taskDetailEls.commentInput.value = '';
  // Reset proposed-deadline inputs each time the modal opens.
  if (taskDetailEls.proposedDate)  taskDetailEls.proposedDate.value = '';
  if (taskDetailEls.proposedHour)  taskDetailEls.proposedHour.value = '09';
  if (taskDetailEls.proposedMin)   taskDetailEls.proposedMin.value = '00';

  // Response actions need to forward to the sender's peer, which only makes
  // sense when team mode is ON. Disable the input + 수락/조정/거부 buttons
  // when OFF so the user gets a clear "you need ON to respond" signal.
  const teamOn = state.team && state.team.mode === 'ON';
  if (taskDetailEls.commentInput) {
    taskDetailEls.commentInput.disabled = !teamOn;
    taskDetailEls.commentInput.placeholder = teamOn
      ? '조정·거부 시 사유를 작성하세요'
      : '팀 전체계획을 ON 으로 켜야 응답할 수 있습니다';
  }
  taskDetailEls.modal.querySelectorAll('button[data-action]').forEach((btn) => {
    btn.disabled = !teamOn;
  });

  // Schedule pane — visible only when this task is already 'accepted' so the
  // recipient can register/edit a personal schedule for it. Modal widens.
  await applyScheduleScope(r);

  taskDetailEls.modal.classList.remove('hidden');
}

// Show/hide the schedule pane based on row status. When showing, populate
// the form (with the linked schedule if it already exists) and pre-fill
// end-date with the task's deadline.
async function applyScheduleScope(r) {
  const card = taskDetailEls.card();
  const grid = taskDetailEls.grid();
  const pane = taskDetailEls.schedPane;
  if (!card || !grid || !pane) return;
  const isAccepted = r && r.status === 'accepted';
  if (!isAccepted) {
    pane.classList.add('hidden');
    grid.classList.remove('with-schedule');
    card.classList.remove('with-schedule');
    return;
  }
  pane.classList.remove('hidden');
  grid.classList.add('with-schedule');
  card.classList.add('with-schedule');
  await loadCategoriesIntoSchedSelect();

  const sched = r.schedule;
  const today = todayIso();
  // Deadline is stored as "YYYY-MM-DD HH:MM" — pull just the date part.
  const deadlineDate = (r.deadline || '').slice(0, 10);
  if (sched) {
    if (taskDetailEls.schedCategory) taskDetailEls.schedCategory.value = String(sched.category_id || '');
    if (taskDetailEls.schedTitle)    taskDetailEls.schedTitle.value = sched.title || '';
    if (taskDetailEls.schedDesc)     taskDetailEls.schedDesc.value = sched.description || '';
    if (taskDetailEls.schedStart)    taskDetailEls.schedStart.value = sched.planned_start || today;
    if (taskDetailEls.schedEnd)      taskDetailEls.schedEnd.value = sched.planned_end || deadlineDate || today;
    if (taskDetailEls.schedStatus)   taskDetailEls.schedStatus.value = sched.status || 'not_started';
  } else {
    if (taskDetailEls.schedTitle) taskDetailEls.schedTitle.value = '';
    if (taskDetailEls.schedDesc)  taskDetailEls.schedDesc.value = r.body || '';
    if (taskDetailEls.schedStart) taskDetailEls.schedStart.value = today;
    if (taskDetailEls.schedEnd)   taskDetailEls.schedEnd.value = deadlineDate || today;
    if (taskDetailEls.schedStatus) taskDetailEls.schedStatus.value = 'not_started';
  }
}

async function loadCategoriesIntoSchedSelect() {
  const sel = taskDetailEls.schedCategory;
  if (!sel) return;
  const previous = sel.value;
  sel.innerHTML = '';
  let cats = [];
  try {
    const res = await fetch('/api/categories');
    if (res.ok) cats = await res.json();
  } catch { /* network blip */ }
  if (cats.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '— 카테고리가 없습니다 —';
    sel.appendChild(opt);
    return;
  }
  for (const c of cats) {
    const opt = document.createElement('option');
    opt.value = String(c.id);
    opt.textContent = categoryLabel(c);
    sel.appendChild(opt);
  }
  if (previous && cats.some((c) => String(c.id) === previous)) {
    sel.value = previous;
  }
}

function closeTaskDetailModal() {
  if (taskDetailEls.modal) taskDetailEls.modal.classList.add('hidden');
  taskDetailCurrent = null;
}

async function submitTaskResponse(action) {
  if (!taskDetailCurrent) return;
  const body = (taskDetailEls.commentInput.value || '').trim();
  if (action === 'adjust' && !body) {
    showToast('조정 시 사유를 작성하세요', 'error');
    return;
  }
  // Combine proposed deadline date+hour+minute → "YYYY-MM-DD HH:MM" (or null).
  let proposedDeadline = null;
  const d = (taskDetailEls.proposedDate && taskDetailEls.proposedDate.value || '').trim();
  if (d) {
    const hh = (taskDetailEls.proposedHour && taskDetailEls.proposedHour.value) || '00';
    const mm = (taskDetailEls.proposedMin && taskDetailEls.proposedMin.value) || '00';
    proposedDeadline = `${d} ${hh}:${mm}`;
  }
  try {
    const res = await fetch(`/api/tasks/${taskDetailCurrent}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, body, proposed_deadline: proposedDeadline }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(`응답 실패: ${data.error || res.status}`, 'error');
      return;
    }
    const label = { accept: '수락', adjust: '조정', reject: '거부' }[action] || action;
    if (action === 'accept') {
      // Keep the modal open so the recipient can fill in the schedule pane that
      // unfurls on the right. Refetch the row so applyScheduleScope picks up
      // the new 'accepted' status and reveals the third column.
      showToast(`${label}했습니다. 우측에서 스케줄을 입력하세요.`, 'info', 4000);
      const id = taskDetailCurrent;
      await loadAndRenderInbound();
      refreshInboundPendingBadge();
      await openTaskDetail(id);
      return;
    }
    showToast(`'${label}' 으로 응답했습니다`, 'info', 3000);
    closeTaskDetailModal();
    await loadAndRenderInbound();
    refreshInboundPendingBadge();
  } catch (e) {
    showToast(`응답 오류: ${e.message}`, 'error');
  }
}

if (taskInboundEls.modal) {
  taskInboundEls.modal.addEventListener('click', (e) => {
    if (e.target === taskInboundEls.modal || e.target.matches('[data-close]')) {
      taskInboundEls.modal.classList.add('hidden');
    }
  });
}
if (taskInboundEls.refreshBtn) {
  taskInboundEls.refreshBtn.addEventListener('click', loadAndRenderInbound);
}
if (taskInboundEls.rows) {
  taskInboundEls.rows.addEventListener('change', (e) => {
    if (!e.target.classList.contains('task-inbound-row-check')) return;
    const all = document.querySelectorAll('#task-inbound-rows .task-inbound-row-check');
    const checked = document.querySelectorAll('#task-inbound-rows .task-inbound-row-check:checked');
    if (taskInboundEls.selectAll) {
      taskInboundEls.selectAll.checked = all.length > 0 && checked.length === all.length;
      taskInboundEls.selectAll.indeterminate = checked.length > 0 && checked.length < all.length;
    }
    refreshTaskInboundDeleteButtons();
  });
}
if (taskInboundEls.selectAll) {
  taskInboundEls.selectAll.addEventListener('change', () => {
    document.querySelectorAll('#task-inbound-rows .task-inbound-row-check').forEach((cb) => {
      cb.checked = taskInboundEls.selectAll.checked;
    });
    taskInboundEls.selectAll.indeterminate = false;
    refreshTaskInboundDeleteButtons();
  });
}
if (taskInboundEls.delSelected) {
  taskInboundEls.delSelected.addEventListener('click', async () => {
    const ids = getSelectedInboundIds();
    if (ids.length === 0) return;
    if (!confirm(`선택한 ${ids.length}건을 삭제합니다.\n(내 PC 데이터만 삭제 — 발신자 PC 의 outbound row 는 그대로 남음)\n\n계속할까요?`)) return;
    const ok = await deleteTaskRowIds(ids);
    if (ok) {
      await loadAndRenderInbound();
      refreshInboundPendingBadge();
    }
  });
}
if (taskDetailEls.modal) {
  taskDetailEls.modal.addEventListener('click', (e) => {
    if (e.target === taskDetailEls.modal || e.target.matches('[data-close]')) {
      closeTaskDetailModal();
      return;
    }
    const actBtn = e.target.closest('button[data-action]');
    if (actBtn && ['accept', 'adjust', 'reject'].includes(actBtn.dataset.action)) {
      submitTaskResponse(actBtn.dataset.action);
    }
  });
}
if (taskDetailEls.proposedClear) {
  taskDetailEls.proposedClear.addEventListener('click', () => {
    taskDetailEls.proposedDate.value = '';
    if (taskDetailEls.proposedHour) taskDetailEls.proposedHour.value = '09';
    if (taskDetailEls.proposedMin) taskDetailEls.proposedMin.value = '00';
  });
}

// "+ 새 카테고리" — reuse the existing category modal with a marker so its
// submit handler refreshes the schedule-pane dropdown instead of navigating.
if (taskDetailEls.schedCatCreate) {
  taskDetailEls.schedCatCreate.addEventListener('click', () => {
    if (!els.categoryForm) return;
    els.categoryForm.dataset.fromTaskSched = '1';
    openCategoryModal(null);
  });
}

// "스케줄 저장" — POST values to /api/tasks/:id/save-schedule. Refreshes the
// modal so the linked schedule is reflected on subsequent reopens.
if (taskDetailEls.schedSave) {
  taskDetailEls.schedSave.addEventListener('click', async () => {
    if (!taskDetailCurrent) return;
    const categoryId = Number(taskDetailEls.schedCategory && taskDetailEls.schedCategory.value);
    if (!Number.isInteger(categoryId) || categoryId <= 0) {
      showToast('카테고리를 선택하세요', 'error');
      return;
    }
    const title = (taskDetailEls.schedTitle.value || '').trim();
    if (!title) {
      showToast('제목을 입력하세요', 'error');
      return;
    }
    const start = (taskDetailEls.schedStart.value || '').trim();
    const end   = (taskDetailEls.schedEnd.value || '').trim();
    if (!start || !end) {
      showToast('시작일과 종료일을 입력하세요', 'error');
      return;
    }
    if (start > end) {
      showToast('시작일이 종료일보다 늦을 수 없습니다', 'error');
      return;
    }
    const payload = {
      category_id: categoryId,
      title,
      description: (taskDetailEls.schedDesc.value || '').trim(),
      planned_start: start,
      planned_end: end,
      status: taskDetailEls.schedStatus.value || 'not_started',
    };
    taskDetailEls.schedSave.disabled = true;
    try {
      const res = await fetch(`/api/tasks/${taskDetailCurrent}/save-schedule`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(`저장 실패: ${data.error || res.status}`, 'error');
        return;
      }
      showToast('스케줄을 저장했습니다', 'info', 3000);
      // Bring the saved schedule into the local state so 간트/카테고리 뷰가 즉시
      // 반영된다.
      try { await refreshAll(); } catch { /* non-fatal */ }
      // Keep the modal open and refresh so the form reflects the linked id.
      await openTaskDetail(taskDetailCurrent);
    } catch (e) {
      showToast(`저장 오류: ${e.message}`, 'error');
    } finally {
      taskDetailEls.schedSave.disabled = false;
    }
  });
}
