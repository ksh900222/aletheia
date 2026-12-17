function attachBarDragHandlers(bar, schedule) {
  // H-18: pointerdown 사용 (mouseup 이 윈도우 밖에서 안 오는 문제 해결).
  bar.addEventListener('pointerdown', (e) => {
    // 마우스 좌클릭만 처리 (touch / pen 도 button=0 으로 들어옴 — 기본 동작 유지).
    if (e.button !== undefined && e.button !== 0) return;
    // Team-owned schedule: read-only. 드래그/연결/리포트 동작은 모두 차단하되,
    // 「클릭」 (포인터 다운 → 거의 움직이지 않은 채 업) 은 읽기 전용 모달을
    // 열어 내용을 확인할 수 있게 한다. 가로 스크롤 드래그를 모달 오픈으로
    // 오인하지 않도록 이동거리 3px 임계값을 둔다.
    if (schedule.owner) {
      if (e.target.classList.contains('resize-handle')) return;
      if (state.dateFocus) return; // 리포트 모달 흐름과 충돌 방지
      const startX = e.clientX;
      const startY = e.clientY;
      let moved = false;
      const onMove = (ev) => {
        if (Math.abs(ev.clientX - startX) > 3 || Math.abs(ev.clientY - startY) > 3) {
          moved = true;
        }
      };
      const onUp = () => {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onUp);
        if (!moved) openScheduleModal(schedule, { readOnly: true });
      };
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onUp);
      return;
    }
    if (e.target.classList.contains('resize-handle')) return;

    // Sticky date-focus mode: a bar click opens the daily-report modal for
    // this (date, schedule). Disable drag, modifier connection, and resize
    // entirely while focus is active — user is in "report entry" mode.
    if (state.dateFocus) {
      // Only act when the focused date actually falls within this bar.
      // Dimmed (non-hit) bars shouldn't open a report.
      if (
        state.dateFocus < schedule.planned_start ||
        state.dateFocus > schedule.planned_end
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      openReportModalForDateAndSchedule(state.dateFocus, schedule);
      return;
    }

    // Modifier-click → connection draft mode (don't drag).
    //   Cmd (mac) / Ctrl (win)           = strong connection
    //   Opt (mac) / Alt (win)            = weak connection
    //   Shift                            = group drag (below)
    //   Cmd/Ctrl + Shift + drag          = copy this schedule onto the drop date
    // Ctrl/Cmd+Shift is checked first so it doesn't start a strong-link draft.
    const modCmd = e.metaKey || e.ctrlKey;
    if (modCmd && e.shiftKey) {
      startScheduleCopyDrag(bar, schedule, e);
      return;
    }
    const isStrong = modCmd;
    const isWeak = e.altKey;
    if (isStrong || isWeak) {
      e.preventDefault();
      e.stopPropagation();
      handleBarConnectionClick(schedule, isStrong ? 'strong' : 'weak');
      return;
    }

    // Shift held at pointerdown → group drag. Highlight the strong neighbors
    // immediately (Ctrl highlights on click; Shift used to wait for a drag,
    // so a click or a sub-day twitch looked like nothing happened).
    const isGroupDrag = e.shiftKey;

    e.preventDefault();
    const startX = e.clientX;
    const origLeft = parseFloat(bar.style.left);
    bar.classList.add('dragging');
    if (isGroupDrag) bar.classList.add('group-source');
    let moved = false;

    // Dragged bar + direct strong neighbors (pred and succ). Own bars only —
    // team bars share numeric ids, so match the bar that has no owner.
    const grid = bar.closest('.gantt-grid');
    const groupExtras = [];
    if (isGroupDrag && grid) {
      for (const other of directStrongScheduleGroup(schedule)) {
        const otherBar = findOwnGanttBar(grid, other.id);
        if (!otherBar || otherBar === bar) continue;
        groupExtras.push({
          schedule: other,
          bar: otherBar,
          origLeft: parseFloat(otherBar.style.left),
        });
        otherBar.classList.add('dragging', 'group-extra');
      }
      if (groupExtras.length === 0) {
        showToast('함께 옮길 strong 연결이 없습니다.');
      }
    }

    function onMove(ev) {
      const dx = ev.clientX - startX;
      if (Math.abs(dx) > 3) moved = true;
      const snapped = Math.round(dx / GANTT_DAY_WIDTH) * GANTT_DAY_WIDTH;
      bar.style.left = origLeft + snapped + 'px';
      for (const g of groupExtras) {
        g.bar.style.left = g.origLeft + snapped + 'px';
      }
    }
    async function onUp() {
      // H-18: pointer events + setPointerCapture 사용. pointercancel 도 정리 대상.
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      bar.classList.remove('dragging', 'group-source');
      for (const g of groupExtras) {
        g.bar.classList.remove('dragging', 'group-extra');
      }

      // Pure click (no real drag) → open edit modal. Shift+click is the
      // group gesture: don't open the editor, tell the user to drag.
      if (!moved) {
        bar.style.left = origLeft + 'px';
        for (const g of groupExtras) g.bar.style.left = g.origLeft + 'px';
        if (isGroupDrag) {
          if (groupExtras.length > 0) {
            showToast(
              `Shift+드래그하면 연결된 일정 ${groupExtras.length}개가 함께 이동합니다.`
            );
          }
          return;
        }
        openScheduleModal(schedule);
        return;
      }

      const finalLeft = parseFloat(bar.style.left);
      const dayDelta = Math.round((finalLeft - origLeft) / GANTT_DAY_WIDTH);
      if (dayDelta === 0) {
        bar.style.left = origLeft + 'px';
        for (const g of groupExtras) g.bar.style.left = g.origLeft + 'px';
        if (isGroupDrag && groupExtras.length > 0) {
          showToast(
            `Shift+드래그하면 연결된 일정 ${groupExtras.length}개가 함께 이동합니다.`
          );
        }
        return;
      }
      const newStart = addDaysIso(schedule.planned_start, dayDelta);
      const newEnd = addDaysIso(schedule.planned_end, dayDelta);
      if (groupExtras.length === 0) {
        await saveScheduleFromGantt(schedule.id, newStart, newEnd);
      } else {
        // Move dragged bar + each extra by the same delta. Single batch so
        // recompute runs once at the end.
        const moves = [
          { id: schedule.id, planned_start: newStart, planned_end: newEnd },
        ];
        for (const g of groupExtras) {
          moves.push({
            id: g.schedule.id,
            planned_start: addDaysIso(g.schedule.planned_start, dayDelta),
            planned_end: addDaysIso(g.schedule.planned_end, dayDelta),
          });
        }
        await saveScheduleGroupFromGantt(moves);
      }
    }
    // H-18: setPointerCapture 로 윈도우 밖 release 도 보장.
    try { bar.setPointerCapture(e.pointerId); } catch {}
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  });
}

function attachBarResizeHandlers(handle, bar, schedule) {
  // H-18: pointer events.
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    // Team-owned schedule: read-only. Block resize entirely so the bar's
    // length can't be altered via drag handle (CSS also hides the handle).
    if (schedule.owner) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const origWidth = parseFloat(bar.style.width);

    function onMove(ev) {
      const dx = ev.clientX - startX;
      const snapped = Math.round(dx / GANTT_DAY_WIDTH) * GANTT_DAY_WIDTH;
      const newWidth = Math.max(GANTT_DAY_WIDTH, origWidth + snapped);
      bar.style.width = newWidth + 'px';
    }
    async function onUp() {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      const finalWidth = parseFloat(bar.style.width);
      const dayDelta = Math.round((finalWidth - origWidth) / GANTT_DAY_WIDTH);
      if (dayDelta === 0) return;
      const newEnd = addDaysIso(schedule.planned_end, dayDelta);
      await saveScheduleFromGantt(schedule.id, schedule.planned_start, newEnd);
    }
    try { handle.setPointerCapture(e.pointerId); } catch {}
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  });
}

// Hovering a bar dims unrelated arrows and keeps related ones at full opacity,
// so overlapping lines from different sources can be visually traced.
// "Related" = the dep's pred or succ endpoint resolves to this schedule
// (directly via schedule id, or indirectly via the schedule's category).
function isDepRelatedTo(dep, schedule) {
  // Cross-owner deps don't relate — own and team belong to disjoint id spaces.
  if ((dep.owner || '') !== (schedule.owner || '')) return false;
  const matches = (type, id) => {
    if (type === 'schedule') return id === schedule.id;
    if (type === 'category') return id === schedule.category_id;
    return false;
  };
  return matches(dep.pred_type, dep.pred_id) || matches(dep.succ_type, dep.succ_id);
}

// Resolve a dep endpoint (schedule|category) to the set of composite schedule
// keys (owner+id) that it stands for. Used during bar hover to mark every bar
// that participates in a dep with the hovered schedule.
function resolveEndpointScheduleKeys(type, id, owner) {
  const o = owner || '';
  if (type === 'schedule') return [depEndpointKey(o, id)];
  if (type === 'category') {
    if (o) {
      return state.team.merged.schedules
        .filter((s) => s.category_id === id && s.owner === o)
        .map(scheduleKey);
    }
    return state.allSchedules
      .filter((s) => s.category_id === id)
      .map(scheduleKey);
  }
  return [];
}

function attachBarHoverHighlight(bar, schedule) {
  bar.addEventListener('mouseenter', () => {
    // Sticky date-focus mode owns the highlight; skip hover entirely so the
    // user's click-selected date isn't visually overridden by mouse motion.
    if (state.dateFocus) return;
    const grid = bar.closest('.gantt-grid');
    const svg = grid && grid.querySelector('.gantt-arrows');

    // Combined dep pool — own deps + team-merged deps (each tagged with owner).
    const allDeps = teamOn()
      ? state.dependencies.concat(state.team.merged.dependencies)
      : state.dependencies;

    // Bars: dim all bars in the grid except hovered + those tied by a dep.
    if (grid) {
      grid.classList.add('hover-active');
      const focusKeys = new Set([scheduleKey(schedule)]);
      for (const dep of allDeps) {
        if (!isDepRelatedTo(dep, schedule)) continue;
        const o = dep.owner || '';
        for (const k of resolveEndpointScheduleKeys(dep.pred_type, dep.pred_id, o)) {
          focusKeys.add(k);
        }
        for (const k of resolveEndpointScheduleKeys(dep.succ_type, dep.succ_id, o)) {
          focusKeys.add(k);
        }
      }
      grid.querySelectorAll('.gantt-bar[data-schedule-id]').forEach((b) => {
        const key = `${b.dataset.owner || ''}:${b.dataset.scheduleId}`;
        if (focusKeys.has(key)) {
          b.classList.add('bar-focus');
        }
      });
    }

    // Arrows: same focus rule, looked up by composite (owner, dep id) key.
    if (svg) {
      svg.classList.add('hover-active');
      const depByKey = new Map(
        allDeps.map((d) => [`${d.owner || ''}:${d.id}`, d])
      );
      svg.querySelectorAll('path[data-dep-id]').forEach((p) => {
        const arrowKey = `${p.dataset.owner || ''}:${Number(p.dataset.depId)}`;
        const dep = depByKey.get(arrowKey);
        if (dep && isDepRelatedTo(dep, schedule)) {
          p.classList.add('arrow-focus');
        }
      });
    }
  });
  bar.addEventListener('mouseleave', () => {
    const grid = bar.closest('.gantt-grid');
    if (grid) {
      grid.classList.remove('hover-active');
      grid.querySelectorAll('.gantt-bar.bar-focus').forEach((b) => {
        b.classList.remove('bar-focus');
      });
    }
    const svg = grid && grid.querySelector('.gantt-arrows');
    if (svg) {
      svg.classList.remove('hover-active');
      svg.querySelectorAll('path.arrow-focus').forEach((p) => {
        p.classList.remove('arrow-focus');
      });
    }
  });
}

async function saveScheduleFromGantt(id, planned_start, planned_end) {
  return saveScheduleGroupFromGantt([{id,planned_start,planned_end}]);
}

async function replayMoves(items, direction) {
  const start = direction === 'before' ? 'after' : 'before';
  const moves = items.map(it => ({id:it.id, ...it[direction], base:it[start]}));
  const {version} = await api('POST','/api/schedules/preview',{moves});
  await api('POST','/api/schedules/apply',{moves,version});
}

async function saveScheduleGroupFromGantt(moves) {
  const items = [];
  for (const m of moves) {
    const old = findScheduleById(m.id);
    if (!old) { renderSchedules(); return; }
    m.history_version = old.history_version;
    items.push({ id:m.id,
      before:{planned_start:old.planned_start, planned_end:old.planned_end},
      after:{planned_start:m.planned_start, planned_end:m.planned_end} });
  }
  try {
    const version = await scheduleImpact.preview(moves);
    if (!version) { renderSchedules(); return; }
    await api('POST','/api/schedules/apply',{moves,version});
    state.undoStack.push({kind:'schedule-update-batch',items});
    state.redoStack = [];
    await refreshAfterHistoryAction();
  } catch (err) {
    alert(`이동 실패: ${mapServerError(err)}`);
    await refreshAfterHistoryAction();
  }
}

function isDependencyRelatedToCurrent(dep) {
  if (!state.selectedCategoryId) return false;
  const cid = state.selectedCategoryId;
  const involves = (type, id) => {
    if (type === 'category') return id === cid;
    if (type === 'schedule') {
      const s = state.allSchedules.find((x) => x.id === id);
      return !!s && s.category_id === cid;
    }
    return false;
  };
  return involves(dep.pred_type, dep.pred_id) || involves(dep.succ_type, dep.succ_id);
}

// Returns true when the given (type, id) is part of the currently-selected
// category — either the category itself or a schedule that lives in it.
function entityIsInCurrentCategory(type, id) {
  if (!state.selectedCategoryId) return false;
  const cid = state.selectedCategoryId;
  if (type === 'category') return id === cid;
  if (type === 'schedule') {
    const s = state.allSchedules.find((x) => x.id === id);
    return !!s && s.category_id === cid;
  }
  return false;
}

// Render a label with category context for clarity (e.g., "카메라 / Lot #001_Camera").
function entityFriendlyLabel(type, id) {
  if (type === 'category') {
    const c = state.categories.find((x) => x.id === id);
    return c ? `📁 ${c.name}` : `[C#${id}]`;
  }
  if (type === 'schedule') {
    const s = state.allSchedules.find((x) => x.id === id);
    if (!s) return `[S#${id}]`;
    const c = state.categories.find((x) => x.id === s.category_id);
    return c ? `${c.name} / ${s.title}` : s.title;
  }
  return '';
}

function renderDependencies() {
  els.dependencyRows.innerHTML = '';
  const related = state.dependencies.filter(isDependencyRelatedToCurrent);
  if (related.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 8;
    td.className = 'muted';
    td.style.textAlign = 'center';
    td.style.padding = '16px';
    td.textContent = '이 카테고리에 연결된 의존성이 없습니다.';
    tr.appendChild(td);
    els.dependencyRows.appendChild(tr);
    return;
  }
  for (const d of related) {
    const predLabel = entityFriendlyLabel(d.pred_type, d.pred_id);
    const succLabel = entityFriendlyLabel(d.succ_type, d.succ_id);
    const predIn = entityIsInCurrentCategory(d.pred_type, d.pred_id);
    const succIn = entityIsInCurrentCategory(d.succ_type, d.succ_id);

    // Decide which cell holds 현재. Edge always involves at least one side in
    // current category (the panel's filter ensures that). Interpretation:
    //   - succ in current   → 선행=pred (외부) | 현재=succ | 후행=—
    //   - pred in current   → 선행=— | 현재=pred | 후행=succ (외부)
    //   - both in current   → 선행=— | 현재=pred | 후행=succ  (둘 다 안에 있음)
    let prevCell = '<span class="muted">—</span>';
    let curCell = '';
    let nextCell = '<span class="muted">—</span>';
    if (succIn && !predIn) {
      prevCell = escapeHtml(predLabel);
      curCell = escapeHtml(succLabel);
    } else if (predIn && !succIn) {
      curCell = escapeHtml(predLabel);
      nextCell = escapeHtml(succLabel);
    } else {
      // both in current — still belongs to this panel; treat pred as 현재.
      curCell = escapeHtml(predLabel);
      nextCell = escapeHtml(succLabel);
    }

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${prevCell}</td>
      <td class="muted">${prevCell.includes('—') ? '' : '→'}</td>
      <td><b>${curCell}</b></td>
      <td class="muted">${nextCell.includes('—') ? '' : '→'}</td>
      <td>${nextCell}${d.link_type === 'strong' ?
        '<small class="performed-range">' + escapeHtml(d.relation || 'SS') +
        (d.lag_days ? ' · +' + Number(d.lag_days) + '일' : '') + '</small>' : ''}</td>
      <td>${d.link_type === 'copy'
        ? '<span class="link-pill copy" title="Ctrl+Shift 드래그로 만든 사본 — 일정 계산에는 영향 없음">copy</span>'
        : `<span class="link-pill ${d.link_type}" data-action="cycle-link" data-id="${d.id}" role="button" title="클릭하여 strong/weak 전환">${d.link_type}</span>`}</td>
      <td>${d.link_type === 'strong'
        ? `<span class="delay-pill ${d.on_delay}" data-action="cycle-delay" data-id="${d.id}" role="button" title="클릭하여 auto_shift/warn_only 전환">${d.on_delay}</span>`
        : '<span class="muted">—</span>'}</td>
      <td class="actions">
        <button class="btn" data-action="edit-dep" data-id="${d.id}">편집</button>
        <button class="btn btn-danger" data-action="delete-dep" data-id="${d.id}">삭제</button>
      </td>
    `;
    els.dependencyRows.appendChild(tr);
  }
}
