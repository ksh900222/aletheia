const teamManageEls = {
  modal:       document.getElementById('team-manage-modal'),
  openBtn:     document.getElementById('team-manage-btn'),
  rows:        document.getElementById('team-manage-rows'),
  count:       document.getElementById('team-manage-count'),
  addForm:     document.getElementById('team-manage-add-form'),
  csvText:     document.getElementById('team-manage-csv'),
  csvFile:     document.getElementById('team-manage-csv-file'),
  csvApply:    document.getElementById('team-manage-csv-apply'),
  tokenInput:  document.getElementById('team-manage-token-input'),
  tokenSave:   document.getElementById('team-manage-token-save'),
};

async function refreshTeamManageToken() {
  if (!teamManageEls.tokenInput) return;
  try {
    const res = await fetch('/api/team/token');
    if (!res.ok) return;
    const data = await res.json();
    teamManageEls.tokenInput.value = data.token || '';
  } catch { /* network blip */ }
}

async function openTeamManageModal() {
  await Promise.all([refreshTeamManageList(), refreshTeamManageToken()]);
  teamManageEls.modal.classList.remove('hidden');
}
function closeTeamManageModal() {
  teamManageEls.modal.classList.add('hidden');
}

async function refreshTeamManageList() {
  let peers = [];
  let selfName = '';
  try {
    const res = await fetch('/api/team/peers');
    if (res.ok) {
      const data = await res.json();
      peers = data.peers || [];
      selfName = data.selfName || '';
    }
  } catch { /* network blip */ }
  // Self-row dedup: 같은 host+port 를 가리키는 isSelf 행이 2개 이상이면,
  // self.name 과 일치하는 행만 노출하고 나머지는 숨김. 서버측 receiver 가드가
  // 이미 신규 유입을 막지만, 과거에 누적된 stale 행이 남아 있을 때 UI 에서
  // 본인이 두 명으로 보이는 혼란을 방지.
  const selfRows = peers.filter((p) => p.isSelf);
  if (selfRows.length > 1 && selfName) {
    const canonical = selfRows.find((p) => p.name === selfName) || selfRows[0];
    peers = peers.filter((p) => !p.isSelf || p === canonical);
  }
  teamManageEls.count.textContent = `(${peers.length}명)`;
  teamManageEls.rows.innerHTML = '';
  if (peers.length === 0) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td colspan="4" class="muted" style="text-align:center; padding:14px;">등록된 팀원 없음</td>';
    teamManageEls.rows.appendChild(tr);
    return;
  }
  for (const p of peers) {
    const tr = document.createElement('tr');
    tr.dataset.name = p.name;
    if (p.isSelf) tr.classList.add('team-self-row');
    const nameCell = p.isSelf
      ? `<span class="display-name">${escapeHtml(p.name)}</span> <span class="team-self-badge">본인</span>`
      : `<span class="display-name">${escapeHtml(p.name)}</span>`;
    const actionsCell = p.isSelf
      ? `<button class="btn" data-action="self-rename">이름 변경</button>
         <span class="muted" style="font-size:11px;">IP·포트는 자동</span>`
      : `<button class="btn" data-action="edit">편집</button>
         <button class="btn btn-danger" data-action="remove">삭제</button>`;
    tr.innerHTML = `
      <td>${nameCell}</td>
      <td><span class="display-host">${escapeHtml(p.host)}</span></td>
      <td><span class="display-port">${p.port}</span></td>
      <td class="actions">${actionsCell}</td>
    `;
    teamManageEls.rows.appendChild(tr);
  }
}

if (teamManageEls.tokenSave) {
  teamManageEls.tokenSave.addEventListener('click', async () => {
    const token = String(teamManageEls.tokenInput.value || '');
    if (!token.trim()) {
      showToast('token 이 비어있습니다.', 'error');
      return;
    }
    try {
      const res = await fetch('/api/team/set-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(`token 저장 실패: ${err.detail || err.error || res.status}`, 'error');
        return;
      }
      showToast('팀 token 저장됨 — 다음 cross-peer 요청부터 적용');
    } catch (e) {
      showToast(`오류: ${e.message}`, 'error');
    }
  });
}

if (teamManageEls.addForm) {
  teamManageEls.addForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(teamManageEls.addForm);
    const name = String(fd.get('name') || '').trim();
    const host = String(fd.get('host') || '').trim();
    const port = Number(fd.get('port'));
    try {
      const res = await fetch('/api/team/peer-add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, host, port }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(`추가 실패: ${err.detail || err.error || res.status}`, 'error');
        return;
      }
      showToast(`'${name}' 추가됨`);
      teamManageEls.addForm.reset();
      await refreshTeamManageList();
    } catch (e) {
      showToast(`추가 오류: ${e.message}`, 'error');
    }
  });
}

if (teamManageEls.rows) {
  teamManageEls.rows.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const tr = btn.closest('tr');
    if (!tr || !tr.dataset.name) return;
    const action = btn.dataset.action;

    if (action === 'remove') {
      const name = tr.dataset.name;
      if (!confirm(`'${name}'을(를) 정말 삭제하시겠습니까?\n\n이 작업은 모든 팀원의 목록에서도 제거됩니다 (자동 전파).`)) return;
      try {
        const res = await fetch('/api/team/peer-remove', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          showToast(`삭제 실패: ${err.error || res.status}`, 'error');
          return;
        }
        showToast(`'${name}' 삭제됨`);
        await refreshTeamManageList();
      } catch (e) {
        showToast(`삭제 오류: ${e.message}`, 'error');
      }
    } else if (action === 'self-rename') {
      const original = tr.dataset.name;
      const newName = window.prompt(
        '새 이름을 입력하세요. (이 변경은 team_settings.json 에 저장되고 다른 팀원들에게도 자동 전파됩니다.)',
        original
      );
      if (newName === null) return;
      const trimmed = String(newName).trim();
      if (!trimmed) {
        showToast('이름이 비어 있습니다.', 'error');
        return;
      }
      if (trimmed === original) return;
      try {
        const res = await fetch('/api/team/self-rename', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: trimmed }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          showToast(`이름 변경 실패: ${err.detail || err.error || res.status}`, 'error');
          return;
        }
        showToast(`'${trimmed}' 으로 변경됨`);
        await refreshTeamManageList();
      } catch (e) {
        showToast(`오류: ${e.message}`, 'error');
      }
    } else if (action === 'edit') {
      const original = tr.dataset.name;
      const curName = tr.querySelector('.display-name').textContent;
      const curHost = tr.querySelector('.display-host').textContent;
      const curPort = tr.querySelector('.display-port').textContent;
      tr.dataset.original = original;
      tr.innerHTML = `
        <td><input class="edit-name" value="${escapeHtml(curName)}" /></td>
        <td><input class="edit-host" value="${escapeHtml(curHost)}" /></td>
        <td><input class="edit-port" type="number" min="1" max="65535" value="${escapeHtml(curPort)}" /></td>
        <td class="actions">
          <button class="btn btn-primary" data-action="save">저장</button>
          <button class="btn" data-action="cancel">취소</button>
        </td>
      `;
    } else if (action === 'save') {
      const original = tr.dataset.original;
      const name = tr.querySelector('.edit-name').value.trim();
      const host = tr.querySelector('.edit-host').value.trim();
      const port = Number(tr.querySelector('.edit-port').value);
      try {
        const res = await fetch('/api/team/peer-edit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ originalName: original, name, host, port }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          showToast(`수정 실패: ${err.detail || err.error || res.status}`, 'error');
          return;
        }
        showToast(`'${name}' 수정됨`);
        await refreshTeamManageList();
      } catch (e) {
        showToast(`수정 오류: ${e.message}`, 'error');
      }
    } else if (action === 'cancel') {
      await refreshTeamManageList();
    }
  });
}

if (teamManageEls.csvFile) {
  teamManageEls.csvFile.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      teamManageEls.csvText.value = text;
    } catch (err) {
      showToast(`파일 읽기 실패: ${err.message}`, 'error');
    } finally {
      e.target.value = ''; // allow re-select of same file
    }
  });
}

if (teamManageEls.csvApply) {
  teamManageEls.csvApply.addEventListener('click', async () => {
    const csv = teamManageEls.csvText.value.trim();
    if (!csv) { showToast('CSV 내용이 비어있습니다', 'error'); return; }
    const modeEl = document.querySelector('input[name="bulk-mode"]:checked');
    const mode = modeEl ? modeEl.value : 'merge';
    if (mode === 'replace' &&
        !confirm('전체 팀원 목록을 이 CSV로 교체합니다. 기존 항목은 모두 삭제됩니다. 계속할까요?')) {
      return;
    }
    try {
      const res = await fetch('/api/team/peer-bulk-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv, mode }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (err.errors && err.errors.length > 0) {
          const summary = err.errors
            .map((e) => `${e.line}행: ${e.message}`)
            .slice(0, 3)
            .join(' / ');
          showToast(`CSV 검증 실패 — ${summary}`, 'error', 6000);
        } else {
          showToast(`적용 실패: ${err.error || res.status}`, 'error');
        }
        return;
      }
      const data = await res.json();
      showToast(`CSV 적용 완료 (${data.mode} · ${data.accepted}명)`);
      teamManageEls.csvText.value = '';
      await refreshTeamManageList();
    } catch (e) {
      showToast(`적용 오류: ${e.message}`, 'error');
    }
  });
}

if (teamManageEls.modal) {
  teamManageEls.modal.addEventListener('click', (e) => {
    if (e.target === teamManageEls.modal || e.target.matches('[data-close]')) {
      closeTeamManageModal();
    }
  });
}

if (teamManageEls.openBtn) {
  teamManageEls.openBtn.addEventListener('click', openTeamManageModal);
}

// 「내 목록 전파」 버튼은 UI 에서 제거됨 — boot announce + onChange broadcast
// 가 자동으로 같은 일을 하므로 수동 트리거가 사실상 redundant 였음.
// /api/team/peer-announce 라우트와 broadcaster.announceCurrentList 함수는
// admin / debugging 용도로 유지.

loadTeamState();

// ───── Archive management (archived peer import + project freeze) ─────

const archiveEls = {
  modal:          document.getElementById('archive-modal'),
  openBtn:        document.getElementById('archive-manage-btn'),
  exportBtn:      document.getElementById('archive-export-btn'),
  peerSelect:     document.getElementById('archive-peer-select'),
  importPeerBtn:  document.getElementById('archive-import-peer-btn'),
  fileInput:      document.getElementById('archive-file-input'),
  importFileBtn:  document.getElementById('archive-import-file-btn'),
  peersList:      document.getElementById('archived-peers-list'),
  freezeBtn:      document.getElementById('freeze-btn'),
  frozenBanner:   document.getElementById('frozen-banner'),
};

state.archivedPeers = [];  // [{owner, imported_at, counts}]
state.frozen = false;

async function loadArchivedPeers() {
  try {
    state.archivedPeers = await api('GET', '/api/archive/peers');
  } catch { state.archivedPeers = []; }
  renderArchivedPeersList();
  populatePeerSelect();
}

function renderArchivedPeersList() {
  if (!archiveEls.peersList) return;
  archiveEls.peersList.innerHTML = '';
  if (state.archivedPeers.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.style.fontSize = '12px';
    empty.textContent = '아직 보관 중인 팀원 데이터가 없습니다.';
    archiveEls.peersList.appendChild(empty);
    return;
  }
  for (const p of state.archivedPeers) {
    const row = document.createElement('div');
    row.className = 'archived-peer-row';
    const importedAt = (p.imported_at || '').replace(' ', ' ');
    row.innerHTML = `
      <span class="name">${escapeHtml(p.owner)}</span>
      <span class="badge">카테고리 ${p.counts.categories}</span>
      <span class="badge">스케줄 ${p.counts.schedules}</span>
      <span class="badge">리포트 ${p.counts.reports}</span>
      <span class="badge">${escapeHtml(importedAt)}</span>
      <span class="spacer"></span>
      <button type="button" class="btn btn-danger" data-action="delete-archived" data-owner="${escapeHtml(p.owner)}">삭제</button>
    `;
    archiveEls.peersList.appendChild(row);
  }
}

function populatePeerSelect() {
  if (!archiveEls.peerSelect) return;
  const peers = (state.team.peers || []).filter((p) => p.status === 'ok');
  archiveEls.peerSelect.innerHTML = '';
  if (peers.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '(연결된 팀원 없음 — 팀모드 ON + 온라인 필요)';
    archiveEls.peerSelect.appendChild(opt);
    archiveEls.peerSelect.disabled = true;
    return;
  }
  archiveEls.peerSelect.disabled = false;
  for (const p of peers) {
    const opt = document.createElement('option');
    opt.value = p.name;
    opt.textContent = p.name;
    archiveEls.peerSelect.appendChild(opt);
  }
}

function openArchiveModal() {
  if (!archiveEls.modal) return;
  loadArchivedPeers();
  archiveEls.modal.classList.remove('hidden');
}

function closeArchiveModal() {
  if (archiveEls.modal) archiveEls.modal.classList.add('hidden');
}

if (archiveEls.openBtn) {
  archiveEls.openBtn.addEventListener('click', openArchiveModal);
}

if (archiveEls.modal) {
  archiveEls.modal.addEventListener('click', (e) => {
    if (e.target === archiveEls.modal) closeArchiveModal();
    if (e.target.matches('[data-close]')) closeArchiveModal();
    const delBtn = e.target.closest('[data-action="delete-archived"]');
    if (delBtn) {
      const owner = delBtn.dataset.owner;
      if (!confirm(`「${owner}」의 보관 데이터를 완전히 삭제할까요? 첨부 파일도 함께 삭제됩니다.`)) return;
      api('DELETE', `/api/archive/peers/${encodeURIComponent(owner)}`)
        .then(() => loadArchivedPeers())
        .then(() => loadTeamMerged && loadTeamMerged())
        .catch((err) => showToast('삭제 실패: ' + err.message, 'error'));
    }
  });
}

if (archiveEls.exportBtn) {
  archiveEls.exportBtn.addEventListener('click', () => {
    // 직접 navigation 으로 ZIP 다운로드 (api() 는 JSON 만 처리)
    window.location.href = '/api/archive/export';
  });
}

if (archiveEls.importPeerBtn) {
  archiveEls.importPeerBtn.addEventListener('click', async () => {
    const name = archiveEls.peerSelect && archiveEls.peerSelect.value;
    if (!name) {
      alert('가져올 팀원을 선택해주세요.');
      return;
    }
    if (!confirm(`「${name}」의 전체 데이터를 가져와서 보관할까요?\n\n팀 목록에서 자동 제거되고 스프린트 그룹 복제본도 정리됩니다.`)) return;
    archiveEls.importPeerBtn.disabled = true;
    try {
      const result = await api('POST', '/api/archive/import-from-peer', { name });
      showToast(`${result.owner} 데이터 보관 완료 (스케줄 ${result.table_counts.schedules}개)`, 'success');
      await loadArchivedPeers();
      await loadTeamMerged();
      await loadTeamState();
    } catch (e) {
      showToast('가져오기 실패: ' + e.message, 'error');
    } finally {
      archiveEls.importPeerBtn.disabled = false;
    }
  });
}

if (archiveEls.importFileBtn) {
  archiveEls.importFileBtn.addEventListener('click', async () => {
    const f = archiveEls.fileInput && archiveEls.fileInput.files && archiveEls.fileInput.files[0];
    if (!f) {
      alert('ZIP 파일을 선택해주세요.');
      return;
    }
    archiveEls.importFileBtn.disabled = true;
    try {
      const form = new FormData();
      form.append('archive', f);
      const res = await fetch('/api/archive/import-from-file', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      showToast(`${data.owner} 데이터 보관 완료 (스케줄 ${data.table_counts.schedules}개)`, 'success');
      archiveEls.fileInput.value = '';
      await loadArchivedPeers();
      await loadTeamMerged();
      await loadTeamState();
    } catch (e) {
      showToast('파일 가져오기 실패: ' + e.message, 'error');
    } finally {
      archiveEls.importFileBtn.disabled = false;
    }
  });
}

// ───── Project freeze ─────

async function loadFreezeStatus() {
  try {
    const r = await fetch('/api/admin/freeze-status');
    const d = await r.json();
    state.frozen = !!d.frozen;
    state.frozenAt = d.frozenAt;
  } catch { state.frozen = false; }
  applyFrozenUI();
}

function applyFrozenUI() {
  document.body.classList.toggle('project-frozen', state.frozen);
  if (archiveEls.freezeBtn) archiveEls.freezeBtn.classList.toggle('hidden', state.frozen);
  if (archiveEls.frozenBanner) {
    archiveEls.frozenBanner.classList.toggle('hidden', !state.frozen);
    if (state.frozen && state.frozenAt) {
      const d = new Date(state.frozenAt);
      archiveEls.frozenBanner.title = `프로젝트 동결: ${d.toLocaleString('ko-KR')}`;
    }
  }
}

if (archiveEls.freezeBtn) {
  archiveEls.freezeBtn.addEventListener('click', async () => {
    if (!confirm('프로젝트를 동결하면 모든 편집 (추가/수정/삭제) 이 차단됩니다.\n\n해제하려면 data/team_settings.json 의 frozen 을 false 로 직접 수정해야 합니다.\n\n진행할까요?')) return;
    try {
      const r = await fetch('/api/admin/freeze', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
      state.frozen = true;
      state.frozenAt = d.frozenAt;
      applyFrozenUI();
      showToast('프로젝트가 동결되었습니다.', 'success', 5000);
    } catch (e) {
      showToast('동결 실패: ' + e.message, 'error');
    }
  });
}

loadFreezeStatus();
loadArchivedPeers();
