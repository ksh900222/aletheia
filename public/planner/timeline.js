function renderGantt() {
  const container = els.scheduleGantt;
  ganttSavedScrollLeft = container.scrollLeft;
  ganttSuppressScrollSave = true;
  container.innerHTML = '';
  container.style.setProperty('--day-w', GANTT_DAY_WIDTH + 'px');

  const result = effectiveSchedules();
  const baseIdSet = result.baseIdSet;
  // 「완료 숨김」 토글이 켜져 있으면 done 상태의 스케줄을 간트에서 제거.
  // 리스트 뷰는 영향 없음 — done 도 기록용으로 계속 표시.
  // 상태별 보기는 그 상태만 모으는 것이라 완료 숨김보다 우선한다.
  const filteredForGantt =
    state.hideDone && !state.statusFilter
      ? result.schedules.filter((s) => s.status !== 'done')
      : result.schedules;
  // Gantt rows are reordered topologically: predecessors above successors,
  // isolated items at the bottom. Table view keeps date-based sort.
  const visible = topoSortForGantt(filteredForGantt);
  if (visible.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'gantt-empty';
    empty.textContent = emptyScheduleMessage();
    container.appendChild(empty);
    ganttSuppressScrollSave = false;
    return;
  }

  // Date range: prefer PLANNED dates so the chart axis stays stable when the
  // engine cascades actual dates around. Actuals are still considered (with a
  // narrow widening) so heavily-shifted bars don't fall off-screen.
  const plannedDates = [];
  for (const s of visible) {
    if (s.planned_start) plannedDates.push(s.planned_start);
    if (s.planned_end) plannedDates.push(s.planned_end);
  }
  plannedDates.push(todayIso());
  let minD = plannedDates.reduce((a, b) => (a < b ? a : b));
  let maxD = plannedDates.reduce((a, b) => (a > b ? a : b));
  for (const s of visible) {
    if (s.actual_start && s.actual_start < minD) minD = s.actual_start;
    if (s.actual_end && s.actual_end > maxD) maxD = s.actual_end;
  }
  const startDate = addDaysIso(minD, -3);
  const endDate = addDaysIso(maxD, 7);
  const dayCount = daysBetweenInclusive(startDate, endDate);
  const totalWidth = dayCount * GANTT_DAY_WIDTH;

  const grid = document.createElement('div');
  grid.className = 'gantt-grid';
  if (state.dateFocus) grid.classList.add('date-focus-active');
  grid.style.width = totalWidth + 'px';
  const todayForRange = todayIso();
  if (todayForRange < startDate) grid.dataset.todaySide = 'before';
  else if (todayForRange > endDate) grid.dataset.todaySide = 'after';
  else grid.dataset.todaySide = 'in';

  // Header row.
  const header = document.createElement('div');
  header.className = 'gantt-header';
  for (let i = 0; i < dayCount; i++) {
    const date = addDaysIso(startDate, i);
    const d = new Date(`${date}T00:00:00Z`);
    const dow = d.getUTCDay();
    const cell = document.createElement('div');
    cell.className = 'gantt-day';
    if(GANTT_DAY_WIDTH<32){
      const monthly=GANTT_DAY_WIDTH===4;
      const span=Math.min(dayCount-i,monthly ?
        new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate()-d.getUTCDate()+1 :
        (8-dow)%7||7);
      cell.classList.add('period');
      cell.style.flexBasis=span*GANTT_DAY_WIDTH+'px';
      cell.textContent=monthly ? date.slice(0,7) : date.slice(5).replace('-','/');
      cell.title=date+' ~ '+addDaysIso(date,span-1);
      cell.onclick=e=>onDateCellClick(addDaysIso(date,Math.min(span-1,Math.max(0,Math.floor((e.clientX-cell.getBoundingClientRect().left)/GANTT_DAY_WIDTH)))));
      header.appendChild(cell);i+=span-1;continue;
    }
    // 토요일 → light blue, 일요일/법정공휴일 → light red.
    if (dow === 6) cell.classList.add('saturday');
    if (dow === 0 || isHoliday(date)) cell.classList.add('holiday');
    if (date === todayIso()) cell.classList.add('today');
    cell.innerHTML = `<span class="month">${d.getUTCMonth() + 1}월</span>${d.getUTCDate()}일`;
    cell.dataset.date = date;
    if (state.dateFocus === date) cell.classList.add('date-selected');
    cell.addEventListener('click', () => onDateCellClick(date));
    header.appendChild(cell);
  }
  grid.appendChild(header);

  // Schedule rows.
  // In 전체 간트, append the user's own name as a "| 이름" suffix on each of
  // their own bars too — peer bars already get this via teamOwnerSuffix, so
  // the suffix becomes a uniform owner label across the whole chart.
  const selfName = (state.team.self && state.team.self.name) || '';
  const showOwnerForOwn = state.scope === 'all' && teamOn() && !!selfName;
  const positions = new Map(); // schedule.id → {left, right, midY}
  // 고아 리포트 (스케줄 바 영역 밖에 작성된 리포트) 를 점으로 표시하기 위한
  // 인덱스. 한 번 계산해서 row 루프에서 lookup.
  const reportsByScheduleIdx = buildReportsByScheduleIndex();
  for (let i = 0; i < visible.length; i++) {
    const s = visible[i];
    const row = document.createElement('div');
    row.className = 'gantt-row';
    const track = document.createElement('div');
    track.className = 'gantt-row-track';
    track.style.width = totalWidth + 'px';

    // Bar position uses PLANNED dates — drag updates planned, so the bar stays
    // exactly where the user dropped it regardless of cascade. If the engine
    // shifted actual_* differently, we mark the bar as "shifted" and add a
    // secondary thin overlay at the actual range below.
    const startIdx = daysBetweenInclusive(startDate, s.planned_start) - 1;
    const endIdx = daysBetweenInclusive(startDate, s.planned_end) - 1;
    const barLeft = startIdx * GANTT_DAY_WIDTH;
    const barWidth = (endIdx - startIdx + 1) * GANTT_DAY_WIDTH;
    const planShifted =
      s.actual_start !== s.planned_start ||
      s.actual_end !== s.planned_end;

    const bar = document.createElement('div');
    bar.className = 'gantt-bar';
    if (planShifted) bar.classList.add('shifted');
    if (!baseIdSet.has(s.id)) bar.classList.add('connected-extra');
    // status-{value} drives the right-edge color (see .gantt-bar .resize-handle
    // rules in CSS) so each bar visibly shows done/in_progress/blocked/etc.
    if (s.status) bar.classList.add('status-' + s.status);
    // priority-{1,2,3} drives the bar outline color (see .gantt-bar.priority-N).
    // 팀원(owner 있음) 스케줄에도 표시 — 우선순위는 사람별로 각자 1~3 을 가짐.
    if (s.priority) bar.classList.add('priority-' + s.priority);
    // Sticky date focus: highlight bars whose planned range covers the date.
    if (
      state.dateFocus &&
      state.dateFocus >= s.planned_start &&
      state.dateFocus <= s.planned_end
    ) {
      bar.classList.add('date-focus-hit');
    }
    if (state.depDraft && state.depDraft.scheduleId === s.id) {
      bar.classList.add('dep-draft-first');
    }
    const cat = findCategoryForSchedule(s);
    if (cat && cat.color) bar.style.setProperty('--cat-color', cat.color);
    bar.style.left = barLeft + 'px';
    bar.style.width = barWidth + 'px';
    bar.dataset.scheduleId = String(s.id);
    if (s.owner) {
      bar.classList.add('team-readonly');
      bar.dataset.owner = s.owner;
      // team items aren't "extras" in the dependency sense — clear that styling
      bar.classList.remove('connected-extra');
    }
    const catLabel = cat ? `[${cat.name}] ` : '';
    const ownerForTitle = s.owner ? ` · 소유자: ${s.owner}` : '';
    bar.title = planShifted
      ? `${catLabel}${s.title}${ownerForTitle}\n계획: ${s.planned_start} ~ ${s.planned_end}\n예상(의존성 반영): ${s.actual_start} ~ ${s.actual_end}`
      : `${catLabel}${s.title}${ownerForTitle}\n${s.planned_start} ~ ${s.planned_end}`;
    if (s.owner && s.description) bar.title += '\n' + s.description;
    if (s.baseline_start) {
      bar.title += '\n' + (s.baseline_source === 'migration' ? '도입 시 계획' : '최초 계획')
        + ' · ' + s.baseline_start + ' ~ ' + s.baseline_end;
    }
    if (s.performed_start) bar.title += '\n실제 수행 · ' + s.performed_start + ' ~ ' + (s.performed_end || '진행 중');
    if (s.priority) bar.title += `\n우선순위 ${s.priority}`;
    const barLabelEl = document.createElement('span');
    barLabelEl.className = 'gantt-bar-label';
    const labelOwner = s.owner || (showOwnerForOwn ? selfName : '');
    if (labelOwner) {
      barLabelEl.innerHTML =
        escapeHtml(catLabel + s.title) + teamOwnerSuffix(labelOwner);
    } else {
      barLabelEl.textContent = catLabel + s.title;
    }
    bar.appendChild(barLabelEl);
    // After the bar is sized, check if the text actually overflows. If it
    // does, push the label outside so the full title stays readable instead
    // of being ellipsized to "[기타]...". `scrollWidth > clientWidth` is the
    // canonical overflow check — works for any bar width / label length, so
    // it replaces the older "barWidth < 36px" empirical threshold which
    // missed cases like a 2-day bar (~64px) holding an 8-character title.
    requestAnimationFrame(() => {
      if (barLabelEl.scrollWidth > barLabelEl.clientWidth) {
        bar.classList.add('bar-label-outside');
      }
    });

    // Optional thin overlay at actual range when shifted, so the user can see
    // where the engine would place this schedule.
    if (planShifted && s.actual_start && s.actual_end) {
      const aStart = daysBetweenInclusive(startDate, s.actual_start) - 1;
      const aEnd = daysBetweenInclusive(startDate, s.actual_end) - 1;
      const aLeft = aStart * GANTT_DAY_WIDTH;
      const aWidth = (aEnd - aStart + 1) * GANTT_DAY_WIDTH;
      const overlay = document.createElement('div');
      overlay.className = 'gantt-actual-overlay';
      overlay.style.left = aLeft + 'px';
      overlay.style.width = aWidth + 'px';
      overlay.title = `의존성 반영 예상: ${s.actual_start} ~ ${s.actual_end}`;
      track.appendChild(overlay);
    }

    const handle = document.createElement('div');
    handle.className = 'resize-handle';
    bar.appendChild(handle);

    track.appendChild(bar);

    // 고아 리포트 점: 이 스케줄에 연결되었지만 report_date 가 스케줄의 새
    // planned 기간 밖인 리포트들 — 작성 시점엔 범위 안이었지만 이후 스케줄
    // 바가 이동해 떨어져 나간 케이스. 사용자가 잃어버리지 않게 작은 점으로
    // 표시하고 클릭하면 해당 리포트 모달이 열림.
    const linkedReports = reportsByScheduleIdx.get(scheduleKey(s)) || [];
    for (const r of linkedReports) {
      const d = r.report_date;
      if (!d) continue;
      // 바 범위 안이면 점 불필요 (바 클릭으로 접근 가능).
      if (d >= s.planned_start && d <= s.planned_end) continue;
      const dIdx = daysBetweenInclusive(startDate, d) - 1;
      if (dIdx < 0 || dIdx >= dayCount) continue; // 간트 가시 범위 밖
      const dot = document.createElement('div');
      dot.className = 'gantt-orphan-report-dot';
      if (r.owner) {
        dot.classList.add('team-readonly');
        dot.dataset.owner = r.owner;
      }
      if (cat && cat.color) dot.style.setProperty('--cat-color', cat.color);
      dot.style.left =
        (dIdx * GANTT_DAY_WIDTH + GANTT_DAY_WIDTH / 2) + 'px';
      dot.dataset.reportId = String(r.id);
      dot.dataset.reportDate = d;
      dot.dataset.scheduleId = String(s.id);
      const titlePreview = (r.body || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      dot.title =
        `${d} 리포트 — 이 스케줄의 현재 기간 (${s.planned_start} ~ ${s.planned_end}) 밖에 있음\n` +
        (titlePreview ? `"${titlePreview}${titlePreview.length === 60 ? '…' : ''}"` : '(빈 본문)');
      dot.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (r.owner) {
          openTeamReportViewer(r);
        } else {
          openReportModal(r);
        }
      });
      track.appendChild(dot);
    }

    row.appendChild(track);
    grid.appendChild(row);

    attachBarDragHandlers(bar, s);
    attachBarResizeHandlers(handle, bar, s);
    attachBarHoverHighlight(bar, s);
  }

  container.appendChild(grid);

  // Render dependency arrows after the grid is in DOM (need header height).
  if (state.showArrows) {
    const headerHeight = header.getBoundingClientRect().height || 24;
    // Bar positions match what we drew above (planned-based).
    for (let i = 0; i < visible.length; i++) {
      const s = visible[i];
      const startIdx = daysBetweenInclusive(startDate, s.planned_start) - 1;
      const endIdx = daysBetweenInclusive(startDate, s.planned_end) - 1;
      const left = startIdx * GANTT_DAY_WIDTH;
      const right = (endIdx + 1) * GANTT_DAY_WIDTH;
      const midY = headerHeight + i * GANTT_ROW_H + GANTT_BAR_TOP + GANTT_BAR_H / 2;
      positions.set(scheduleKey(s), { left, right, midY });
    }
    drawDependencyArrows(grid, positions, totalWidth, headerHeight + visible.length * GANTT_ROW_H);
  }

  // Today vertical line — position after the grid is in the DOM so we can
  // measure header height reliably.
  const today = todayIso();
  const todayIdx1 = daysBetweenInclusive(startDate, today);
  if (todayIdx1 && todayIdx1 >= 1 && todayIdx1 <= dayCount) {
    const line = document.createElement('div');
    line.className = 'gantt-today-line';
    line.style.left =
      ((todayIdx1 - 1) * GANTT_DAY_WIDTH + GANTT_DAY_WIDTH / 2) + 'px';
    const headerHeight = header.getBoundingClientRect().height || 24;
    line.style.top = headerHeight + 'px';
    line.style.height = visible.length * 36 + 'px';
    grid.appendChild(line);
  }

  const ctxKey = ganttContextKey();
  const jumpToToday =
    ganttScrollToTodayPending || ctxKey !== ganttLastContextKey;
  ganttLastContextKey = ctxKey;
  ganttScrollToTodayPending = false;
  applyGanttHorizontalScroll(jumpToToday);
}

// 원본→사본 선 색. 카테고리 색과 섞이지 않도록 고정값을 쓴다 (styles.css 의
// --copy-link 와 같은 값).
const COPY_LINK_COLOR = '#b98cff';

// Get the category color associated with the given (type, id) endpoint —
// used to color arrows so that overlapping lines from different sources
// remain visually distinguishable. Falls back to the primary blue when no
// color is set on the category.
function categoryColorFor(type, id, owner) {
  let cat = null;
  if (type === 'category') {
    if (owner) {
      cat = state.team.merged.categories.find((c) => c.id === id && c.owner === owner);
    } else {
      cat = state.categories.find((c) => c.id === id);
    }
  } else if (type === 'schedule') {
    if (owner) {
      const s = state.team.merged.schedules.find((x) => x.id === id && x.owner === owner);
      if (s) cat = state.team.merged.categories.find(
        (c) => c.id === s.category_id && c.owner === owner
      );
    } else {
      const s = state.allSchedules.find((x) => x.id === id);
      if (s) cat = state.categories.find((c) => c.id === s.category_id);
    }
  }
  return (cat && cat.color) || '#1f5fc9';
}

// Draw dependency arrows on top of the Gantt grid using an SVG overlay.
// Each arrow takes the predecessor's category color so overlapping lines
// from different sources remain distinguishable. Strong = solid + arrowhead,
// Weak = dashed (no head). Markers (arrowheads) are generated per unique
// color and reused.
function drawDependencyArrows(grid, positions, totalWidth, totalHeight) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'gantt-arrows');
  svg.setAttribute('width', String(totalWidth));
  svg.setAttribute('height', String(totalHeight));
  svg.style.position = 'absolute';
  svg.style.top = '0';
  svg.style.left = '0';
  svg.style.pointerEvents = 'none';

  const defs = document.createElementNS(NS, 'defs');
  svg.appendChild(defs);

  const markerByColor = new Map();
  function ensureMarker(color) {
    if (markerByColor.has(color)) return markerByColor.get(color);
    const id = `gantt-arrow-${markerByColor.size}`;
    const m = document.createElementNS(NS, 'marker');
    m.setAttribute('id', id);
    m.setAttribute('markerWidth', '8');
    m.setAttribute('markerHeight', '8');
    m.setAttribute('refX', '7');
    m.setAttribute('refY', '4');
    m.setAttribute('orient', 'auto');
    m.setAttribute('markerUnits', 'userSpaceOnUse');
    const tri = document.createElementNS(NS, 'path');
    tri.setAttribute('d', 'M0,0 L8,4 L0,8 z');
    tri.setAttribute('fill', color);
    m.appendChild(tri);
    defs.appendChild(m);
    markerByColor.set(color, id);
    return id;
  }

  // copy 전용 화살촉: 속이 빈 마름모라 strong 의 채워진 삼각형과 형태로도
  // 구분된다.
  const copyMarkerByColor = new Map();
  function ensureCopyMarker(color) {
    if (copyMarkerByColor.has(color)) return copyMarkerByColor.get(color);
    const id = `gantt-copy-arrow-${copyMarkerByColor.size}`;
    const m = document.createElementNS(NS, 'marker');
    m.setAttribute('id', id);
    m.setAttribute('markerWidth', '10');
    m.setAttribute('markerHeight', '8');
    m.setAttribute('refX', '9');
    m.setAttribute('refY', '4');
    m.setAttribute('orient', 'auto');
    m.setAttribute('markerUnits', 'userSpaceOnUse');
    const diamond = document.createElementNS(NS, 'path');
    diamond.setAttribute('d', 'M1,4 L5,1 L9,4 L5,7 z');
    diamond.setAttribute('fill', 'none');
    diamond.setAttribute('stroke', color);
    diamond.setAttribute('stroke-width', '1.4');
    m.appendChild(diamond);
    defs.appendChild(m);
    copyMarkerByColor.set(color, id);
    return id;
  }

  // Index schedules by composite (owner, category_id) so a dep referencing a
  // category resolves to the right peer's schedules in that category.
  const schedulesByCat = new Map();
  function pushSchedToCat(s) {
    const key = depEndpointKey(s.owner, s.category_id);
    if (!schedulesByCat.has(key)) schedulesByCat.set(key, []);
    schedulesByCat.get(key).push(scheduleKey(s));
  }
  for (const s of state.allSchedules) pushSchedToCat(s);
  if (teamOn()) {
    for (const s of state.team.merged.schedules) pushSchedToCat(s);
  }

  function endpointKey(d, side, boundary) {
    const owner = d.owner || '';
    const key = depEndpointKey(owner, d[side + '_id']);
    if (d[side + '_type'] === 'schedule') return positions.has(key) ? key : null;
    let bestKey = null;
    for (const k of schedulesByCat.get(key) || []) {
      const pos = positions.get(k);
      const best = positions.get(bestKey);
      if (pos && (!best || (boundary === 'left' ? pos.left < best.left : pos.right > best.right))) bestKey = k;
    }
    return bestKey;
  }

  // Two passes so weak (dashed) edges are drawn AFTER strong (solid) ones,
  // and so they don't get hidden by overlapping solid lines. Weak edges also
  // get a small vertical offset so they remain visually distinguishable when
  // they share the same pred/succ pair as a strong edge.
  function drawOne(d, weakYOffset) {
    const relation = d.link_type === 'strong' ? d.relation || 'SS' : 'FS';
    const origin = relation === 'SS' ? 'left' : 'right';
    const destination = relation === 'FF' ? 'right' : 'left';
    const predKey = endpointKey(d, 'pred', origin);
    const succKey = endpointKey(d, 'succ', destination);
    if (!predKey || !succKey) return;
    const p = positions.get(predKey);
    const s = positions.get(succKey);
    if (!p || !s) return;

    const yOff = d.link_type === 'strong' ? 0 : weakYOffset;
    const x1 = p[origin];
    const y1 = p.midY + yOff;
    const x2 = s[destination];
    const y2 = s.midY + yOff;
    const off = 6;
    let path;
    if (origin === destination) {
      const dir = origin === 'left' ? -1 : 1;
      const bend = (dir < 0 ? Math.min(x1,x2) : Math.max(x1,x2)) + dir * 10;
      path = `M ${x1} ${y1} H ${bend} V ${y2} H ${x2 + dir * 2}`;
    } else if (x2 > x1 + 4) {
      path = `M ${x1} ${y1} L ${x1 + off} ${y1} L ${x1 + off} ${y2} L ${x2 - 2} ${y2}`;
    } else {
      const midY = (y1 + y2) / 2;
      path = `M ${x1} ${y1} L ${x1 + off} ${y1} L ${x1 + off} ${midY} L ${x2 - off} ${midY} L ${x2 - off} ${y2} L ${x2 - 2} ${y2}`;
    }

    // copy 엣지는 카테고리 색 대신 고정 보라색을 써서 strong/weak 와 한눈에
    // 구분되게 한다 — 일정 의존이 아니라 "이 막대는 저 막대의 사본" 이라는
    // 출처 표시이기 때문.
    const color =
      d.link_type === 'copy'
        ? COPY_LINK_COLOR
        : categoryColorFor(d.pred_type, d.pred_id, d.owner);
    const el = document.createElementNS(NS, 'path');
    el.setAttribute('d', path);
    el.setAttribute('fill', 'none');
    el.setAttribute('stroke', color);
    el.dataset.depId = String(d.id);
    if (d.owner) el.dataset.owner = d.owner;
    if (d.link_type === 'strong') {
      el.setAttribute('stroke-width', '1.8');
      el.setAttribute('marker-end', `url(#${ensureMarker(color)})`);
      el.classList.add('arrow-strong');
      el.dataset.relation = relation;
    } else if (d.link_type === 'copy') {
      el.setAttribute('stroke-width', '1.6');
      el.setAttribute('stroke-dasharray', '1.5 4');
      el.setAttribute('stroke-linecap', 'round');
      el.setAttribute('marker-end', `url(#${ensureCopyMarker(color)})`);
      el.classList.add('arrow-copy');
    } else {
      el.setAttribute('stroke-width', '1.4');
      el.setAttribute('stroke-dasharray', '5 3');
      el.classList.add('arrow-weak');
    }
    svg.appendChild(el);
  }

  // Combine own + team dependencies. Team deps are tagged with `owner` so
  // the key-based positions lookup resolves to the right peer's bars.
  const allDeps = teamOn()
    ? state.dependencies.concat(state.team.merged.dependencies)
    : state.dependencies;

  // Pass 1: strong edges (no offset).
  for (const d of allDeps) {
    if (d.link_type === 'strong') drawOne(d, 0);
  }
  // Pass 2: weak edges, drawn on top with a +6px vertical offset so an
  // overlapping strong line doesn't obscure them.
  for (const d of allDeps) {
    if (d.link_type === 'weak') drawOne(d, 6);
  }
  // Pass 3: copy edges, offset the other way so 원본→사본 선이 의존성 선과
  // 겹치지 않는다.
  for (const d of allDeps) {
    if (d.link_type === 'copy') drawOne(d, -6);
  }

  grid.appendChild(svg);
}

// Cmd/Ctrl+click → strong dep, Opt/Alt+click → weak dep. First click selects
// a "source" bar; second click on another bar creates the dependency from
// the first to the second. ESC or clicking the same bar twice cancels.
// (Cmd on mac, Ctrl on win/linux — neither triggers contextmenu; macOS's
// Ctrl+click DOES become contextmenu so we never use Ctrl on mac.)
async function handleBarConnectionClick(schedule, linkType) {
  if (!state.depDraft) {
    state.depDraft = { scheduleId: schedule.id, linkType };
    document.body.classList.add('dep-drafting');
    showDepConnBanner(schedule, linkType);
    renderSchedules(); // redraw to highlight the selected bar
    return;
  }
  const firstId = state.depDraft.scheduleId;
  const firstLink = state.depDraft.linkType;
  if (firstId === schedule.id) {
    cancelDepDraft();
    return;
  }
  // 같은 방향 + 같은 연결 유형이 이미 있으면 생성 대신 해제(토글).
  const existing = state.dependencies.find(
    (d) =>
      d.pred_type === 'schedule' &&
      d.pred_id === firstId &&
      d.succ_type === 'schedule' &&
      d.succ_id === schedule.id &&
      d.link_type === firstLink
  );
  if (existing) {
    cancelDepDraft();
    try {
      const payload = dependencyValues(existing);
      await api('DELETE', `/api/dependencies/${existing.id}`, { base: payload });
      state.undoStack.push({ kind: 'dep-delete', id: existing.id, payload });
      state.redoStack = [];
      await refreshAfterHistoryAction();
    } catch (err) {
      alert(`의존성 해제 실패: ${mapServerError(err)}`);
    }
    return;
  }
  const payload = {
    pred_type: 'schedule',
    pred_id: firstId,
    succ_type: 'schedule',
    succ_id: schedule.id,
    link_type: firstLink,
    on_delay: 'auto_shift',
  };
  cancelDepDraft();
  try {
    const created = await api('POST', '/api/dependencies', payload);
    if (created && created.id) {
      state.undoStack.push({ kind: 'dep-create', id: created.id, payload: dependencyValues(created) });
      state.redoStack = [];
    }
    await refreshAfterHistoryAction();
  } catch (err) {
    const map = {
      cycle_detected: '순환 의존이 발생합니다.',
      self_loop: '자기 자신을 가리킬 수 없습니다.',
      container_cycle: '컨테이너 사이클입니다.',
      duplicate: '동일한 의존이 이미 존재합니다.',
      pred_not_found: '선행 항목을 찾을 수 없습니다.',
      succ_not_found: '후행 항목을 찾을 수 없습니다.',
    };
    alert(`의존성 생성 실패: ${mapServerError(err)}`);
  }
}
function cancelDepDraft() {
  state.depDraft = null;
  document.body.classList.remove('dep-drafting');
  hideDepConnBanner();
  renderSchedules();
}
function showDepConnBanner(schedule, linkType) {
  const isMac = navigator.platform.toLowerCase().includes('mac');
  const strongKey = isMac ? 'Cmd' : 'Ctrl';
  const weakKey = isMac ? 'Opt' : 'Alt';
  const linkLabel =
    linkType === 'strong' ? `강한 연결 (${strongKey})` : `약한 연결 (${weakKey})`;
  const cat = state.categories.find((c) => c.id === schedule.category_id);
  const label = cat ? `${cat.name} / ${schedule.title}` : schedule.title;
  els.ganttConnBannerText.textContent =
    `${linkLabel}: "${label}" → ? — 두 번째 바를 클릭하세요.`;
  els.ganttConnBanner.classList.remove('hidden');
}
function hideDepConnBanner() {
  els.ganttConnBanner.classList.add('hidden');
}
els.ganttConnCancel.addEventListener('click', cancelDepDraft);

// Skip our keybindings while user is typing into a form control.
function isTypingTarget(t) {
  if (!t) return false;
  const tag = t.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
}

// Undo / Redo refresh: schedules and dependencies may have changed; pull
// fresh state and rerender everything that depends on them.
async function refreshAfterHistoryAction() {
  // Undo/redo applies its record via the same routes (PUT /api/schedules/:id,
  // POST/DELETE /api/dependencies/:id) that now cascade automatically. The
  // engine's solution-Z reset (strong-component snap before cascade) inside
  // recomputeFromScheduleChange means stale actual_* gets cleared on every
  // mutation — so an extra recomputeAll here is no longer needed.
  await loadAllSchedules();
  await loadDependencies();
  if (state.selectedCategoryId) {
    await loadSchedules(state.selectedCategoryId);
  }
  renderSchedules();
  if (state.scope !== 'all' && state.scope !== 'all-reports') {
    renderDependencies();
  }
}

// A restored edge gets a fresh SQLite ID. Update both sides of history
// before the next undo/redo can refer to the original ID.
async function restoreDependency(record) {
  const created = await api('POST', '/api/dependencies', record.payload);
  const old = record.id;
  for (const entry of [...state.undoStack, ...state.redoStack, record]) {
    if ((entry.kind === 'dep-create' || entry.kind === 'dep-delete') && entry.id === old)
      entry.id = created.id;
  }
}

// Redo creates a new schedule ID. Later actions can refer to it as a
// schedule, the original of a second copy, a moved bar or a link endpoint.
function remapScheduleHistory(record, id) {
  const old = record.id;
  record.id = id;
  for (const entry of [...state.undoStack, ...state.redoStack]) {
    if (entry.kind === 'dep-create' || entry.kind === 'dep-delete') {
      for (const side of ['pred', 'succ']) {
        if (entry.payload[side + '_type'] === 'schedule' && entry.payload[side + '_id'] === old)
          entry.payload[side + '_id'] = id;
      }
    } else if (entry.kind === 'schedule-update-batch') {
      for (const item of entry.items) if (item.id === old) item.id = id;
    } else {
      if (entry.id === old) entry.id = id;
      if (entry.copyOf === old) entry.copyOf = id;
    }
  }
}

async function replayRecord(record, undo) {
  if (record.kind === 'dep-create' || record.kind === 'dep-delete') {
    if ((record.kind === 'dep-create') === undo)
      await api('DELETE', `/api/dependencies/${record.id}`, { base: record.payload });
    else await restoreDependency(record);
  } else if (record.kind === 'schedule-update') {
    const target = undo ? record.before : record.after;
    const base = undo ? record.after : record.before;
    await api('PUT', `/api/schedules/${record.id}`, { ...target, base });
  } else if (record.kind === 'schedule-update-batch') {
    await replayMoves(record.items, undo ? 'before' : 'after');
  } else if (record.kind === 'schedule-create') {
    if (undo) {
      await api('DELETE', `/api/schedules/${record.id}`, {
        undoCopy: record.copyOf, base: record.payload,
      });
      return;
    }
    const created = await api('POST', '/api/schedules', record.payload);
    remapScheduleHistory(record, created.schedule.id);
    if (record.copyOf && findScheduleById(record.copyOf)) {
      try {
        await linkCopyToOriginal(record.copyOf, record.id);
      } catch {
        showToast('사본을 복원했지만 원본과 연결하지 못했습니다.', 'error');
      }
    }
  } else throw new Error('지원하지 않는 작업입니다.');
}

// Serialize rapid keyboard repeats, including the refresh between actions.
let historyQueue = Promise.resolve();
function replayHistory(undo) {
  historyQueue = historyQueue.then(async () => {
    const from = undo ? state.undoStack : state.redoStack;
    const record = from.pop();
    if (!record) return;
    try {
      await replayRecord(record, undo);
      (undo ? state.redoStack : state.undoStack).push(record);
    } catch (err) {
      // An obsolete operation must not block every older action. Temporary
      // failures, on the other hand, should still be retryable.
      const stale = ['schedule_changed', 'dependency_changed', 'priority_taken'].includes(err.message);
      if (!stale) from.push(record);
      const action = undo ? '실행 취소' : '다시 실행';
      showToast(action + ' 실패 · ' + mapServerError(err), 'error');
    }
    await refreshAfterHistoryAction();
  }).catch(err => showToast(mapServerError(err), 'error'));
  return historyQueue;
}
function performUndo() { return replayHistory(true); }
function performRedo() { return replayHistory(false); }

// Ctrl/Cmd+Shift held over the gantt means the next bar drag copies.
function syncGanttCopyCursor(e) {
  const typing = !e || isTypingTarget(e.target);
  const copy =
    !!e &&
    (e.ctrlKey || e.metaKey) &&
    e.shiftKey &&
    !typing;
  // Shift alone (no Ctrl/Cmd/Alt) is group-move. Show it before the click,
  // the same way Ctrl+Shift advertises copy.
  const group =
    !!e &&
    e.shiftKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !typing;
  document.body.classList.toggle('gantt-mod-copy', copy);
  document.body.classList.toggle('gantt-mod-group', group);
}

document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  syncGanttCopyCursor(e);
  // ESC clears any active "modes" (dep-draft and/or sticky date focus) in
  // one keystroke. Both can be live at the same time (e.g. user starts a
  // dep draft, then clicks a date header) and a single ESC should reset
  // the whole UI to neutral. Modals own ESC for their own close behavior,
  // so when a modal is open we don't drop sticky focus from under it.
  if (e.key === 'Escape') {
    const htmlChoice = document.getElementById('html-attachment-choice-modal');
    if (htmlChoice && !htmlChoice.classList.contains('hidden')) {
      closeHtmlAttachmentChoice();
      e.preventDefault();
      return;
    }
    let consumed = false;
    if (state.depDraft) {
      cancelDepDraft();
      consumed = true;
    }
    if (state.dateFocus) {
      const anyModalOpen = document.querySelector('.modal:not(.hidden)');
      if (!anyModalOpen) {
        clearDateFocus();
        consumed = true;
      }
    }
    if (consumed) return;
  }
  if (isTypingTarget(e.target)) return;

  // Gantt horizontal pan: Left/Right when the chart is hovered or focused.
  // Shift+arrow jumps a week. Skip when a modal is open so form-adjacent
  // keys (and ESC-mode UI) stay with the modal.
  if (
    (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
    !e.altKey &&
    !e.metaKey &&
    !e.ctrlKey
  ) {
    if (document.querySelector('.modal:not(.hidden)')) return;
    if (state.scheduleView !== 'gantt') return;
    const gantt = els.scheduleGantt;
    if (!gantt || gantt.classList.contains('hidden')) return;
    const active = document.activeElement;
    const ganttActive =
      ganttHovering || active === gantt || (active && gantt.contains(active));
    if (!ganttActive) return;
    e.preventDefault();
    const days = e.shiftKey ? GANTT_PAN_DAYS_LARGE : GANTT_PAN_DAYS;
    const step = days * GANTT_DAY_WIDTH;
    gantt.scrollLeft += e.key === 'ArrowRight' ? step : -step;
    ganttSavedScrollLeft = gantt.scrollLeft;
    return;
  }

  const cmd = e.metaKey || e.ctrlKey;
  if (!cmd) return;
  // H-16: 모달이 열려 있으면 글로벌 undo/redo 비활성화. 모달 안에서 빈 영역
  // 클릭 후 Cmd+Z 누르면 백그라운드 데이터가 사일런트 변경되는 문제 차단.
  if (document.querySelector('.modal:not(.hidden)')) return;
  const k = e.key.toLowerCase();

  // Redo: Cmd/Ctrl+Shift+Z OR Cmd/Ctrl+Y. Check before bare-Z so Shift doesn't
  // accidentally fall through.
  if ((e.shiftKey && k === 'z') || k === 'y') {
    if (state.redoStack.length === 0) return;
    e.preventDefault();
    performRedo();
    return;
  }
  // Undo: Cmd/Ctrl+Z (no Shift).
  if (!e.shiftKey && k === 'z') {
    if (state.undoStack.length === 0) return;
    e.preventDefault();
    performUndo();
    return;
  }
});
document.addEventListener('keyup', syncGanttCopyCursor);
window.addEventListener('blur', () => {
  document.body.classList.remove('gantt-mod-copy', 'gantt-mod-group');
});

// Ctrl/Cmd+Shift+drag copies the bar onto the dropped dates. The original
// stays put. Links, reports, and priority are not copied — priority is
// unique (1~3), and links are a separate gesture.
function startScheduleCopyDrag(bar, schedule, e) {
  e.preventDefault();
  e.stopPropagation();
  const startX = e.clientX;
  const origLeft = parseFloat(bar.style.left);
  const track = bar.parentElement;
  const ghost = bar.cloneNode(true);
  ghost.classList.add('copy-ghost');
  ghost.classList.remove(
    'dep-draft-first',
    'date-focus-hit',
    'shifted',
    'dragging',
    'group-extra',
    'priority-1',
    'priority-2',
    'priority-3'
  );
  ghost.querySelectorAll('.resize-handle').forEach((h) => h.remove());
  ghost.style.left = origLeft + 'px';
  if (track) track.appendChild(ghost);
  bar.classList.add('copy-source');
  document.body.classList.add('gantt-copy-drag');
  let moved = false;

  function onMove(ev) {
    const dx = ev.clientX - startX;
    if (Math.abs(dx) > 3) moved = true;
    const snapped = Math.round(dx / GANTT_DAY_WIDTH) * GANTT_DAY_WIDTH;
    ghost.style.left = origLeft + snapped + 'px';
  }
  async function onUp() {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    document.removeEventListener('pointercancel', onUp);
    bar.classList.remove('copy-source');
    document.body.classList.remove('gantt-copy-drag');
    const finalLeft = parseFloat(ghost.style.left);
    ghost.remove();
    if (!moved) return;
    const dayDelta = Math.round((finalLeft - origLeft) / GANTT_DAY_WIDTH);
    if (dayDelta === 0) return;
    const newStart = addDaysIso(schedule.planned_start, dayDelta);
    const newEnd = addDaysIso(schedule.planned_end, dayDelta);
    await copyScheduleFromGantt(schedule, newStart, newEnd);
  }
  try { bar.setPointerCapture(e.pointerId); } catch {}
  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp);
  document.addEventListener('pointercancel', onUp);
}

// 원본 → 사본 사이에 걸어주는 'copy' 엣지. 스케줄러가 무시하는 유형이라
// 일정은 밀리지 않고, 간트에서 보라색 점선으로 관계만 보여준다.
async function linkCopyToOriginal(originalId, copyId) {
  return api('POST', '/api/dependencies', {
    pred_type: 'schedule',
    pred_id: originalId,
    succ_type: 'schedule',
    succ_id: copyId,
    link_type: 'copy',
    on_delay: 'warn_only',
  });
}

async function copyScheduleFromGantt(schedule, plannedStart, plannedEnd) {
  const payload = {
    category_id: schedule.category_id,
    title: schedule.title,
    description: schedule.description || null,
    planned_start: plannedStart,
    planned_end: plannedEnd,
    status: schedule.status || 'pending',
  };
  try {
    const res = await api('POST', '/api/schedules', payload);
    const created = res && res.schedule;
    if (created && created.id) {
      // 링크 생성이 실패해도 사본 자체는 남긴다 — 관계 표시가 빠질 뿐이다.
      try {
        await linkCopyToOriginal(schedule.id, created.id);
      } catch (linkErr) {
        console.warn('원본↔사본 연결 생성 실패:', linkErr);
      }
      state.undoStack.push({
        kind: 'schedule-create',
        id: created.id,
        payload,
        copyOf: schedule.id,
      });
      state.redoStack = [];
    }
    await Promise.all([
      loadSchedules(state.selectedCategoryId),
      loadAllSchedules(),
      loadDependencies(),
    ]);
    // 관계선이 보여야 복사의 의미가 드러나므로 화살표가 꺼져 있으면 켠다.
    if (!state.showArrows) {
      state.showArrows = true;
      els.showArrowsBtn.classList.add('active');
      els.showArrowsBtn.textContent = '화살표 ON';
    }
    renderSchedules();
    if (state.scope !== 'all' && state.scope !== 'all-reports') {
      renderDependencies();
    }
    if (res && res.cascade) reportCascade(res.cascade);
  } catch (err) {
    alert(`복사 실패: ${mapServerError(err)}`);
    renderSchedules();
  }
}

// Direct strong-edge schedule neighbors of a given schedule, both directions.
// Used by Shift+drag (group move). Category endpoints have no single bar, so
// only the schedule side of an edge is draggable. One hop only.
function directStrongScheduleGroup(schedule) {
  const out = [];
  const seen = new Set([schedule.id]);
  for (const d of state.dependencies) {
    if (d.link_type !== 'strong') continue;
    const predIsMe =
      (d.pred_type === 'schedule' && d.pred_id === schedule.id) ||
      (d.pred_type === 'category' && d.pred_id === schedule.category_id);
    const succIsMe =
      (d.succ_type === 'schedule' && d.succ_id === schedule.id) ||
      (d.succ_type === 'category' && d.succ_id === schedule.category_id);
    let otherId = null;
    let otherType = null;
    if (succIsMe && d.pred_type === 'schedule' && d.pred_id !== schedule.id) {
      otherId = d.pred_id;
      otherType = 'schedule';
    } else if (predIsMe && d.succ_type === 'schedule' && d.succ_id !== schedule.id) {
      otherId = d.succ_id;
      otherType = 'schedule';
    }
    if (otherType !== 'schedule' || otherId == null || seen.has(otherId)) continue;
    seen.add(otherId);
    const other = state.allSchedules.find((s) => s.id === otherId && !s.owner);
    if (other) out.push(other);
  }
  return out;
}

function findOwnGanttBar(grid, scheduleId) {
  const bars = grid.querySelectorAll(
    `.gantt-bar[data-schedule-id="${scheduleId}"]`
  );
  for (const b of bars) {
    if (!b.dataset.owner) return b;
  }
  return null;
}
