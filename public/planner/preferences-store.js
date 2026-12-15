// ---------- Resizable table columns ----------
// Each .schedules.resizable table starts with widths declared via inline
// style on its <th>. Saved widths in localStorage take precedence so the
// user's manual adjustments persist across category switches and reloads.
function loadColWidths(tableId) {
  try {
    return JSON.parse(localStorage.getItem(`colwidths:${tableId}`) || 'null');
  } catch {
    return null;
  }
}
function saveColWidths(tableId, widths) {
  try {
    localStorage.setItem(`colwidths:${tableId}`, JSON.stringify(widths));
  } catch {
    /* quota / disabled — non-fatal */
  }
}
function makeTableResizable(tableEl) {
  if (!tableEl || !tableEl.id) return;
  const tableId = tableEl.id;
  const ths = Array.from(tableEl.querySelectorAll('thead th'));
  if (ths.length === 0) return;

  // Apply saved widths over the inline defaults.
  const saved = loadColWidths(tableId);
  if (Array.isArray(saved) && saved.length === ths.length) {
    ths.forEach((th, i) => {
      if (typeof saved[i] === 'number' && saved[i] > 0) {
        th.style.width = saved[i] + 'px';
      }
    });
  }

  ths.forEach((th, idx) => {
    if (idx === ths.length - 1) return; // last column has no handle
    if (th.querySelector('.col-resize-handle')) return; // idempotent
    const handle = document.createElement('div');
    handle.className = 'col-resize-handle';
    th.appendChild(handle);

    // H-18: pointer events.
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startWidth = th.offsetWidth;
      handle.classList.add('dragging');

      function onMove(ev) {
        const dx = ev.clientX - startX;
        const newWidth = Math.max(40, startWidth + dx);
        th.style.width = newWidth + 'px';
      }
      function onUp() {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onUp);
        handle.classList.remove('dragging');
        const widths = ths.map((t) => t.offsetWidth);
        saveColWidths(tableId, widths);
      }
      try { handle.setPointerCapture(e.pointerId); } catch {}
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onUp);
    });
  });
}

// ---------- 마지막 본 영역 기억 (localStorage) ----------
// 새로고침해도 사용자가 보던 카테고리/scope 로 복귀. boot 시 categories
// 로드 후 한 번만 사용 — 이후 모든 scope 전환은 setLastView() 가 즉시 갱신.
const LAST_VIEW_KEY = 'aletheia.lastView';
function saveLastView() {
  try {
    localStorage.setItem(LAST_VIEW_KEY, JSON.stringify({
      scope: state.scope,
      categoryId: state.selectedCategoryId,
      sprintGroupKey: state.activeSprintGroupKey,
    }));
  } catch { /* localStorage 비활성 — 무시 */ }
}
function readLastView() {
  try {
    const raw = localStorage.getItem(LAST_VIEW_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

// scope 전환 함수들이 boot 이후 호출될 때마다 자동 저장.
// selectCategory / selectAllView / selectAllReportsView / selectSprintReviewView
// 안에 saveLastView() 를 호출하지 않고 setInterval-free 방식: state 변화 후
// 다음 microtask 에 1회 저장 (debounce 효과).
let _saveLastViewQueued = false;
function queueSaveLastView() {
  if (_saveLastViewQueued) return;
  _saveLastViewQueued = true;
  queueMicrotask(() => {
    _saveLastViewQueued = false;
    saveLastView();
  });
}
