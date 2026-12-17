// ---------- 공동작업 (Teams 등에서 공유된 링크 모음) ----------
// Project members can read explicitly shared links. Only local records are editable.
let collabLoadError = '';

async function selectCollabView() {
  state.scope = 'collab';
  state.selectedCategoryId = null;
  state.expandConnected = false;
  renderCategories();
  await loadCollabLinks();
  renderCategoryView();
  queueSaveLastView();
}

async function loadCollabLinks() {
  try {
    state.collabLinks = await api('GET', '/api/collab-links');
    collabLoadError = '';
  } catch (err) {
    state.collabLinks = [];
    collabLoadError = err && err.status === 403
      ? '이 IP 에서는 공동작업 링크를 볼 수 없습니다 (허용된 IP 에서만 가능).'
      : `공동작업 링크를 불러오지 못했습니다: ${err && err.message}`;
  }
}

// http(s) 만 저장 가능. 스킴 없이 붙여 넣은 주소(teams.microsoft.com/...)는 https:// 를 붙여 준다.
function normalizeCollabUrl(raw) {
  const formatError = { error: '올바른 링크 형식이 아닙니다. 예: https://teams.microsoft.com/...' };
  let s = String(raw || '').trim();
  if (!s) return { error: '링크(URL)를 입력해주세요.' };
  const hadScheme = /^[a-z][a-z0-9+.-]*:/i.test(s);
  if (!hadScheme) s = `https://${s}`;
  let u;
  try { u = new URL(s); } catch { return formatError; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { error: 'http:// 또는 https:// 로 시작하는 링크만 저장할 수 있습니다.' };
  }
  if (!u.hostname || /\s/.test(s)) return formatError;
  // 스킴 없이 입력한 경우엔 도메인 형태(점 포함)일 때만 링크로 인정 — 일반 단어 오입력 방지.
  if (!hadScheme && !u.hostname.includes('.')) return formatError;
  return { url: s };
}

function collabHost(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

function collabMatches(l, q) {
  if (!q) return true;
  const hay = [l.title, l.description, l.url, l.tag, l.category_name, l.owner]
    .filter(Boolean).join('\n').toLowerCase();
  return q.split(/\s+/).filter(Boolean).every((t) => hay.includes(t));
}

function renderCollabView() {
  const all = state.collabLinks.concat(state.team.merged.links || []);
  const hiddenCount = all.filter((l) => l.hidden).length;
  const q = state.collabQuery.trim().toLowerCase();
  const rows = all
    .filter((l) => state.collabShowHidden || !l.hidden)
    .filter((l) => collabMatches(l, q));

  els.collabShowHidden.checked = state.collabShowHidden;
  const parts = [`링크 ${all.length - hiddenCount}건`];
  if (hiddenCount > 0) parts.push(`숨김 ${hiddenCount}건`);
  if (q) parts.push(`검색 결과 ${rows.length}건`);
  els.collabSummary.textContent = collabLoadError ||
    `Teams 채팅 등에서 공유된 링크를 설명과 함께 모아 둡니다 · ${parts.join(' · ')}`;

  els.collabRows.innerHTML = '';
  if (rows.length === 0) {
    const tr = document.createElement('tr');
    let msg = '아직 저장된 링크가 없습니다. 「+ 링크 추가」로 Teams 링크를 기록해 보세요.';
    if (collabLoadError) msg = collabLoadError;
    else if (q) msg = '검색 결과가 없습니다.';
    else if (all.length > 0) msg = '표시할 링크가 없습니다. 「숨긴 항목 보기」를 켜면 숨긴 링크가 보입니다.';
    else if (state.projectId) msg = '이 프로젝트에 표시할 링크가 없습니다. 전체 보기 → 공동작업 → 편집에서 표시할 프로젝트를 선택하세요.';
    tr.innerHTML = `<td colspan="5" class="muted collab-empty">${escapeHtml(msg)}</td>`;
    els.collabRows.appendChild(tr);
    return;
  }

  const projectNames = new Map(Array.from($('#home-project').options, opt => [Number(opt.value), opt.text]));
  for (const l of rows) {
    const tr = document.createElement('tr');
    if (l.hidden) tr.classList.add('collab-hidden-row');
    const safeUrl = escapeHtml(l.url);
    const titleText = l.title || collabHost(l.url) || l.url;
    const related = [];
    if (l.owner) related.push(teamOwnerSuffix(l.owner));
    else if (l.shared_project_ids?.length) {
      const names = l.shared_project_ids.map(id => projectNames.get(id)).filter(Boolean);
      related.push(`<span class="collab-tag">팀 공유 · ${escapeHtml(names.join(', '))}</span>`);
    }
    if (!state.projectId) for (const id of l.project_ids || []) {
      const name = projectNames.get(id);
      if (name) related.push(`<span class="collab-tag">${escapeHtml(name)}</span>`);
    }
    if (l.category_name) {
      const color = /^#[0-9a-f]{6}$/i.test(l.category_color || '') ? l.category_color : 'var(--primary)';
      related.push(`<span class="collab-cat"><span class="swatch" style="background:${color}"></span>${escapeHtml(l.category_name)}</span>`);
    }
    if (l.tag) related.push(`<span class="collab-tag">${escapeHtml(l.tag)}</span>`);
    const created = formatCommentTimestamp(l.created_at);
    tr.innerHTML = `
      <td>
        <a class="collab-title" href="${safeUrl}" target="_blank" rel="noopener noreferrer" title="${safeUrl}">${escapeHtml(titleText)}</a>
        ${l.hidden ? '<span class="collab-hidden-badge">숨김</span>' : ''}
        <div class="collab-url" title="${safeUrl}">${safeUrl}</div>
      </td>
      <td class="collab-desc">${l.description ? linkifyHtml(l.description) : '<span class="muted">—</span>'}</td>
      <td>${related.join('') || '<span class="muted">—</span>'}</td>
      <td title="${escapeHtml(created)}">${escapeHtml(created.slice(0, 10))}</td>
      <td class="actions">
        ${l.owner ? '<span class="muted">읽기 전용</span>' : `
        <button class="btn" data-collab-action="edit" data-id="${l.id}">편집</button>
        <button class="btn" data-collab-action="${l.hidden ? 'unhide' : 'hide'}" data-id="${l.id}">${l.hidden ? '숨김 해제' : '숨기기'}</button>
        <button class="btn btn-danger" data-collab-action="delete" data-id="${l.id}">삭제</button>`}
      </td>
    `;
    if (l.multipleProjects) {
      for (const action of tr.querySelectorAll('[data-collab-action]:not([data-collab-action="edit"])')) action.remove();
      tr.querySelector('[data-collab-action="edit"]').textContent = '공유 설정';
    }
    els.collabRows.appendChild(tr);
  }
}

function fillCollabCategoryOptions(selectedId) {
  const sel = els.collabForm.elements.category_id;
  sel.innerHTML = '<option value="">없음</option>';
  for (const c of state.categories) {
    const opt = document.createElement('option');
    opt.value = String(c.id);
    opt.textContent = categoryLabel(c);
    sel.appendChild(opt);
  }
  sel.value = selectedId ? String(selectedId) : '';
}

function showCollabUrlError(msg) {
  els.collabUrlError.textContent = msg || '';
  els.collabUrlError.classList.toggle('hidden', !msg);
  els.collabForm.elements.url.classList.toggle('invalid', !!msg);
}

function openCollabModal(link) {
  state.editingCollabId = link ? link.id : null;
  els.collabModalTitle.textContent = link ? '링크 편집' : '링크 추가';
  const f = els.collabForm.elements;
  f.url.value = link ? link.url : '';
  f.title.value = link ? link.title : '';
  f.description.value = link ? link.description : '';
  f.tag.value = link ? link.tag : '';
  fillCollabCategoryOptions(link ? link.category_id : null);
  if (link?.category_id && !f.category_id.value) {
    f.category_id.add(new Option(link.category_name, String(link.category_id), false, true));
  }
  for (const field of [f.url, f.title, f.description, f.category_id, f.tag])
    field.disabled = !!link?.multipleProjects;
  const projects = $('#collab-project-list');
  projects.replaceChildren();
  const selected = new Set(link ? link.project_ids : [state.projectId]);
  for (const option of $('#home-project').options) {
    if (!option.value || option.dataset.frozen || (state.projectId && Number(option.value) !== state.projectId)) continue;
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.name = 'project';
    input.value = option.value;
    input.defaultChecked = selected.has(Number(option.value));
    label.append(input, option.text);
    const group = document.createElement('div');
    const shareLabel = document.createElement('label');
    const share = document.createElement('input');
    share.type = 'checkbox';
    share.name = 'share';
    share.dataset.project = option.value;
    share.checked = !!link?.shared_project_ids?.includes(Number(option.value));
    share.disabled = !!link?.hidden;
    share.setAttribute('aria-label', option.text + ' 팀 공유');
    share.onchange = () => { if (share.checked) input.checked = true; };
    input.onchange = () => { if (!input.checked) share.checked = false; };
    shareLabel.append(share, '팀 공유');
    group.append(label, shareLabel);
    projects.append(group);
  }
  $('#collab-projects').classList.toggle('hidden', !projects.childElementCount);
  if (link) {
    const updated = link.updated_at && link.updated_at !== link.created_at
      ? ` · 수정 ${formatCommentTimestamp(link.updated_at)}`
      : '';
    els.collabModalMeta.textContent = `등록 ${formatCommentTimestamp(link.created_at)}${updated}`;
    if (link.multipleProjects) els.collabModalMeta.textContent = '이 프로젝트의 공유 설정만 변경합니다. 링크 편집과 삭제는 전체에서 할 수 있습니다.';
    els.collabModalMeta.classList.remove('hidden');
  } else {
    els.collabModalMeta.classList.add('hidden');
  }
  showCollabUrlError('');
  els.collabModal.classList.remove('hidden');
  f.url.focus();
}

function closeCollabModal() {
  els.collabModal.classList.add('hidden');
  state.editingCollabId = null;
}

const COLLAB_ERROR_MESSAGES = {
  invalid_url: 'http:// 또는 https:// 로 시작하는 올바른 링크를 입력해주세요.',
  invalid_title: '제목은 200자 이하로 입력해주세요.',
  invalid_description: '설명은 5000자 이하로 입력해주세요.',
  invalid_tag: '태그는 100자 이하로 입력해주세요.',
  invalid_category: '선택한 카테고리를 찾을 수 없습니다. 다시 선택해주세요.',
  not_found: '이미 삭제된 링크입니다.',
};

function collabErrorMessage(err) {
  if (err?.message === 'invalid_project') return '프로젝트가 변경되었습니다. 새로고침하세요.';
  return COLLAB_ERROR_MESSAGES[err && err.message] || (err && err.message) || '알 수 없는 오류';
}

els.collabBtn.addEventListener('click', () => {
  selectCollabView();
});

els.collabAddBtn.addEventListener('click', () => openCollabModal(null));

els.collabSearch.addEventListener('input', (e) => {
  state.collabQuery = e.target.value || '';
  renderCollabView();
});

els.collabShowHidden.addEventListener('change', () => {
  state.collabShowHidden = els.collabShowHidden.checked;
  renderCollabView();
});

els.collabForm.elements.url.addEventListener('input', () => showCollabUrlError(''));

els.collabForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = els.collabForm.elements;
  const norm = normalizeCollabUrl(f.url.value);
  if (norm.error) {
    showCollabUrlError(norm.error);
    f.url.focus();
    return;
  }
  f.url.value = norm.url;
  const body = f.url.disabled ? {} : {
    url: norm.url,
    title: f.title.value.trim(),
    description: f.description.value.trim(),
    tag: f.tag.value.trim(),
    category_id: f.category_id.value ? Number(f.category_id.value) : null,
  };
  const editingId = state.editingCollabId;
  const projects = Array.from($('#collab-project-list').querySelectorAll('input[name=project]'));
  body.shared_project_ids = Array.from($('#collab-project-list').querySelectorAll('input[name=share]:checked'), p => Number(p.dataset.project));
  if (projects.length && (!editingId || projects.some(p => p.checked !== p.defaultChecked))) {
    body.project_ids = projects.filter(p => p.checked).map(p => Number(p.value));
  }
  try {
    if (editingId) {
      await api('PUT', `/api/collab-links/${editingId}`, body);
    } else {
      await api('POST', '/api/collab-links', body);
    }
  } catch (err) {
    if (err && err.message === 'invalid_url') showCollabUrlError(collabErrorMessage(err));
    else showToast(`저장 실패: ${collabErrorMessage(err)}`, 'error');
    return;
  }
  closeCollabModal();
  await loadCollabLinks();
  renderCollabView();
});

els.collabModal.addEventListener('click', (e) => {
  if (e.target === els.collabModal || e.target.matches('[data-collab-close]')) closeCollabModal();
});

els.collabModal.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeCollabModal();
});

els.collabRows.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-collab-action]');
  if (!btn) return;
  const id = Number(btn.dataset.id);
  const link = state.collabLinks.find((l) => l.id === id);
  if (!link) return;
  const action = btn.dataset.collabAction;
  const label = link.title || collabHost(link.url) || link.url;
  try {
    if (action === 'edit') {
      openCollabModal(link);
      return;
    }
    if (action === 'hide' || action === 'unhide') {
      await api('PUT', `/api/collab-links/${id}`, { hidden: action === 'hide' });
    } else if (action === 'delete') {
      if (!confirm(`「${label}」 링크를 영구 삭제하시겠습니까?\n삭제하면 되돌릴 수 없습니다. 목록에서만 치우려면 「숨기기」를 사용하세요.`)) return;
      await api('DELETE', `/api/collab-links/${id}`);
    } else {
      return;
    }
  } catch (err) {
    showToast(`처리 실패: ${collabErrorMessage(err)}`, 'error');
  }
  await loadCollabLinks();
  renderCollabView();
});
