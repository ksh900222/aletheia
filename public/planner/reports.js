// ---------- Reports ----------
function filteredReports() {
  const q = state.reportQuery.trim().toLowerCase();
  if (!q) return state.reports;
  return state.reports.filter((r) => {
    if (r.mixedProjects && (q === '#' + r.id || q === '연결 확인')) return true;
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
        ${r.mixedProjects ? '연결 확인 #' + r.id : r.frozen ? '동결' : `<button class="btn btn-danger" data-action="delete-report" data-id="${r.id}">삭제</button>`}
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
  const category = state.reportLinkedSchedule?.schedule.category_id ?? state.reportOriginCategory;
  const origin = state.categories.find(c => c.id === category);
  for (const c of state.categories) {
    if (origin && c.projectId !== origin.projectId && !checked.includes(c.id)) continue;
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
    if (!state.canWrite || state.reportFrozen || c.frozen) cb.disabled = true;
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

function fileSyncLabel(sync) {
  return sync.waiting ? '동기화 대기 중' : '동기화 중 ' + sync.percent + '%';
}

// Refresh only transfer labels. Do not replace an open editor or its draft.
let readingFileSync = false;
async function refreshFileSync() {
  if (readingFileSync || !document.querySelector('[data-sync-file]')) return;
  readingFileSync = true;
  try {
    const files = await api('GET', '/api/reports/file-sync');
    const progress = new Map(files.map(({ id, ...value }) => [id, value]));
    const ready = new Map();
    for (const rows of [state.reports, state.allReports, [{ attachments: state.savedAttachments }]]) {
      for (const report of rows || []) for (const a of report.attachments || []) {
        if (!a.sync) continue;
        if (progress.has(a.id)) a.sync = progress.get(a.id);
        else {
          delete a.sync;
          ready.set(a.id, a);
        }
      }
    }
    for (const item of document.querySelectorAll('[data-sync-file]')) {
      const id = Number(item.dataset.syncFile);
      if (progress.has(id)) item.querySelector('.file-sync-label').textContent = fileSyncLabel(progress.get(id));
      else if (ready.has(id)) {
        const chip = item.classList.contains('att-chip');
        item.outerHTML = uploadAttachmentLinkHtml(ready.get(id), {
          className: chip ? 'att-chip' : 'att-name', prefix: chip ? '📎 ' : '',
        });
      } else item.remove();
    }
  } catch { /* Keep the waiting label until the next successful status read. */ }
  finally { readingFileSync = false; }
}
registerPoll(refreshFileSync, 400);

// HTML 업로드는 바로 받지 않고, 클릭 시 「브라우저에서 열기 / 다운로드」를 고른다.
function uploadAttachmentLinkHtml(att, opts) {
  const className = (opts && opts.className) || 'att-chip';
  const prefix = opts && opts.prefix != null ? opts.prefix : '📎 ';
  const base = (opts && opts.base) || '';
  const name = att.display_name || att.path || '첨부';
  const memberUrl = /^\/api\/work\/projects\/members\/\d+\/\d+\/\d+\/files\/\d+$/.test(att.memberUrl) && att.memberUrl;
  const downloadUrl = memberUrl || uploadFileUrl(base, att.path, false);
  const safeName = escapeHtml(name);
  if (att.sync && !memberUrl && !base) {
    return `<span class="${className} file-sync" data-sync-file="${att.id}">${prefix}${safeName} <span class="file-sync-label" role="status">${fileSyncLabel(att.sync)}</span></span>`;
  }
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
  state.savedAttachments = savedAttachments;
  els.attachmentList.innerHTML = '';
  // Keep successful uploads visible while failed ones await a retry.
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
      ${state.reportFrozen || (state.reportPartial && !a.pending) ? '' : `<button type="button" class="btn btn-danger" data-action="delete-attachment" data-id="${deleteId}">삭제</button>`}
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

// Device headers are separate DOM nodes. Only the entry text can be submitted.
function renderReportBody(report, canEdit) {
  const entries = $('#report-entries');
  const body = els.reportForm.body;
  const sources = state.isOwner ? report?.personalSources : null;
  const inline = !!sources?.length && sources.every(item => item.key && typeof item.text === 'string');
  entries.replaceChildren();
  entries.parentNode.classList.toggle('has-entries', inline);
  entries.parentNode.scrollTop = 0;
  body.rows = inline ? 2 : 12;
  body.style.height = '';
  body.placeholder = inline ? '이어서 작성…' : '오늘 진행 사항, 이슈, 다음 할 일 등';
  body.value = inline ? '' : report?.body || '';
  if (!inline) return;
  for (const { key, time, machine, text } of sources) {
    const label = document.createElement('label');
    label.className = 'report-entry';
    const heading = document.createElement('span');
    heading.className = 'report-entry-info';
    const stamp = document.createElement('time');
    stamp.textContent = time;
    const computer = document.createElement('span');
    computer.textContent = machine
      ? [machine.hostname, machine.os, machine.ip, 'ID ' + machine.id].filter(Boolean).join(' · ')
      : '연결 해제된 기기';
    heading.append(stamp, computer);
    const field = document.createElement('textarea');
    field.rows = 1;
    field.disabled = !canEdit;
    field.dataset.key = key;
    field.value = text;
    field.defaultValue = field.value;
    field.addEventListener('input', () => fitReportEntry(field));
    label.append(heading, field);
    entries.appendChild(label);
  }
}
function fitReportEntry(field) {
  field.style.height = 'auto';
  field.style.height = field.scrollHeight + 'px';
}
function fitReportEntries() {
  if (!els.reportModal.classList.contains('hidden'))
    $('#report-entries').querySelectorAll('textarea').forEach(fitReportEntry);
}
window.addEventListener('resize', fitReportEntries);

let reportLookup = 0;
function renderReportScope(report, canEdit) {
  const mixed = !!report?.mixedProjects;
  $('#report-mixed').classList.toggle('hidden', !mixed);
  $('#report-project-sharing').classList.toggle('hidden', mixed);
  if (!mixed) return;
  const resolve = canEdit && !state.projectId && report.projectChoices?.length;
  $('#report-mixed-note').textContent = '리포트 #' + report.id +
    ' · 여러 프로젝트에 연결되어 팀 공유와 보관이 중지됐습니다.' +
    (resolve ? ' 남길 프로젝트를 선택하세요.' : ' 전체에서 연결을 정리하세요.');
  $('#report-resolve').classList.toggle('hidden', !resolve);
  const select = $('#report-target-project');
  select.replaceChildren(new Option('프로젝트 선택', ''));
  for (const p of report.projectChoices || []) select.add(new Option(p.name, String(p.id)));
  const button = $('#report-resolve-btn');
  button.disabled = true;
  select.onchange = () => { button.disabled = !select.value; };
}

$('#report-resolve-btn').addEventListener('click', async () => {
  const select = $('#report-target-project');
  if (!select.value || state.projectId || !state.editingReportId) return;
  if (isReportModalDirty()) return alert('작성 중인 내용을 저장한 뒤 다시 열어 주세요.');
  if (!confirm('“' + select.selectedOptions[0].text + '”에만 이 리포트를 남길까요?\n' +
      '다른 프로젝트의 일정·카테고리 연결과 스프린트 그룹에서 빠집니다. 일정, 본문과 첨부는 유지됩니다.\n' +
      '팀에 다시 공유하려면 내용을 확인한 뒤 팀원 공유 제외를 해제하세요.')) return;
  els.reportModal.inert = true;
  try {
    await api('POST', '/api/reports/' + state.editingReportId + '/resolve-project', {
      project: Number(select.value), version: state.reportDeleteVersion,
    });
    closeReportModal({ skipDirtyCheck: true });
    await refreshReportsForScope();
    showToast('프로젝트 연결을 정리했습니다.');
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    els.reportModal.inert = false;
  }
});

function openReportModal(report, context) {
  reportLookup++;
  state.reportLinkedSchedule = context || null;
  state.reportOriginCategory = report?.schedules?.[0]?.category_id ?? report?.categories?.[0]?.id;
  state.editingReportId = report?.id ?? null;
  state.reportDeleteVersion = report?.deleteVersion;
  state.reportFrozen = !!report?.frozen;
  state.pendingAttachments = [];
  const canEdit = state.canWrite && !state.reportFrozen;
  els.reportModalTitle.textContent = state.reportFrozen ? '동결 리포트 · 읽기 전용'
    : report ? '리포트 편집' : '리포트 작성';
  els.reportForm.reset();
  const save = els.reportForm.querySelector('[type=submit]');
  save.textContent = '저장';
  save.classList.toggle('hidden', !canEdit);
  els.reportForm.querySelector('.attach-actions').classList.toggle('hidden', !canEdit);
  for (const input of [els.reportForm.report_date, els.reportForm.body,
    els.attachmentFileInput, els.reportExcludeFromTeam]) {
    if (input) input.disabled = !canEdit;
  }
  renderReportScope(report, canEdit);
  state.reportPartial = !!(report?.mixedProjects && state.projectId);
  els.reportDeleteBtn?.classList.toggle('hidden', !report || !canEdit || state.reportPartial);
  const date = report?.report_date || context?.date || todayIso();
  const category = context?.schedule.category_id ?? state.selectedCategoryId;
  els.reportForm.report_date.value = date;
  renderReportBody(report, canEdit);
  renderReportCategoryChecks(report
    ? report.categories.map(c => c.id)
    : category ? [category] : []);
  renderAttachmentList(report?.attachments || []);
  if (els.reportExcludeFromTeam) els.reportExcludeFromTeam.checked = !!report?.exclude_from_team;
  const schedule = context?.schedule || report?.schedules?.[0];
  applyReportDateBounds(report?.schedules || (schedule ? [schedule] : []));
  if (schedule) renderReportMetaBox(schedule, date);
  else hideReportMetaBox();
  renderOwnReportComments(report?.comments || [], state.editingReportId);
  els.attachmentsSection.classList.remove('hidden');
  state.reportModalSnapshot = snapshotReportForm();
  els.reportModal.classList.remove('hidden');
  reportDrafts.begin(report, context);
  fitReportEntries();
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
  const lookup = ++reportLookup;
  try {
    const rows = await api('GET', `/api/reports?schedule_id=${schedule.id}&date=${date}`);
    if (lookup !== reportLookup) return;
    if (!Array.isArray(rows)) throw new Error('리포트 응답을 확인할 수 없습니다.');
    if (!rows.length && state.categories.some(c => c.id === schedule.category_id && c.frozen)) {
      showToast('동결한 프로젝트에는 리포트를 추가할 수 없습니다.', 'info');
      return;
    }
    openReportModal(rows[0], { schedule, date });
  } catch (err) {
    if (lookup === reportLookup)
      showToast('리포트를 불러오지 못했습니다. 일정을 다시 눌러 주세요. ' + mapServerError(err), 'error');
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
  const editable = state.canWrite && !state.reportFrozen && !cat?.frozen;
  const cycleable = editable && state.categories.some(c =>
    c.id !== cat?.id && c.projectId === cat?.projectId && !c.frozen);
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
    <div class="meta-row"><div class="meta-label">상태</div><div class="meta-value"><span class="status-pill ${escapeHtml(status)}" ${editable ? `data-action="cycle-status" data-id="${schedule.id}" role="button" title="클릭하여 다음 상태로 변경"` : ''}>${escapeHtml(status)}</span></div></div>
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

// Pending uploads remain unsaved even after the body has been committed.
function snapshotReportForm() {
  return {
    body: els.reportForm.body.value,
    entries: Array.from($('#report-entries').querySelectorAll('textarea'),
      field => ({ key: field.dataset.key, text: field.value })),
    report_date: els.reportForm.report_date.value,
    categoryIds: selectedCategoryIdsFromForm().slice().sort().join(','),
    pendingCount: state.pendingAttachments.length,
    excludeFromTeam: !!(els.reportExcludeFromTeam && els.reportExcludeFromTeam.checked),
  };
}

function isReportModalDirty(ignoreAttachments = false) {
  const snap = state.reportModalSnapshot;
  if (!snap) return false;
  const now = snapshotReportForm();
  return (
    now.body !== snap.body ||
    now.entries.some((entry, i) => entry.text !== snap.entries[i]?.text) ||
    now.report_date !== snap.report_date ||
    now.categoryIds !== snap.categoryIds ||
    (!ignoreAttachments && now.pendingCount !== snap.pendingCount) ||
    now.excludeFromTeam !== snap.excludeFromTeam
  );
}

function closeReportModal(opts) {
  if (els.reportForm._submitting && !opts?.skipDirtyCheck) return;
  reportLookup++;
  // skipDirtyCheck: callers that already persisted the edits (save submit) bypass
  // the confirm dialog. Backdrop / 닫기 button paths leave it false → confirm fires.
  const skip = !!(opts && opts.skipDirtyCheck);
  if (!skip && !opts?.preserveDraft && isReportModalDirty()) {
    if (!confirm('작성 중인 내용이 저장되지 않습니다. 임시 저장본도 삭제하고 닫을까요?')) return;
  }
  reportDrafts.finish(opts?.preserveDraft);
  clearReportDropHint();
  els.reportModal.classList.add('hidden');
  state.editingReportId = null;
  state.reportFrozen = false;
  state.pendingAttachments = [];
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
function deleteReportVersion(id, deleteVersion, attachments) {
  return api('DELETE', `/api/reports/${id}`, {
    deleteVersion,
    attachment_ids: attachments.map(a => a.id),
  });
}
if (els.reportDeleteBtn) {
  els.reportDeleteBtn.addEventListener('click', async () => {
    const id = state.editingReportId;
    if (!id) return;
    if (!confirm('이 리포트를 삭제하시겠습니까?\n(첨부 파일과 스프린트 그룹 내 멤버 정보도 함께 삭제되며, 모든 팀원에게 전파됩니다.)')) {
      return;
    }
    els.reportDeleteBtn.disabled = true;
    try {
      await deleteReportVersion(id, state.reportDeleteVersion, state.savedAttachments);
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
  try {
    await quickScheduleChange(sched, { status: nextStatusOf(sched.status) });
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
  const owner = state.categories.find(c => c.id === sched.category_id)?.projectId;
  const cats = state.categories.filter(c => !c.frozen && c.projectId === owner);
  if (cats.length < 2) return; // nothing to cycle to
  const curIdx = cats.findIndex((c) => c.id === sched.category_id);
  const next = cats[(curIdx + 1) % cats.length];
  if (!next || next.id === sched.category_id) return;
  try {
    await quickScheduleChange(sched, { category_id: next.id });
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
      reportDrafts.save();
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
      const row = state.reports.find(r => r.id === id);
      if (!row) return;
      try {
        await deleteReportVersion(id, row.deleteVersion, row.attachments);
        await refreshReportsForScope();
      } catch (err) {
        showToast('삭제 실패: ' + err.message, 'error');
        if (err.status === 409) await refreshReportsForScope();
      }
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
  if (!state.canWrite || state.reportFrozen) return;
  await withSubmitGuard(els.reportForm, async () => {
    const snapshot = snapshotReportForm();
    const payload = {
      report_date: snapshot.report_date,
      body: snapshot.body,
      category_ids: selectedCategoryIdsFromForm(),
      exclude_from_team: snapshot.excludeFromTeam ? 1 : 0,
    };
    els.reportModal.inert = true;
    let saved;
    try {
      if (!state.editingReportId) {
        // A clicked bar identifies the new report's schedule. On edit it
        // only selects the report, which may have other links outside this view.
        if (state.reportLinkedSchedule) {
          payload.schedule_ids = [state.reportLinkedSchedule.schedule.id];
          payload.daily = true;
        }
        saved = await api('POST', '/api/reports', payload);
        state.editingReportId = saved.id;
      } else if (isReportModalDirty(true)) {
        const before = state.reportModalSnapshot;
        if (before.entries.length) {
          delete payload.body;
          const changes = snapshot.entries.filter((item, i) => item.text !== before.entries[i].text);
          if (changes.length || snapshot.body) payload.personalEdit = { changes, append: snapshot.body };
        } else if (snapshot.body === before.body) delete payload.body;
        else payload.base_body = before.body;
        if (snapshot.report_date === before.report_date) delete payload.report_date;
        else payload.base_report_date = before.report_date;
        if (snapshot.categoryIds === before.categoryIds) delete payload.category_ids;
        else payload.base_category_ids = before.categoryIds ? before.categoryIds.split(',').map(Number) : [];
        if (snapshot.excludeFromTeam === before.excludeFromTeam) delete payload.exclude_from_team;
        saved = await api('PUT', `/api/reports/${state.editingReportId}`, payload);
      }
      if (saved && state.pendingAttachments.length) {
        state.reportDeleteVersion = saved.deleteVersion;
        renderReportBody(saved, true);
        fitReportEntries();
        state.reportModalSnapshot = { ...snapshotReportForm(), pendingCount: 0 };
        reportDrafts.committed(saved);
      }
      if (state.pendingAttachments.length && !(await uploadPendingAttachments())) {
        els.reportModalTitle.textContent = '리포트 저장됨 · 첨부 재시도 필요';
        els.reportForm.querySelector('[type=submit]').textContent = '저장 및 첨부 재시도';
        if (!state.reportPartial) els.reportDeleteBtn?.classList.remove('hidden');
      } else {
        closeReportModal({ skipDirtyCheck: true });
      }
    } catch (err) {
      alert(`저장 실패: ${mapServerError(err)}`);
      return;
    } finally {
      els.reportModal.inert = false;
    }
    await refreshReportsForScope().catch(() => showToast('저장됐지만 목록 갱신에 실패했습니다.', 'error'));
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
  const id = state.editingReportId;
  const r = await api('GET', `/api/reports/${id}`);
  if (state.editingReportId !== id) return;
  renderAttachmentList(r.attachments);
  await refreshReportsForScope();
}

async function sendReportFile(report, item) {
  const headers = state.projectId ? { 'X-Aletheia-Project': String(state.projectId) } : {};
  // SubtleCrypto is available on localhost and secure origins.
  if (crypto.subtle) {
    const bytes = await crypto.subtle.digest('SHA-256', await item.file.arrayBuffer());
    headers['X-Aletheia-SHA256'] = Array.from(new Uint8Array(bytes),
      byte => byte.toString(16).padStart(2, '0')).join('');
  }
  const body = new FormData();
  body.append('file', item.file, item.display_name);
  const send = () => fetch(`/api/reports/${report}/attachments/upload`, {
    method: 'POST', headers, body,
  });
  // Retry one broken connection. An explicit HTTP rejection needs user action.
  let res;
  try { res = await send(); }
  catch {
    await new Promise(resolve => setTimeout(resolve, 500));
    res = await send();
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

async function uploadPendingAttachments() {
  const report = state.editingReportId;
  const saved = [...state.savedAttachments];
  const failures = [];
  const retry = [];
  let duplicates = 0;
  for (const item of state.pendingAttachments) {
    try {
      const attachment = await sendReportFile(report, item);
      if (attachment.duplicate) duplicates++;
      if (!saved.some(row => row.id === attachment.id)) saved.push(attachment);
    } catch (err) {
      retry.push(item);
      failures.push(`${item.display_name} · ${mapServerError(err)}`);
    }
  }
  state.pendingAttachments = retry;
  renderAttachmentList(saved);
  reportDrafts.save();
  if (duplicates) showToast('이미 첨부된 동일 파일 ' + duplicates + '개를 확인했습니다.', 'info');
  if (failures.length)
    alert('다음 파일을 첨부하지 못했습니다. 저장을 누르면 실패한 파일만 다시 시도합니다.\n' +
      failures.join('\n'));
  return !failures.length;
}

function canAttachReportFiles() {
  return state.canWrite && !state.reportFrozen && !els.attachmentFileInput.disabled &&
    !els.reportModal.classList.contains('hidden') && !els.reportModal.inert && !els.reportForm._submitting;
}

async function addReportFiles(files) {
  if (!canAttachReportFiles() || !files.length) return;
  const tooLarge = files.filter(file => file.size > attachmentLimit.bytes);
  if (tooLarge.length)
    alert(attachmentLimit.message + ' 제외된 파일\n' +
      tooLarge.map(file => file.name).join('\n'));
  for (const file of files) {
    if (!tooLarge.includes(file))
      state.pendingAttachments.push({ kind: 'upload', file, display_name: file.name });
  }
  reportDrafts.save();
  if (!state.editingReportId) {
    renderAttachmentList([]);
    return;
  }
  if (!state.pendingAttachments.length) return;
  await withSubmitGuard(els.reportForm, async () => {
    els.reportModal.inert = true;
    try {
      await uploadPendingAttachments();
    } finally {
      els.reportModal.inert = false;
    }
    await refreshReportsForScope().catch(() => showToast('첨부 목록 갱신에 실패했습니다.', 'error'));
  });
}

els.attachmentFileInput.addEventListener('change', e => {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  addReportFiles(files);
});

const reportDropCard = els.reportModal.querySelector('.report-modal-card');
function clearReportDropHint() {
  els.reportModal.classList.remove('is-file-drop');
}

function handleReportFileDrag(e) {
  const transfer = e.dataTransfer;
  if (els.reportModal.classList.contains('hidden') || !transfer ||
      !(Array.from(transfer.types).includes('Files') || transfer.files.length)) return;

  // Prevent the browser from navigating away from the draft, even on a miss.
  e.preventDefault();
  const allowed = reportDropCard.contains(e.target) && canAttachReportFiles();
  if (e.type !== 'drop') {
    transfer.dropEffect = allowed ? 'copy' : 'none';
    els.reportModal.classList.toggle('is-file-drop', allowed);
    return;
  }
  clearReportDropHint();
  if (!allowed) return;

  // Read the drag store synchronously while the drop event still has access.
  const items = Array.from(transfer.items || []).filter(item => item.kind === 'file');
  const files = items.length
    ? items.filter(item => !item.webkitGetAsEntry?.()?.isDirectory).map(item => item.getAsFile()).filter(Boolean)
    : Array.from(transfer.files);
  if (files.length < items.length) showToast('폴더는 제외됩니다. 파일을 직접 끌어다 놓으세요.', 'info');
  addReportFiles(files);
}

for (const type of ['dragenter', 'dragover', 'drop'])
  document.addEventListener(type, handleReportFileDrag, true);
reportDropCard.addEventListener('dragleave', e => {
  if (!reportDropCard.contains(e.relatedTarget)) clearReportDropHint();
});
document.addEventListener('dragend', clearReportDropHint);
window.addEventListener('blur', clearReportDropHint);

els.attachmentList.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  if (btn.dataset.action === 'delete-attachment') {
    const rawId = btn.dataset.id || '';
    if (rawId.startsWith('pending-')) {
      // Pending attachment — just drop from in-memory buffer.
      const idx = Number(rawId.slice('pending-'.length));
      state.pendingAttachments.splice(idx, 1);
      reportDrafts.save();
      renderAttachmentList(state.savedAttachments);
      if (!state.pendingAttachments.length) {
        els.reportModalTitle.textContent = state.editingReportId ? '리포트 편집' : '리포트 작성';
        els.reportForm.querySelector('[type=submit]').textContent = '저장';
      }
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
