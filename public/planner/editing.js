// ---------- Cascade / conflict reporting ----------
function describeShift(sh) {
  if (sh.delta_days >= 0) {
    return `↓ 자동 밀기: ${sh.label} → ${sh.new_start} ~ ${sh.new_end} (+${sh.delta_days}일)`;
  }
  return `↑ 자동 당김: ${sh.label} → ${sh.new_start} ~ ${sh.new_end} (${sh.delta_days}일)`;
}
function describeConflict(cf) {
  return `⚠ ${cf.label} 은(는) ${cf.required_min_start} 부터여야 하지만 현재 ${cf.current_start} (선행: ${cf.predecessor_label})`;
}

function reportCascade(cascade) {
  if (!cascade) return;
  const lines = [];
  for (const sh of cascade.shifted) lines.push(describeShift(sh));
  for (const cf of cascade.conflicts) lines.push(describeConflict(cf));
  if (lines.length === 0) return;
  alert(lines.join('\n'));
}

// ---------- Category modal ----------
function openCategoryModal(impact) {
  const category = impact?.category;
  const form = els.categoryForm;
  els.categoryModalTitle.textContent = category ? '카테고리 편집' : '카테고리 추가';
  form.reset();
  form.dataset.editId = category?.id || '';
  form.dataset.token = impact?.token || '';
  form.elements.namedItem('name').value = category?.name || '';
  form.elements.description.value = category?.description || '';
  form.elements.color.value = category?.color || '#4f8cff';
  const project = $('#category-project');
  project.replaceChildren(new Option('프로젝트 미지정', ''));
  if (!impact && !state.projectId) {
    for (const option of $('#home-project').options) {
      if (option.value && !option.dataset.frozen) project.add(new Option(option.text, option.value));
    }
  }
  $('#category-project-field').classList.toggle('hidden', project.options.length < 2);
  $('#category-usage').textContent = impact
    ? (impact.project?.name || '프로젝트 미지정')
    : (state.projectName || '');
  els.categoryModal.classList.remove('hidden');
}
function closeCategoryModal() { els.categoryModal.classList.add('hidden'); }

els.addCategoryBtn.addEventListener('click', () => {
  els.categoryForm.dataset.fromTaskSched = '';
  openCategoryModal(null);
});
async function inspectCategory(button, show) {
  const id = state.selectedCategoryId;
  if (!state.canWrite || state.scope !== 'category' || !id) return;
  button.disabled = true;
  try {
    const impact = await api('GET', '/api/categories/' + id + '/impact');
    if (state.scope === 'category' && state.selectedCategoryId === id) await show(impact);
  } catch (err) {
    showToast(mapServerError(err), 'error');
  } finally {
    button.disabled = false;
  }
}
els.editCategoryBtn.addEventListener('click', () => {
  els.categoryForm.dataset.fromTaskSched = '';
  inspectCategory(els.editCategoryBtn, openCategoryModal);
});

// 「전체 간트/리포트에서 숨기기」 토글 — 현재 선택된 카테고리에 대해 PUT.
if (els.catHideToggle) {
  els.catHideToggle.addEventListener('change', async () => {
    const c = state.categories.find((x) => x.id === state.selectedCategoryId);
    if (!c) return;
    const wanted = els.catHideToggle.checked ? 1 : 0;
    els.catHideToggle.disabled = true;
    try {
      await api('PUT', `/api/categories/${c.id}`, { hide_from_all_gantt: wanted });
      c.hide_from_all_gantt = wanted;
    } catch (err) {
      els.catHideToggle.checked = !els.catHideToggle.checked; // 롤백
      showToast('숨김 설정 실패: ' + (err && err.message), 'error');
    } finally {
      els.catHideToggle.disabled = false;
    }
  });
}
function removalNote({ links, reports }) {
  const effects = [];
  if (links) effects.push('일정 간 연결 ' + links + '건');
  if (reports) effects.push('리포트 ' + reports + '건과의 연결');
  return effects.length ? effects.join(', ') + '이 해제됩니다. ' : '';
}
function confirmCategoryDeletion({ category, project, total, links, reports }) {
  const dialog = $('#category-delete');
  const list = $('#category-delete-list');
  list.replaceChildren();
  const add = (label, count) => {
    const row = document.createElement('li');
    const name = document.createElement('span');
    const number = document.createElement('span');
    name.textContent = label;
    number.textContent = count + '건';
    row.append(name, number);
    list.append(row);
  };
  add(project?.name || '프로젝트 미지정',total);
  $('#category-delete-summary').textContent =
    '「' + category.name + '」 카테고리와 내 일정 총 ' + total + '건을 삭제할까요?';
  $('#category-delete-note').textContent =
    removalNote({ links, reports }) + '프로젝트와 리포트 본문은 유지됩니다.';
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'delete'), { once: true });
  });
}
els.deleteCategoryBtn.addEventListener('click', () => {
  inspectCategory(els.deleteCategoryBtn, async (impact) => {
    if (!(await confirmCategoryDeletion(impact))) return;
    await api('DELETE', '/api/categories/' + impact.category.id, { token: impact.token });
    state.selectedCategoryId = null;
    state.schedules = [];
    state.reports = [];
    await refreshAll();
    queueSaveLastView();
    showToast('카테고리를 삭제했습니다.');
  });
});

els.categoryForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  await withSubmitGuard(els.categoryForm, async () => {
    const fd = new FormData(els.categoryForm);
    const payload = {
      name: fd.get('name'),
      description: fd.get('description') || null,
      color: fd.get('color'),
    };
    const editId = els.categoryForm.dataset.editId;
    // When the modal was opened from the task-detail schedule pane we don't want
    // to navigate away to the new category — just refresh the dropdown there.
    const fromTaskSched = els.categoryForm.dataset.fromTaskSched === '1';
    try {
      let saved;
      if (editId) {
        payload.token = els.categoryForm.dataset.token;
        saved = await api('PUT', `/api/categories/${editId}`, payload);
      } else {
        saved = await api('POST', '/api/categories', payload, state.projectId || $('#category-project').value);
      }
      closeCategoryModal();
      if (fromTaskSched) {
        els.categoryForm.dataset.fromTaskSched = '';
        // Refresh main category list state silently and the schedule-pane select.
        await loadCategories();
        await loadCategoriesIntoSchedSelect();
        if (taskDetailEls.schedCategory && saved && saved.id) {
          taskDetailEls.schedCategory.value = String(saved.id);
        }
        return;
      }
      await refreshAll();
      await selectCategory(saved.id);
    } catch (err) {
      alert(err.message === 'name_exists' ? '이미 사용 중인 카테고리 이름입니다.' : mapServerError(err));
    }
  });
});

// ---------- Schedule modal ----------
function openScheduleModal(schedule, options = {}) {
  const readOnly = !!options.readOnly;
  const ownerLabel = schedule && schedule.owner ? ` | ${schedule.owner}` : '';
  els.scheduleModalTitle.textContent = schedule
    ? (readOnly ? `스케줄 (읽기 전용)${ownerLabel}` : '스케줄 편집')
    : '스케줄 추가';
  els.scheduleForm.reset();
  els.scheduleForm.dataset.originalStart = schedule?.planned_start || '';
  els.scheduleForm.dataset.originalEnd = schedule?.planned_end || '';
  els.scheduleForm.dataset.editId = schedule ? schedule.id : '';
  els.scheduleForm.dataset.readOnly = readOnly ? '1' : '';
  // Preserve the schedule's own category_id during edit (matters in 전체 간트 /
  // 연결 포함 mode where the schedule may belong to a different category than
  // the currently selected one). For new schedules, fall back to the selected
  // category.
  els.scheduleForm.dataset.categoryId = String(
    schedule ? schedule.category_id : state.selectedCategoryId || ''
  );
  if (schedule) {
    els.scheduleForm.title.value = schedule.title;
    els.scheduleForm.description.value = schedule.description || '';
    els.scheduleForm.planned_start.value = schedule.planned_start;
    els.scheduleForm.planned_end.value = schedule.planned_end;
    els.scheduleForm.status.value = schedule.status;
    els.scheduleForm.priority.value = schedule.priority
      ? String(schedule.priority)
      : '';
  } else {
    const today = todayIso();
    els.scheduleForm.planned_start.value = today;
    els.scheduleForm.planned_end.value = today;
  }
  // Always derive 계획일수 from current dates when opening the modal.
  els.scheduleForm.planned_days.value =
    daysBetweenInclusive(
      els.scheduleForm.planned_start.value,
      els.scheduleForm.planned_end.value
    ) || 1;

  // 읽기 전용 모드 — 모든 입력을 비활성, 저장/삭제 버튼 숨김.
  // 본인 스케줄 편집 모드에서만 삭제 버튼 노출 (신규 추가 시 숨김).
  const inputs = els.scheduleForm.querySelectorAll('input, textarea, select');
  inputs.forEach((el) => { el.disabled = readOnly; });
  if (els.scheduleSubmitBtn) {
    els.scheduleSubmitBtn.classList.toggle('hidden', readOnly);
  }
  if (els.scheduleDeleteBtn) {
    const canDelete = !readOnly && !!schedule && !schedule.owner;
    els.scheduleDeleteBtn.classList.toggle('hidden', !canDelete);
    els.scheduleDeleteBtn.dataset.id = canDelete ? String(schedule.id) : '';
    els.scheduleDeleteBtn.dataset.version = canDelete ? schedule.history_version : '';
  }

  scheduleTracking.open(schedule, readOnly);
  els.scheduleModal.querySelector('.modal-card').scrollTop = 0;
  els.scheduleModal.classList.remove('hidden');
}

// Bidirectional sync between 시작일 / 종료일 / 계획일수.
// Rules:
//   - 시작일 변경 → 일수 보존, 종료일 = 시작일 + (일수 - 1)
//   - 종료일 변경 → 시작일 보존, 일수 재계산
//   - 일수 변경    → 시작일 보존, 종료일 = 시작일 + (일수 - 1)
els.scheduleForm.planned_start.addEventListener('change', () => {
  const start = els.scheduleForm.planned_start.value;
  const days = Number(els.scheduleForm.planned_days.value);
  if (start && days > 0) {
    els.scheduleForm.planned_end.value = addDaysIso(start, days - 1);
  }
});
els.scheduleForm.planned_end.addEventListener('change', () => {
  const d = daysBetweenInclusive(
    els.scheduleForm.planned_start.value,
    els.scheduleForm.planned_end.value
  );
  if (d != null) els.scheduleForm.planned_days.value = d;
});
els.scheduleForm.planned_days.addEventListener('input', () => {
  const start = els.scheduleForm.planned_start.value;
  const days = Number(els.scheduleForm.planned_days.value);
  if (start && days > 0) {
    els.scheduleForm.planned_end.value = addDaysIso(start, days - 1);
  }
});
function closeScheduleModal() { els.scheduleModal.classList.add('hidden'); }

async function confirmScheduleDeletion(button, id, historyVersion) {
  if (!id || button.disabled) return;
  button.disabled = true;
  const project = state.projectId;
  const modal = button === els.scheduleDeleteBtn;
  const path = '/api/schedules/' + id;
  try {
    const impact = await api('GET', path + '/impact', undefined, project);
    if (project !== state.projectId || !button.isConnected ||
        (modal && (els.scheduleModal.classList.contains('hidden') || Number(button.dataset.id) !== id))) return;
    if (impact.history_version !== historyVersion) throw new Error('schedule_changed');
    const note = removalNote(impact) + (impact.reports ? '리포트 본문은 유지됩니다.' : '');
    if (!confirm('「' + impact.title + '」 일정을 삭제할까요?' + (note ? '\n' + note.trim() : ''))) return;
    await api('DELETE', path, { token: impact.token }, project);
    if (modal && Number(button.dataset.id) === id) closeScheduleModal();
    await refreshAll();
  } catch (err) {
    alert('삭제 실패: ' + mapServerError(err));
  } finally {
    button.disabled = false;
  }
}

if (els.scheduleDeleteBtn) {
  els.scheduleDeleteBtn.addEventListener('click', () => {
    const button = els.scheduleDeleteBtn;
    return confirmScheduleDeletion(button, Number(button.dataset.id), Number(button.dataset.version));
  });
}

els.addScheduleBtn.addEventListener('click', () => {
  if (!state.selectedCategoryId) return;
  openScheduleModal(null);
});

els.scheduleForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (els.scheduleForm.dataset.readOnly === '1') return; // peer 스케줄: 저장 차단
  await withSubmitGuard(els.scheduleForm, async () => {
    const fd = new FormData(els.scheduleForm);
    const categoryId = Number(els.scheduleForm.dataset.categoryId) || null;
    if (!categoryId) {
      alert('카테고리를 알 수 없습니다. 사이드바에서 카테고리를 선택한 뒤 다시 시도해주세요.');
      return;
    }
    const priority = fd.get('priority') ? Number(fd.get('priority')) : null;
    const payload = {
      category_id: categoryId,
      title: fd.get('title'),
      description: fd.get('description') || null,
      planned_start: fd.get('planned_start'),
      planned_end: fd.get('planned_end'),
      status: fd.get('status') || 'pending',
      priority,
      ...scheduleTracking.values(fd),
    };
    const editId = els.scheduleForm.dataset.editId;
    // 우선순위 1~3 은 스케줄 하나씩만 가질 수 있다. 다른 스케줄이 이미
    // 갖고 있으면 서버가 자동 이전하므로, 옮기기 전에 사용자에게 확인.
    if (priority) {
      const projectOf = (id) => state.categories.find(c=>c.id===Number(id))?.projectId;
      const holder = state.allSchedules.find(
        (s) =>
          s.priority === priority &&
          projectOf(s.category_id) === projectOf(categoryId) &&
          !s.owner &&
          String(s.id) !== String(editId)
      );
      if (
        holder &&
        !confirm(
          `우선순위 ${priority}은(는) 현재 "${holder.title}"에 지정되어 있습니다.\n이 스케줄로 옮길까요?`
        )
      ) {
        return;
      }
    }
    try {
      let res;
      if (editId) {
        const {originalStart, originalEnd} = els.scheduleForm.dataset;
        if (payload.planned_start !== originalStart || payload.planned_end !== originalEnd) {
          const version = await scheduleImpact.preview([{id:Number(editId),
            planned_start: payload.planned_start, planned_end: payload.planned_end,
            history_version: payload.history_version}]);
          if (!version) return;
          payload.preview_version = version;
        }
        res = await api('PUT', `/api/schedules/${editId}`, payload);
      } else {
        res = await api('POST', '/api/schedules', payload);
      }
      closeScheduleModal();
      await refreshAll();
      if (!payload.preview_version && res && res.cascade) reportCascade(res.cascade);
    } catch (err) {
      alert(`저장 실패: ${mapServerError(err)}`);
    }
  });
});

// Schedule edit/delete via row actions + status pill click cycles status.
//
// IMPORTANT: when looking up a schedule by id from a click event, we MUST
// prefer state.allSchedules over state.schedules. state.schedules is the
// per-category cache and may be stale if the user switched into 전체 간트
// view (loadAllSchedules reloads on every PUT, but loadSchedules only fires
// when selectedCategoryId is set). Reading stale status would compute the
// wrong "next" in the cycle and effectively freeze it on one value.
function findScheduleById(id) {
  return (
    state.allSchedules.find((x) => x.id === id) ||
    state.schedules.find((x) => x.id === id) ||
    null
  );
}

// List and report actions share a history record. Completing an item also
// releases its priority, so undo needs to restore both fields together.
async function quickScheduleChange(schedule, changes) {
  const { id, history_version } = schedule;
  const after = { ...changes };
  if (changes.status === 'done') after.priority = null;
  const before = Object.fromEntries(Object.keys(after).map(key => [key, schedule[key]]));
  await api('PUT', `/api/schedules/${id}`, { ...after, history_version, base: before });
  state.undoStack.push({ kind: 'schedule-update', id, before, after });
  state.redoStack = [];
}

els.scheduleRows.addEventListener('click', async (e) => {
  // Status pill click → cycle to next status (no edit modal needed for this).
  const pill = e.target.closest('.status-pill[data-action="cycle-status"]');
  if (pill) {
    const id = Number(pill.dataset.id);
    const sched = findScheduleById(id);
    if (!sched) return;
    try {
      await quickScheduleChange(sched, { status: nextStatusOf(sched.status) });
      await Promise.all([
        loadAllSchedules(),
        state.selectedCategoryId
          ? loadSchedules(state.selectedCategoryId)
          : Promise.resolve(),
      ]);
      renderSchedules();
    } catch (err) {
      alert(`상태 변경 실패: ${mapServerError(err)}`);
    }
    return;
  }

  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const id = Number(btn.dataset.id);
  const sched = findScheduleById(id);
  if (!sched) return;

  if (btn.dataset.action === 'edit-schedule') {
    openScheduleModal(sched);
  } else if (btn.dataset.action === 'delete-schedule') {
    await confirmScheduleDeletion(btn, id, sched.history_version);
  }
});
