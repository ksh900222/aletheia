// ---------- Reports ----------
function filteredReports() {
  const q = state.reportQuery.trim().toLowerCase();
  if (!q) return state.reports;
  return state.reports.filter((r) => {
    if ((r.body || '').toLowerCase().includes(q)) return true;
    if ((r.report_date || '').includes(q)) return true;
    if ((r.categories || []).some((c) => (c.name || '').toLowerCase().includes(q))) return true;
    return false;
  });
}

function renderReports() {
  els.reportRows.innerHTML = '';
  const visible = filteredReports();
  if (visible.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.className = 'muted';
    td.style.textAlign = 'center';
    td.style.padding = '16px';
    td.textContent = state.reports.length === 0
      ? '리포트가 없습니다. 간트의 날짜를 클릭한 뒤 막대를 클릭해 작성하세요.'
      : '검색 결과가 없습니다.';
    tr.appendChild(td);
    els.reportRows.appendChild(tr);
    return;
  }
  for (const r of visible) {
    const tags = r.categories
      .map((c) => `<span class="cat-tag">${escapeHtml(c.name)}</span>`)
      .join('');
    // Preserve newlines (CSS .preview-cell handles white-space + clamp).
    const preview = (r.body || '');
    const tr = document.createElement('tr');
    tr.className = 'report-row';
    tr.dataset.id = r.id;
    tr.innerHTML = `
      <td>${r.report_date}</td>
      <td class="preview-cell">${linkifyHtml(preview) || '<span class="muted">(빈 본문)</span>'}</td>
      <td>${tags || '<span class="muted">—</span>'}</td>
      <td>${r.attachments.length > 0 ? `${r.attachments.length}개` : '<span class="muted">—</span>'}</td>
      <td class="actions">
        <button class="btn btn-danger" data-action="delete-report" data-id="${r.id}">삭제</button>
      </td>
    `;
    els.reportRows.appendChild(tr);
  }
}

function renderReportCategoryChecks(checked) {
  els.reportCategoryChecks.innerHTML = '';
  state.preservedTags = checked.filter(id=>!state.categories.some(c=>c.id===id));
  if (state.categories.length === 0) {
    const span = document.createElement('span');
    span.className = 'muted';
    span.textContent = '카테고리를 먼저 만들어주세요.';
    els.reportCategoryChecks.appendChild(span);
    return;
  }
  for (const c of state.categories) {
    const lbl = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.name = 'category_id';
    cb.value = String(c.id);
    cb.checked = checked.includes(c.id);
    // Read-only viewers can open the report modal to read but must not be
    // able to flip category tags. `disabled` blocks label/keyboard/click
    // paths uniformly — `pointer-events: none` on the input alone misses
    // the label-click path since the input is nested inside its <label>.
    if (!state.canWrite) cb.disabled = true;
    lbl.append(cb, document.createTextNode(' ' + categoryLabel(c)));
    els.reportCategoryChecks.appendChild(lbl);
  }
}

function selectedCategoryIdsFromForm() {
  return Array.from(
    els.reportCategoryChecks.querySelectorAll('input[type="checkbox"]:checked')
  ).map((el) => Number(el.value)).concat(state.preservedTags||[]);
}

function isHtmlFileName(name) {
  const base = String(name || '').split(/[?#]/)[0].replace(/\\/g, '/').split('/').pop();
  return /\.html?$/i.test(base);
}

function isHtmlUpload(att) {
  return isHtmlFileName(att && att.display_name) || isHtmlFileName(att && att.path);
}

function uploadFileUrl(base, storedPath, inline) {
  const url = `${base || ''}/uploads/${encodeURIComponent(storedPath)}`;
  return inline ? `${url}?inline=1` : url;
}

// HTML 업로드는 바로 받지 않고, 클릭 시 「브라우저에서 열기 / 다운로드」를 고른다.
function uploadAttachmentLinkHtml(att, opts) {
  const className = (opts && opts.className) || 'att-chip';
  const prefix = opts && opts.prefix != null ? opts.prefix : '📎 ';
  const base = (opts && opts.base) || '';
  const name = att.display_name || att.path || '첨부';
  const memberUrl = /^\/api\/work\/projects\/members\/\d+\/\d+\/\d+\/files\/\d+$/.test(att.memberUrl) && att.memberUrl;
  const downloadUrl = memberUrl || uploadFileUrl(base, att.path, false);
  const safeName = escapeHtml(name);
  const safeDownload = escapeHtml(downloadUrl);
  if (!memberUrl && isHtmlUpload(att)) {
    const inlineUrl = uploadFileUrl(base, att.path, true);
    return `<a class="${className} att-html-choice" href="${escapeHtml(inlineUrl)}" data-html-choice="1" data-download-url="${safeDownload}" data-inline-url="${escapeHtml(inlineUrl)}" data-name="${safeName}" title="${safeName}">${prefix}${safeName}</a>`;
  }
  return `<a class="${className}" href="${safeDownload}" download="${safeName}" target="_blank" rel="noopener" title="${safeName}">${prefix}${safeName}</a>`;
}

function bindUploadAttachmentLink(link, att, base, prefix) {
  const name = att.display_name || att.path || '첨부';
  const labelPrefix = prefix == null ? '📎 ' : prefix;
  const memberUrl = /^\/api\/work\/projects\/members\/\d+\/\d+\/\d+\/files\/\d+$/.test(att.memberUrl) && att.memberUrl;
  const downloadUrl = memberUrl || uploadFileUrl(base, att.path, false);
  link.title = name;
  link.textContent = `${labelPrefix}${name}`;
  if (!memberUrl && isHtmlUpload(att)) {
    const inlineUrl = uploadFileUrl(base, att.path, true);
    link.classList.add('att-html-choice');
    link.href = inlineUrl;
    link.dataset.htmlChoice = '1';
    link.dataset.downloadUrl = downloadUrl;
    link.dataset.inlineUrl = inlineUrl;
    link.dataset.name = name;
    link.removeAttribute('download');
    link.removeAttribute('target');
    return;
  }
  link.href = downloadUrl;
  link.download = name;
  link.target = '_blank';
  link.rel = 'noopener';
}

let htmlAttachmentChoice = null;

function closeHtmlAttachmentChoice() {
  const modal = document.getElementById('html-attachment-choice-modal');
  if (modal) modal.classList.add('hidden');
  htmlAttachmentChoice = null;
}

function openHtmlAttachmentChoice(el) {
  const modal = document.getElementById('html-attachment-choice-modal');
  if (!modal) return;
  htmlAttachmentChoice = {
    name: el.dataset.name || '',
    downloadUrl: el.dataset.downloadUrl || '',
    inlineUrl: el.dataset.inlineUrl || el.getAttribute('href') || '',
  };
  const nameEl = document.getElementById('html-attachment-choice-name');
  if (nameEl) nameEl.textContent = htmlAttachmentChoice.name;
  modal.classList.remove('hidden');
}

document.addEventListener('click', (e) => {
  const el = e.target.closest && e.target.closest('[data-html-choice]');
  if (!el) return;
  e.preventDefault();
  e.stopPropagation();
  openHtmlAttachmentChoice(el);
}, true);

(function setupHtmlAttachmentChoice() {
  const modal = document.getElementById('html-attachment-choice-modal');
  if (!modal) return;
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeHtmlAttachmentChoice();
  });
  const cancelBtn = document.getElementById('html-attachment-choice-cancel');
  const openBtn = document.getElementById('html-attachment-choice-open');
  const downloadBtn = document.getElementById('html-attachment-choice-download');
  if (cancelBtn) cancelBtn.addEventListener('click', closeHtmlAttachmentChoice);
  if (openBtn) {
    openBtn.addEventListener('click', () => {
      const url = htmlAttachmentChoice && htmlAttachmentChoice.inlineUrl;
      closeHtmlAttachmentChoice();
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    });
  }
  if (downloadBtn) {
    downloadBtn.addEventListener('click', () => {
      const url = htmlAttachmentChoice && htmlAttachmentChoice.downloadUrl;
      const name = htmlAttachmentChoice && htmlAttachmentChoice.name;
      closeHtmlAttachmentChoice();
      if (!url) return;
      const a = document.createElement('a');
      a.href = url;
      if (name) a.download = name;
      a.rel = 'noopener';
      a.target = '_blank';
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
  }
})();

function renderAttachmentList(savedAttachments) {
  els.attachmentList.innerHTML = '';
  // Show saved attachments (from server) followed by pending ones (in-memory,
  // only present in create mode before first save).
  const items = [
    ...savedAttachments.map((a) => ({ saved: true, ...a })),
    ...state.pendingAttachments.map((p, idx) => ({ pending: true, pendingIdx: idx, ...p })),
  ];
  if (items.length === 0) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = '첨부 없음';
    els.attachmentList.appendChild(li);
    return;
  }
  for (const a of items) {
    const li = document.createElement('li');
    const kindLabel = a.kind === 'upload' ? '업로드' : '로컬';
    let body;
    if (a.pending) {
      // Not yet on server — no clickable link. Show name + (for local) the path.
      if (a.kind === 'upload') {
        body = `<span class="att-name">${escapeHtml(a.display_name)}</span><span class="att-path">(저장 시 업로드됨)</span>`;
      } else {
        body = `
          <span class="att-name">${escapeHtml(a.display_name)}</span>
          <span class="att-path">${escapeHtml(a.path)} (저장 시 등록됨)</span>
          <button type="button" class="btn" data-action="copy-path" data-path="${escapeHtml(a.path)}">복사</button>
        `;
      }
    } else if (a.kind === 'upload') {
      body = uploadAttachmentLinkHtml(a, { className: 'att-name', prefix: '' });
    } else {
      const fileHref = toFileHref(a.path);
      body = `
        <a class="att-name" href="${escapeHtml(fileHref)}" target="_blank" rel="noopener" title="브라우저에서 열리지 않으면 '복사' 버튼을 사용하세요">${escapeHtml(a.display_name)}</a>
        <span class="att-path">${escapeHtml(a.path)}</span>
        <button type="button" class="btn" data-action="copy-path" data-path="${escapeHtml(a.path)}">복사</button>
      `;
    }
    const deleteId = a.pending ? `pending-${a.pendingIdx}` : String(a.id);
    li.innerHTML = `
      <span class="att-kind ${a.kind}${a.pending ? ' pending' : ''}">${kindLabel}${a.pending ? ' · 대기' : ''}</span>
      ${body}
      <button type="button" class="btn btn-danger" data-action="delete-attachment" data-id="${deleteId}">삭제</button>
    `;
    els.attachmentList.appendChild(li);
  }
}

function toFileHref(p) {
  // Convert filesystem path to file:// href.
  // Windows UNC: \\server\share\file → file:////server/share/file
  if (p.startsWith('\\\\')) {
    return 'file:////' + p.slice(2).replace(/\\/g, '/');
  }
  // Windows drive: C:\foo → file:///C:/foo
  if (/^[A-Za-z]:\\/.test(p)) {
    return 'file:///' + p.replace(/\\/g, '/');
  }
  // POSIX absolute: /foo → file:///foo
  if (p.startsWith('/')) {
    return 'file://' + p;
  }
  // Otherwise return as-is.
  return p;
}

function openReportModal(report) {
  state.editingReportId = report ? report.id : null;
  state.pendingAttachments = []; // always reset; only used in create mode
  els.reportModalTitle.textContent = report ? '리포트 편집' : '리포트 작성';
  els.reportForm.reset();

  if (report) {
    els.reportForm.report_date.value = report.report_date;
    els.reportForm.body.value = report.body || '';
    renderReportCategoryChecks(report.categories.map((c) => c.id).concat(report.outsideCategories||[]));
    renderAttachmentList(report.attachments);
    if (els.reportExcludeFromTeam) {
      els.reportExcludeFromTeam.checked = !!report.exclude_from_team;
    }
    applyReportDateBounds(report.schedules);
    // If editing a report linked to schedules, show meta for the first one.
    // Multi-schedule UI is a future iteration.
    if (report.schedules && report.schedules.length) {
      renderReportMetaBox(report.schedules[0], report.report_date);
    } else {
      hideReportMetaBox();
    }
  } else {
    const today = todayIso();
    els.reportForm.report_date.value = today;
    const initial = state.selectedCategoryId ? [state.selectedCategoryId] : [];
    renderReportCategoryChecks(initial);
    renderAttachmentList([]); // pending list (initially empty)
    if (els.reportExcludeFromTeam) els.reportExcludeFromTeam.checked = false;
    applyReportDateBounds(
      state.reportLinkedSchedule ? [state.reportLinkedSchedule.schedule] : null
    );
    hideReportMetaBox();
  }
  // 편집 모드에서만 우상단 삭제 버튼 노출 (작성 모드는 아직 id 가 없으므로
  // 닫기 버튼만으로 충분). 권한 없는 사용자는 끝까지 숨김.
  if (els.reportDeleteBtn) {
    const canDelete = !!report && !!state.canWrite;
    els.reportDeleteBtn.classList.toggle('hidden', !canDelete);
  }
  // Comments panel (own reports — read-only). Re-rendered automatically
  // when a comment_received event arrives while modal is open.
  renderOwnReportComments(
    report ? (report.comments || []) : [],
    report ? report.id : null
  );
  // Attachments section is always visible — file uploads / local paths are
  // buffered client-side until the report is saved (POST flushes them).
  els.attachmentsSection.classList.remove('hidden');
  state.reportModalSnapshot = snapshotReportForm();
  els.reportModal.classList.remove('hidden');
}

// 리포트 날짜 input 의 min/max 를 연결된 스케줄(들) 의 계획 기간으로 제한.
// 다중 스케줄이면 min(planned_start) ~ max(planned_end) 의 합집합. 스케줄
// 없으면 제약 해제. type="date" 의 min/max 속성은 브라우저 단에서 picker 와
// validation 을 둘 다 강제함 — 서버에서도 동일 검증.
//
// 단, "고아" 리포트 — 현재 값 (report_date) 이 새 범위 밖에 있는 경우 — 는
// min/max 자체를 풀어준다. 스케줄 바가 옮겨가서 리포트가 범위 밖에 남은
// 상황을 그대로 유지하고 본문만 편집 가능하게 하기 위함. (서버도 날짜
// 미변경 시 검증 skip — 동일 규칙.)
function applyReportDateBounds(schedules) {
  const inp = els.reportForm && els.reportForm.report_date;
  if (!inp) return;
  if (!schedules || !schedules.length) {
    inp.removeAttribute('min');
    inp.removeAttribute('max');
    return;
  }
  let minD = null;
  let maxD = null;
  for (const s of schedules) {
    if (s.planned_start && (!minD || s.planned_start < minD)) minD = s.planned_start;
    if (s.planned_end && (!maxD || s.planned_end > maxD)) maxD = s.planned_end;
  }
  const cur = inp.value;
  const orphaned =
    cur && ((minD && cur < minD) || (maxD && cur > maxD));
  if (orphaned) {
    inp.removeAttribute('min');
    inp.removeAttribute('max');
    return;
  }
  if (minD) inp.setAttribute('min', minD); else inp.removeAttribute('min');
  if (maxD) inp.setAttribute('max', maxD); else inp.removeAttribute('max');
}

// Open the report modal for a specific (date, schedule) pair from a Gantt
// bar click in date-sticky mode. Looks up an existing report tied to that
// (date, schedule) pair; opens it in edit mode if found, otherwise creates
// a new one with date + category + schedule auto-prefilled.
async function openReportModalForDateAndSchedule(date, schedule) {
  state.reportLinkedSchedule = { schedule, date };
  let existing = null;
  try {
    const rows = await api(
      'GET',
      `/api/reports?schedule_id=${schedule.id}&date=${date}`
    );
    if (Array.isArray(rows) && rows.length > 0) existing = rows[0];
  } catch (e) {
    // ignore — fall through to create flow
  }
  if (existing) {
    openReportModal(existing);
    // Override meta box with the click-context schedule (in case editing
    // surfaces a different schedule first in the array).
    renderReportMetaBox(schedule, date);
  } else {
    // Open in create mode but with date + category + schedule prefilled.
    state.editingReportId = null;
    state.pendingAttachments = [];
    els.reportModalTitle.textContent = '리포트 작성';
    els.reportForm.reset();
    els.reportForm.report_date.value = date;
    els.reportForm.body.value = '';
    renderReportCategoryChecks([schedule.category_id]);
    renderAttachmentList([]);
    renderReportMetaBox(schedule, date);
    applyReportDateBounds([schedule]);
    if (els.reportExcludeFromTeam) els.reportExcludeFromTeam.checked = false;
    if (els.reportDeleteBtn) els.reportDeleteBtn.classList.add('hidden');
    els.attachmentsSection.classList.remove('hidden');
    state.reportModalSnapshot = snapshotReportForm();
    els.reportModal.classList.remove('hidden');
  }
}

function renderReportMetaBox(schedule, date) {
  const cat = state.categories.find((c) => c.id === schedule.category_id);
  const days =
    daysBetweenInclusive(schedule.planned_start, schedule.planned_end) || 0;
  const status = schedule.status || '';
  const desc = (schedule.description || '').trim();
  // Category pill mirrors the status pill — clickable to cycle to the next
  // category in state.categories order (server returns id ASC). Cycle only
  // engages when there are 2+ categories AND the user has write permission.
  const cycleable = state.canWrite && state.categories.length > 1;
  const catAttrs = cycleable
    ? ` data-action="cycle-category" data-id="${schedule.id}" role="button" title="클릭하여 다음 카테고리로 변경"`
    : '';
  const catPill = cat
    ? `<span class="schedule-cat-pill"${catAttrs} style="background:${cat.color || '#e7eeff'}26;color:${cat.color || '#1f5fc9'}">${escapeHtml(cat.name)}</span>`
    : '';
  els.reportMetaBox.innerHTML = `
    <div class="meta-row"><div class="meta-label">카테고리</div><div class="meta-value">${catPill}</div></div>
    <div class="meta-row"><div class="meta-label">스케줄</div><div class="meta-value"><b>${escapeHtml(schedule.title)}</b></div></div>
    <div class="meta-row"><div class="meta-label">기간</div><div class="meta-value">${schedule.planned_start} ~ ${schedule.planned_end} (${days}일)</div></div>
    <div class="meta-row"><div class="meta-label">상태</div><div class="meta-value"><span class="status-pill ${escapeHtml(status)}" data-action="cycle-status" data-id="${schedule.id}" role="button" title="클릭하여 다음 상태로 변경">${escapeHtml(status)}</span></div></div>
    ${desc ? `<div class="meta-row"><div class="meta-label">설명</div><div class="meta-value">${escapeHtml(desc)}</div></div>` : ''}
    <div class="meta-row"><div class="meta-label">리포트 날짜</div><div class="meta-value"><b>${date}</b></div></div>
  `;
  els.reportMetaBox.dataset.scheduleId = String(schedule.id);
  els.reportMetaBox.dataset.reportDate = date || '';
  els.reportMetaBox.classList.remove('hidden');
}

function hideReportMetaBox() {
  els.reportMetaBox.classList.add('hidden');
  els.reportMetaBox.innerHTML = '';
  state.reportLinkedSchedule = null;
}

// Snapshot the form fields whose changes count as "unsaved edits". Attachment
// changes in edit mode persist immediately (POST on upload, DELETE on remove)
// so they're not tracked here; for create mode the pendingAttachments count
// captures buffered uploads.
function snapshotReportForm() {
  return {
    body: els.reportForm.body.value,
    report_date: els.reportForm.report_date.value,
    categoryIds: selectedCategoryIdsFromForm().slice().sort().join(','),
    pendingCount: state.pendingAttachments.length,
    excludeFromTeam: !!(els.reportExcludeFromTeam && els.reportExcludeFromTeam.checked),
  };
}

function isReportModalDirty() {
  const snap = state.reportModalSnapshot;
  if (!snap) return false;
  const now = snapshotReportForm();
  return (
    now.body !== snap.body ||
    now.report_date !== snap.report_date ||
    now.categoryIds !== snap.categoryIds ||
    now.pendingCount !== snap.pendingCount ||
    now.excludeFromTeam !== snap.excludeFromTeam
  );
}

function closeReportModal(opts) {
  // skipDirtyCheck: callers that already persisted the edits (save submit) bypass
  // the confirm dialog. Backdrop / 닫기 button paths leave it false → confirm fires.
  const skip = !!(opts && opts.skipDirtyCheck);
  if (!skip && isReportModalDirty()) {
    if (!confirm('작성 중인 내용이 저장되지 않습니다. 정말 닫을까요?')) return;
  }
  els.reportModal.classList.add('hidden');
  state.editingReportId = null;
  state.reportModalSnapshot = null;
  // hideReportMetaBox already nulls state.reportLinkedSchedule, but state it
  // explicitly here too — close paths (cancel button / backdrop / save) all
  // funnel through this function and the link should never survive a close.
  state.reportLinkedSchedule = null;
  hideReportMetaBox();
}

// 「리포트 삭제」 우상단 버튼 — 편집 모드에서만 노출됨. 확인 후 DELETE 를
// 발사하고 모달 닫은 뒤 리스트 갱신. reports.updated_at + sprint group
// updated_at 변경으로 fingerprint 가 움직여 peer 들의 다음 polling 에서
// 자동으로 사라짐.
if (els.reportDeleteBtn) {
  els.reportDeleteBtn.addEventListener('click', async () => {
    const id = state.editingReportId;
    if (!id) return;
    if (!confirm('이 리포트를 삭제하시겠습니까?\n(첨부 파일과 스프린트 그룹 내 멤버 정보도 함께 삭제되며, 모든 팀원에게 전파됩니다.)')) {
      return;
    }
    els.reportDeleteBtn.disabled = true;
    try {
      await api('DELETE', `/api/reports/${id}`);
      closeReportModal({ skipDirtyCheck: true });
      await refreshReportsForScope();
    } catch (err) {
      showToast('삭제 실패: ' + (err && err.message), 'error');
    } finally {
      els.reportDeleteBtn.disabled = false;
    }
  });
}

// Status pill inside the report meta box: same cycle-on-click behavior as
// the schedule list view — lets users flip status while writing a report
// without leaving the modal. Single listener attached to the stable parent.
els.reportMetaBox.addEventListener('click', async (e) => {
  const pill = e.target.closest('.status-pill[data-action="cycle-status"]');
  if (!pill) return;
  const id = Number(pill.dataset.id);
  const sched = state.allSchedules.find((s) => s.id === id);
  if (!sched) return;
  const oldStatus = sched.status;
  const next = nextStatusOf(oldStatus);
  try {
    await api('PUT', `/api/schedules/${id}`, { status: next });
    state.undoStack.push({
      kind: 'schedule-update',
      id,
      before: { status: oldStatus },
      after: { status: next },
    });
    state.redoStack = [];
    await loadAllSchedules();
    if (state.selectedCategoryId) await loadSchedules(state.selectedCategoryId);
    const updated = state.allSchedules.find((s) => s.id === id);
    if (updated) {
      const date = els.reportMetaBox.dataset.reportDate || '';
      renderReportMetaBox(updated, date);
      if (state.reportLinkedSchedule) state.reportLinkedSchedule.schedule = updated;
    }
    renderSchedules();
  } catch (err) {
    alert(`상태 변경 실패: ${mapServerError(err)}`);
  }
});

// Category pill inside the report meta box: cycle the schedule's category to
// the next one in state.categories (server returns id ASC). Wraps around at
// the end. Mirrors the status-pill cycle pattern — same undo entry shape,
// same reload flow.
els.reportMetaBox.addEventListener('click', async (e) => {
  const pill = e.target.closest('.schedule-cat-pill[data-action="cycle-category"]');
  if (!pill) return;
  const id = Number(pill.dataset.id);
  const sched = state.allSchedules.find((s) => s.id === id);
  if (!sched) return;
  const cats = state.categories;
  if (cats.length < 2) return; // nothing to cycle to
  const curIdx = cats.findIndex((c) => c.id === sched.category_id);
  const next = cats[(curIdx + 1) % cats.length];
  if (!next || next.id === sched.category_id) return;
  try {
    await api('PUT', `/api/schedules/${id}`, { category_id: next.id });
    state.undoStack.push({
      kind: 'schedule-update',
      id,
      before: { category_id: sched.category_id },
      after: { category_id: next.id },
    });
    state.redoStack = [];
    await loadAllSchedules();
    if (state.selectedCategoryId) await loadSchedules(state.selectedCategoryId);
    const updated = state.allSchedules.find((s) => s.id === id);
    if (updated) {
      const date = els.reportMetaBox.dataset.reportDate || '';
      renderReportMetaBox(updated, date);
      if (state.reportLinkedSchedule) state.reportLinkedSchedule.schedule = updated;
      // The report's category checkboxes auto-include the schedule's category
      // when opened from a Gantt bar. Keep them in sync so the saved report
      // doesn't end up tagged with the previous category. Existing user-checked
      // categories are preserved; we just swap the schedule-derived one.
      const checked = selectedCategoryIdsFromForm();
      const withoutOld = checked.filter((cid) => cid !== sched.category_id);
      if (!withoutOld.includes(next.id)) withoutOld.push(next.id);
      renderReportCategoryChecks(withoutOld);
    }
    renderSchedules();
  } catch (err) {
    alert(`카테고리 변경 실패: ${mapServerError(err)}`);
  }
});

els.reportRows.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (btn) {
    if (btn.dataset.action === 'delete-report') {
      const id = Number(btn.dataset.id);
      if (!confirm('이 리포트를 삭제하시겠습니까? (첨부 파일도 함께 삭제됨)')) return;
      await api('DELETE', `/api/reports/${id}`);
      await refreshReportsForScope();
    }
    e.stopPropagation();
    return;
  }
  // Don't hijack link clicks inside the preview cell — let the browser
  // navigate to the URL instead of opening the edit modal.
  if (e.target.closest('a')) return;
  // Click on the row itself → open in edit mode.
  const tr = e.target.closest('tr.report-row');
  if (!tr) return;
  const id = Number(tr.dataset.id);
  const r = state.reports.find((x) => x.id === id);
  if (r) openReportModal(r);
});

els.reportForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  await withSubmitGuard(els.reportForm, async () => {
    const fd = new FormData(els.reportForm);
    const payload = {
      report_date: fd.get('report_date'),
      body: fd.get('body') || '',
      category_ids: selectedCategoryIdsFromForm(),
      exclude_from_team:
        els.reportExcludeFromTeam && els.reportExcludeFromTeam.checked ? 1 : 0,
    };
    // When the modal was opened from a Gantt bar click, persist the
    // (report ↔ schedule) link so the same (date, schedule) opens this
    // report next time.
    if (state.reportLinkedSchedule) {
      payload.schedule_ids = [state.reportLinkedSchedule.schedule.id];
    }
    try {
      if (state.editingReportId) {
        await api('PUT', `/api/reports/${state.editingReportId}`, payload);
      } else {
        const created = await api('POST', '/api/reports', payload);
        // Flush pending uploads now that we have a report id.
        for (const pa of state.pendingAttachments) {
          try {
            const f = new FormData();
            f.append('file', pa.file);
            const res = await fetch(
              `/api/reports/${created.id}/attachments/upload`,
              { method: 'POST', body: f }
            );
            if (!res.ok) console.error('Pending upload failed:', pa.display_name);
          } catch (err) {
            console.error('Pending attachment error:', err);
          }
        }
      }
      closeReportModal({ skipDirtyCheck: true });
      await refreshReportsForScope();
    } catch (err) {
      alert(`저장 실패: ${mapServerError(err)}`);
    }
  });
});

// Refresh reports for the current scope (per-category panel OR all-reports view).
async function refreshReportsForScope() {
  if (state.scope === 'all-reports') {
    await loadAllReports();
    renderAllReportsView();
  } else if (state.selectedCategoryId) {
    await loadReports(state.selectedCategoryId);
    renderReports();
  }
}

// ---------- Attachments ----------
async function reloadEditingReport() {
  if (!state.editingReportId) return;
  const r = await api('GET', `/api/reports/${state.editingReportId}`);
  renderAttachmentList(r.attachments);
  await refreshReportsForScope();
}

els.attachmentFileInput.addEventListener('change', async (e) => {
  // Multi-select: <input multiple> 으로 한 번에 여러 파일 선택 가능. 서버는
  // upload.single('file') 이라 파일마다 별개 POST 로 순차 전송 — 한 번에
  // 모두 보내는 multipart 보다 진행도 가시성이 좋고, 부분 실패 시 어느 파일이
  // 실패했는지 정확히 보고할 수 있다.
  const files = Array.from(e.target.files || []);
  if (files.length === 0) return;
  e.target.value = '';
  if (state.editingReportId) {
    const failures = [];
    for (const file of files) {
      const fd = new FormData();
      fd.append('file', file);
      try {
        const res = await fetch(
          `/api/reports/${state.editingReportId}/attachments/upload`,
          { method: 'POST', body: fd }
        );
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || `HTTP ${res.status}`);
        }
      } catch (err) {
        failures.push({ name: file.name, err });
      }
    }
    await reloadEditingReport();
    if (failures.length > 0) {
      const successCount = files.length - failures.length;
      const detail = failures
        .map((f) => `  • ${f.name}: ${mapServerError(f.err)}`)
        .join('\n');
      alert(`${successCount}/${files.length} 업로드 완료, ${failures.length}개 실패:\n${detail}`);
    }
  } else {
    // New report (no id yet): buffer until report is saved.
    for (const file of files) {
      state.pendingAttachments.push({
        kind: 'upload',
        file,
        display_name: file.name,
      });
    }
    renderAttachmentList([]);
  }
});


els.attachmentList.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  if (btn.dataset.action === 'delete-attachment') {
    const rawId = btn.dataset.id || '';
    if (rawId.startsWith('pending-')) {
      // Pending attachment — just drop from in-memory buffer.
      const idx = Number(rawId.slice('pending-'.length));
      state.pendingAttachments.splice(idx, 1);
      renderAttachmentList([]);
      return;
    }
    if (!confirm('이 첨부를 삭제하시겠습니까?')) return;
    await api('DELETE', `/api/attachments/${Number(rawId)}`);
    await reloadEditingReport();
  } else if (btn.dataset.action === 'copy-path') {
    const path = btn.dataset.path;
    if (await copyPlannerText(path)) {
      btn.textContent = '복사됨';
      setTimeout(() => { btn.textContent = '복사'; }, 1500);
    } else {
      window.prompt('자동 복사가 차단됐습니다. 아래 경로를 복사하세요.', path);
    }
  }
});
