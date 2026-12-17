// ---------- Dependency modal ----------
function populateEntitySelect(selectEl, type) {
  selectEl.innerHTML = '';
  const items =
    type === 'category'
      ? state.categories.map((c) => ({ id: c.id, label: categoryLabel(c) }))
      : state.allSchedules.map((s) => {
          const cat = state.categories.find((c) => c.id === s.category_id);
          return {
            id: s.id,
            label: `${cat ? categoryLabel(cat) + ' / ' : ''}${s.title}`,
          };
        });
  for (const it of items) {
    const opt = document.createElement('option');
    opt.value = it.id;
    opt.textContent = it.label;
    selectEl.appendChild(opt);
  }
}

function syncTiming(form) {
  const active = form.link_type.value === 'strong';
  form.querySelector('.dep-timing').style.display = active ? '' : 'none';
  form.lag_days.disabled = form.relation.disabled = !active;
}
for (const form of [els.dependencyForm, els.dependencyCreateForm]) {
  form.link_type.addEventListener('change', () => syncTiming(form));
}
function dependencyValues(dep) {
  const { pred_type, pred_id, succ_type, succ_id, link_type, on_delay, relation, lag_days } = dep;
  return { pred_type, pred_id, succ_type, succ_id, link_type, on_delay, relation, lag_days };
}

async function openDependencyModal(dep = null) {
  // Always refresh entity lists from the server so that just-created
  // categories / schedules show up in the dropdowns (and we don't silently
  // PUT to a dependency that was deleted in the meantime).
  try {
    await Promise.all([loadCategories(), loadAllSchedules(), loadDependencies()]);
  } catch (e) {
    /* non-fatal — fall through with whatever we have */
  }
  if (state.categories.length === 0 || state.allSchedules.length === 0) {
    alert('카테고리와 스케줄을 먼저 만들어주세요.');
    return;
  }
  // If editing, verify the dep still exists after the refresh.
  const editId = dep?.id;
  if (editId) dep = state.dependencies.find(d => d.id === editId);
  if (editId && !dep) {
    alert('편집 중인 의존성이 더 이상 존재하지 않습니다. 새로고침되었습니다.');
    renderDependencies();
    return;
  }

  els.dependencyModalTitle.textContent = dep ? '의존성 편집' : '의존성 추가';
  els.dependencyForm.reset();
  els.dependencyForm.dataset.editId = dep ? String(dep.id) : '';
  els.dependencyForm.dataset.base = dep ? JSON.stringify(dependencyValues(dep)) : '';

  const predType = dep?.pred_type || 'schedule';
  const succType = dep?.succ_type || 'schedule';
  els.dependencyForm.pred_type.value = predType;
  populateEntitySelect(els.dependencyForm.pred_id, predType);
  if (dep) els.dependencyForm.pred_id.value = String(dep.pred_id);

  els.dependencyForm.succ_type.value = succType;
  populateEntitySelect(els.dependencyForm.succ_id, succType);
  if (dep) els.dependencyForm.succ_id.value = String(dep.succ_id);

  els.dependencyForm.link_type.value = dep?.link_type || 'strong';
  els.dependencyForm.on_delay.value = dep?.on_delay || 'auto_shift';
  els.dependencyForm.relation.value = dep?.relation || 'SS';
  els.dependencyForm.lag_days.value = dep?.lag_days || 0;
  syncTiming(els.dependencyForm);
  els.dependencyModal.classList.remove('hidden');
}
function closeDependencyModal() {
  els.dependencyModal.classList.add('hidden');
  // Clear edit-mode marker so the next "+ 의존성 추가" can't accidentally PUT.
  els.dependencyForm.dataset.editId = '';
}

// "+ 의존성 추가" → new 3-slot anchor form. Edit (편집) still uses the
// 2-slot openDependencyModal(dep) for now.
els.addDependencyBtn.addEventListener('click', () => openDependencyCreate());

// =================== Dependency Create (3-slot anchor form) ===================

// Two entities (typeA,idA) and (typeB,idB) are "in relation" if they refer to
// the same thing OR one contains the other (schedule ↔ its category). These
// pairs cannot legitimately be both endpoints of an edge, so the dropdown
// filters them out at input time.
function entitiesInRelation(typeA, idA, typeB, idB) {
  if (!typeA || !typeB || idA == null || idB == null) return false;
  if (typeA === typeB && Number(idA) === Number(idB)) return true;
  if (typeA === 'schedule' && typeB === 'category') {
    const s = state.allSchedules.find((x) => x.id === Number(idA));
    return !!s && s.category_id === Number(idB);
  }
  if (typeA === 'category' && typeB === 'schedule') {
    const s = state.allSchedules.find((x) => x.id === Number(idB));
    return !!s && s.category_id === Number(idA);
  }
  return false;
}

// Build the option list for a "side" (pred or succ) target select, excluding
// any items in relation with the given anchors (current + opposite side).
function entityOptionsExcluding(type, exclusions) {
  const items =
    type === 'category'
      ? state.categories.map((c) => ({ id: c.id, label: categoryLabel(c) }))
      : state.allSchedules.map((s) => {
          const cat = state.categories.find((c) => c.id === s.category_id);
          return {
            id: s.id,
            label: `${cat ? categoryLabel(cat) + ' / ' : ''}${s.title}`,
          };
        });
  return items.filter(
    (it) =>
      !exclusions.some((ex) =>
        entitiesInRelation(type, it.id, ex.type, ex.id)
      )
  );
}

function fillSelect(selectEl, options, placeholder) {
  const prevValue = selectEl.value;
  selectEl.innerHTML = '';
  if (placeholder) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = placeholder;
    selectEl.appendChild(opt);
  }
  for (const it of options) {
    const opt = document.createElement('option');
    opt.value = String(it.id);
    opt.textContent = it.label;
    selectEl.appendChild(opt);
  }
  // Try to preserve previous selection if it still exists.
  if (
    prevValue &&
    Array.from(selectEl.options).some((o) => o.value === prevValue)
  ) {
    selectEl.value = prevValue;
  }
}

function readSide(form, prefix) {
  const type = form[`${prefix}_type`].value || '';
  const idStr = form[`${prefix}_id`].value || '';
  if (!type || !idStr) return null;
  return { type, id: Number(idStr) };
}

function depCreateRefresh() {
  const form = els.dependencyCreateForm;
  const cur = readSide(form, 'current');
  const pred = readSide(form, 'pred');
  const succ = readSide(form, 'succ');

  // Current target options: limited by current_type.
  //   - category: only the currently-viewed category (anchor; user may switch
  //     to schedule mode to drill in).
  //   - schedule: schedules of the currently-viewed category.
  const currentType = form.current_type.value;
  let currentOpts;
  if (currentType === 'category') {
    currentOpts = state.selectedCategoryId
      ? state.categories
          .filter((c) => c.id === state.selectedCategoryId)
          .map((c) => ({ id: c.id, label: categoryLabel(c) }))
      : state.categories.map((c) => ({ id: c.id, label: categoryLabel(c) }));
  } else {
    currentOpts = state.allSchedules
      .filter(
        (s) =>
          !state.selectedCategoryId || s.category_id === state.selectedCategoryId
      )
      .map((s) => {
        const cat = state.categories.find((c) => c.id === s.category_id);
        return {
          id: s.id,
          label: `${cat ? categoryLabel(cat) + ' / ' : ''}${s.title}`,
        };
      });
  }
  fillSelect(form.current_id, currentOpts);

  // re-read current after fill (id may have snapped to first option)
  const curNow = readSide(form, 'current');

  // Pred dropdown: exclude curNow and succ (and anything in container relation).
  const predType = form.pred_type.value;
  if (!predType) {
    fillSelect(form.pred_id, [], '—');
  } else {
    const exclusions = [];
    if (curNow) exclusions.push(curNow);
    if (succ) exclusions.push(succ);
    fillSelect(form.pred_id, entityOptionsExcluding(predType, exclusions), '— 선택 —');
  }

  // Succ dropdown: exclude curNow and pred.
  const succType = form.succ_type.value;
  if (!succType) {
    fillSelect(form.succ_id, [], '—');
  } else {
    const exclusions = [];
    if (curNow) exclusions.push(curNow);
    if (pred) exclusions.push(pred);
    fillSelect(form.succ_id, entityOptionsExcluding(succType, exclusions), '— 선택 —');
  }
}

function openDependencyCreate() {
  // Refresh entity lists so newly-created items show up.
  Promise.all([loadCategories(), loadAllSchedules(), loadDependencies()])
    .then(() => {
      const form = els.dependencyCreateForm;
      form.reset();
      // H-12: 카테고리 의존성 disable. "현재" 는 schedule 만 가능. category
      // 기본값 + selectedCategoryId 프리셋은 비활성화.
      form.current_type.value = 'schedule';
      form.pred_type.value = '';
      form.succ_type.value = '';
      form.link_type.value = 'strong';
      form.on_delay.value = 'auto_shift';
      syncTiming(form);
      depCreateRefresh();
      // (H-12) 이전: 선택된 카테고리를 "현재"로 자동 프리셋 — 이제 schedule 만이라 의미 없음.
      // if (state.selectedCategoryId) {
      //   form.current_id.value = String(state.selectedCategoryId);
      //   depCreateRefresh();
      // }
      els.dependencyCreateModal.classList.remove('hidden');
    })
    .catch(() => {
      els.dependencyCreateModal.classList.remove('hidden');
    });
}

// Wire change events to keep dropdowns consistent.
['current_type', 'current_id', 'pred_type', 'pred_id', 'succ_type', 'succ_id'].forEach(
  (name) => {
    els.dependencyCreateForm[name].addEventListener('change', depCreateRefresh);
  }
);

els.dependencyCreateForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  await withSubmitGuard(els.dependencyCreateForm, async () => {
    const form = els.dependencyCreateForm;
    const cur = readSide(form, 'current');
    const pred = readSide(form, 'pred');
    const succ = readSide(form, 'succ');
    if (!cur) {
      alert('"현재" 를 선택해주세요.');
      return;
    }
    if (!pred && !succ) {
      alert('선행 또는 후행 중 최소 한 쪽은 선택해주세요.');
      return;
    }
    const payload = {
      current: cur,
      pred,
      succ,
      link_type: form.link_type.value,
      on_delay: form.on_delay.value,
      relation: form.relation.value, lag_days: Number(form.lag_days.value),
    };
    try {
      await api('POST', '/api/dependencies/triple', payload);
      els.dependencyCreateModal.classList.add('hidden');
      await refreshAll();
    } catch (err) {
      const sideMsg = err.body && err.body.side ? ` (${err.body.side === 'pred' ? '선행→현재' : '현재→후행'} 엣지)` : '';
      alert(`${mapServerError(err)}${sideMsg}`);
    }
  });
});

els.dependencyForm.pred_type.addEventListener('change', (e) => {
  populateEntitySelect(els.dependencyForm.pred_id, e.target.value);
});
els.dependencyForm.succ_type.addEventListener('change', (e) => {
  populateEntitySelect(els.dependencyForm.succ_id, e.target.value);
});

els.dependencyForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  await withSubmitGuard(els.dependencyForm, async () => {
  const fd = new FormData(els.dependencyForm);
  const payload = {
    pred_type: fd.get('pred_type'),
    pred_id: Number(fd.get('pred_id')),
    succ_type: fd.get('succ_type'),
    succ_id: Number(fd.get('succ_id')),
    link_type: fd.get('link_type'),
    on_delay: fd.get('on_delay'),
    relation: fd.get('relation') ?? undefined,
    lag_days: fd.has('lag_days') ? Number(fd.get('lag_days')) : undefined,
  };
  const editId = els.dependencyForm.dataset.editId;
  try {
    if (editId) {
      payload.base = JSON.parse(els.dependencyForm.dataset.base);
      await api('PUT', `/api/dependencies/${editId}`, payload);
    } else {
      await api('POST', '/api/dependencies', payload);
    }
    closeDependencyModal();
    await refreshAll();
  } catch (err) {
    alert(`저장 실패: ${mapServerError(err)}`);
  }
  });
});

els.dependencyRows.addEventListener('click', async (e) => {
  // Pill clicks: cycle link_type or on_delay in place.
  const linkPill = e.target.closest('.link-pill[data-action="cycle-link"]');
  if (linkPill) {
    const id = Number(linkPill.dataset.id);
    const dep = state.dependencies.find((d) => d.id === id);
    if (!dep) return;
    if (dep.link_type === 'copy') return; // 사본 관계는 토글 대상이 아님
    const next = dep.link_type === 'strong' ? 'weak' : 'strong';
    try {
      await api('PUT', `/api/dependencies/${id}`, { link_type: next, base: dependencyValues(dep) });
      await refreshAfterHistoryAction();
    } catch (err) {
      alert(`유형 변경 실패: ${mapServerError(err)}`);
    }
    return;
  }
  const delayPill = e.target.closest('.delay-pill[data-action="cycle-delay"]');
  if (delayPill) {
    const id = Number(delayPill.dataset.id);
    const dep = state.dependencies.find((d) => d.id === id);
    if (!dep || dep.link_type !== 'strong') return;
    const next = dep.on_delay === 'auto_shift' ? 'warn_only' : 'auto_shift';
    try {
      await api('PUT', `/api/dependencies/${id}`, { on_delay: next, base: dependencyValues(dep) });
      await refreshAfterHistoryAction();
    } catch (err) {
      alert(`충돌 시 동작 변경 실패: ${mapServerError(err)}`);
    }
    return;
  }

  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const id = Number(btn.dataset.id);
  const dep = state.dependencies.find((d) => d.id === id);
  if (!dep) return;

  if (btn.dataset.action === 'edit-dep') {
    openDependencyModal(dep);
  } else if (btn.dataset.action === 'delete-dep') {
    if (!confirm('이 의존성을 삭제하시겠습니까?')) return;
    try {
      await api('DELETE', `/api/dependencies/${id}`, { base: dependencyValues(dep) });
      await refreshAll();
    } catch (err) {
      alert('삭제 실패: ' + mapServerError(err));
    }
  }
});

// Modal close + click-outside
document.querySelectorAll('[data-close]').forEach((btn) => {
  btn.addEventListener('click', () => {
    closeCategoryModal();
    closeScheduleModal();
    closeDependencyModal();
    els.dependencyCreateModal.classList.add('hidden');
    closeReportModal();
  });
});
[
  els.categoryModal,
  els.scheduleModal,
  els.dependencyModal,
  els.dependencyCreateModal,
  els.reportModal,
].forEach((m) => {
  m.addEventListener('click', (e) => {
    if (e.target !== m) return;
    // Use the canonical close path for the report modal so meta box and
    // editing state get cleared properly.
    if (m === els.reportModal) {
      closeReportModal();
    } else {
      m.classList.add('hidden');
    }
  });
});
