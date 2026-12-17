// ---------- Schedule view toggle + search ----------
els.viewBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const next = btn.dataset.view;
    if (next === 'gantt' && state.scheduleView !== 'gantt') {
      ganttScrollToTodayPending = true;
    }
    state.scheduleView = next;
    els.viewBtns.forEach((b) => b.classList.toggle('active', b === btn));
    renderSchedules();
  });
});

if (els.ganttTodayBtn) {
  els.ganttTodayBtn.addEventListener('click', () => {
    if (state.scheduleView !== 'gantt') {
      ganttScrollToTodayPending = true;
      state.scheduleView = 'gantt';
      els.viewBtns.forEach((b) => {
        b.classList.toggle('active', b.dataset.view === 'gantt');
      });
      renderSchedules();
      els.scheduleGantt.focus({ preventScroll: true });
      return;
    }
    scrollGanttToToday();
    els.scheduleGantt.focus({ preventScroll: true });
  });
}

if (els.scheduleGantt) {
  els.scheduleGantt.addEventListener('scroll', () => {
    if (ganttSuppressScrollSave) return;
    ganttSavedScrollLeft = els.scheduleGantt.scrollLeft;
  });
  els.scheduleGantt.addEventListener('mouseenter', () => {
    ganttHovering = true;
  });
  els.scheduleGantt.addEventListener('mouseleave', () => {
    ganttHovering = false;
  });
}

let searchFrame;
els.scheduleSearch.addEventListener('input', (e) => {
  state.scheduleQuery = e.target.value || '';
  cancelAnimationFrame(searchFrame);
  searchFrame=requestAnimationFrame(renderSchedules);
});

// ---------- All view + expand-connected toggle ----------
els.allViewBtn.addEventListener('click', () => {
  selectAllView();
});

els.expandConnectedBtn.addEventListener('click', () => {
  state.expandConnected = !state.expandConnected;
  els.expandConnectedBtn.classList.toggle('active', state.expandConnected);
  els.expandConnectedBtn.textContent = state.expandConnected
    ? '연결 포함 ON'
    : '연결 포함 OFF';
  renderSchedules();
});

els.showArrowsBtn.addEventListener('click', () => {
  state.showArrows = !state.showArrows;
  els.showArrowsBtn.classList.toggle('active', state.showArrows);
  els.showArrowsBtn.textContent = state.showArrows ? '화살표 ON' : '화살표 OFF';
  renderSchedules();
});

// Chain-sort toggle: keep schedules tied by strong edges as a single chain
// (predecessor immediately above its direct successor) rather than a flat
// minStart-first topological order. Persisted to localStorage so the user's
// preference survives reloads.
state.chainSort = localStorage.getItem('chainSort') === '1';
els.chainSortBtn.classList.toggle('active', state.chainSort);
els.chainSortBtn.textContent = state.chainSort ? '체인정렬 ON' : '체인정렬 OFF';
els.chainSortBtn.addEventListener('click', () => {
  state.chainSort = !state.chainSort;
  localStorage.setItem('chainSort', state.chainSort ? '1' : '0');
  els.chainSortBtn.classList.toggle('active', state.chainSort);
  els.chainSortBtn.textContent = state.chainSort ? '체인정렬 ON' : '체인정렬 OFF';
  renderSchedules();
});

// 상태별 보기. 값이 있으면 그 상태만 리스트·간트에 모은다.
state.statusFilter = localStorage.getItem('statusFilter') || '';
if (els.statusFilter) {
  const known = new Set(
    [...els.statusFilter.options].map((o) => o.value)
  );
  if (!known.has(state.statusFilter)) state.statusFilter = '';
  els.statusFilter.value = state.statusFilter;
  els.statusFilter.addEventListener('change', () => {
    state.statusFilter = els.statusFilter.value || '';
    localStorage.setItem('statusFilter', state.statusFilter);
    renderSchedules();
  });
}

// 「완료 숨김」 — 간트에서 done 항목 가림. localStorage 영구화.
state.hideDone = localStorage.getItem('hideDone') === '1';
if (els.hideDoneToggle) {
  els.hideDoneToggle.checked = state.hideDone;
  els.hideDoneToggle.addEventListener('change', () => {
    state.hideDone = els.hideDoneToggle.checked;
    localStorage.setItem('hideDone', state.hideDone ? '1' : '0');
    renderSchedules();
  });
}

els.reportSearch.addEventListener('input', (e) => {
  state.reportQuery = e.target.value || '';
  renderReports();
});

// ---------- All-reports view ----------
function reportMatchesQuery(r, q) {
  if (!q) return true;
  if (r.mixedProjects && (q === '#' + r.id || q === '연결 확인')) return true;
  if (r.owner?.toLowerCase().includes(q)) return true;
  if ((r.body || '').toLowerCase().includes(q)) return true;
  if ((r.report_date || '').includes(q)) return true;
  if ((r.categories || []).some((c) => (c.name || '').toLowerCase().includes(q))) return true;
  if ((r.schedules || []).some((s) => (s.title || '').toLowerCase().includes(q))) return true;
  // 첨부파일 이름 (display_name) 도 검색 대상. upload·local_path 모두 포함.
  if ((r.attachments || []).some((a) => (a.display_name || '').toLowerCase().includes(q))) return true;
  return false;
}

// Inclusive date-range filter. Empty bound = unbounded on that side.
// `report_date` is stored as YYYY-MM-DD so lexicographic comparison with the
// date input value (also YYYY-MM-DD) is correct without parsing.
function reportInDateRange(r, from, to) {
  const d = r.report_date || '';
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

function renderAllReportsView() {
  const root = els.allReportsContent;
  root.innerHTML = '';

  // Sync the 담당자 dropdown — visible only when team mode is ON.
  syncAllReportsOwnerOptions();
  syncSprintReviewToolbar();
  renderSprintReviewGroupChips();

  const isSprintReviewScope = state.scope === 'sprint-review';
  // 활성 그룹의 멤버 집합을 미리 구해 두면 필터링이 O(1).
  let activeGroupMembers = null;
  let activeGroupSnapshotMap = null; // "owner:id" → {date,body} fallback when live data missing
  if (isSprintReviewScope && state.activeSprintGroupKey) {
    const grp = state.sprintGroups.find(
      (g) => `${g.creator}:${g.id}` === state.activeSprintGroupKey
    );
    if (grp) {
      activeGroupMembers = new Set();
      activeGroupSnapshotMap = new Map();
      for (const m of grp.members || []) {
        const key = `${m.report_owner || ''}:${m.report_id}`;
        activeGroupMembers.add(key);
        activeGroupSnapshotMap.set(key, {
          report_date: m.snapshot_date,
          body: m.snapshot_body,
        });
      }
    }
  }
  const matchesActiveGroup = (r) => {
    if (!isSprintReviewScope) return true;
    if (!activeGroupMembers) return false;
    return activeGroupMembers.has(`${r.owner || ''}:${r.id}`);
  };

  const q = state.allReportsQuery.trim().toLowerCase();
  const from = state.allReportsDateFrom;
  const to = state.allReportsDateTo;
  const ownerSel = state.allReportsOwner;
  // 「전체 간트/리포트에서 숨기기」: 검색·담당자 필터가 둘 다 비어 있고 스프린트
  // 리뷰 스코프가 아니며 팀 모드가 켜져 있을 때만, 태깅된 모든 카테고리가
  // hide_from_all_gantt = 1 인 리포트를 가린다. 하나라도 공개 카테고리가
  // 붙어 있으면 노출 (rule B). 카테고리 미태깅 리포트는 숨기지 않음.
  // 단독 사용 시엔 숨김 자체가 의미 없어 필터 미적용.
  const applyHide = !q && !ownerSel && !isSprintReviewScope && teamOn();
  const hidePass = (r) => !applyHide || !reportFullyHidden(r);
  const ownReports = (ownerSel && ownerSel !== '__self' && ownerSel !== '')
    ? []
    : state.allReports.filter(
        (r) => reportMatchesQuery(r, q) && reportInDateRange(r, from, to) &&
               matchesActiveGroup(r) && hidePass(r)
      );
  const teamReports = teamOn()
    ? state.team.merged.reports.filter(
        (r) => reportMatchesQuery(r, q) && reportInDateRange(r, from, to) &&
               (!ownerSel || ownerSel === r.owner) &&
               matchesActiveGroup(r) && hidePass(r)
      )
    : [];
  // 활성 그룹의 멤버 중 live 로 fetch 되지 않는 항목(작성자 오프라인 등)은
  // snapshot fallback 으로 합성해서 보여준다.
  let synthesized = [];
  if (isSprintReviewScope && activeGroupMembers) {
    const seenKeys = new Set();
    for (const r of ownReports) seenKeys.add(`${r.owner || ''}:${r.id}`);
    for (const r of teamReports) seenKeys.add(`${r.owner || ''}:${r.id}`);
    for (const key of activeGroupMembers) {
      if (seenKeys.has(key)) continue;
      const snap = activeGroupSnapshotMap.get(key);
      if (!snap) continue;
      // 검색·날짜 필터 적용
      const idx = key.indexOf(':');
      const owner = key.slice(0, idx);
      const id = Number(key.slice(idx + 1));
      const synth = {
        id, owner, snapshot_only: true,
        report_date: snap.report_date,
        body: snap.body,
        categories: [], schedules: [], attachments: [], comments: [],
      };
      if (!reportMatchesQuery(synth, q)) continue;
      if (!reportInDateRange(synth, from, to)) continue;
      if (ownerSel && ownerSel !== '' && ownerSel !== '__self' && ownerSel !== owner) continue;
      if (ownerSel === '__self' && owner) continue;
      synthesized.push(synth);
    }
  }
  const filtered = ownReports.concat(teamReports).concat(synthesized);

  const total = state.allReports.length + (teamOn() ? state.team.merged.reports.length : 0);
  const filterActive = Boolean(q || from || to || ownerSel || isSprintReviewScope);
  els.allReportsSummary.textContent = filterActive
    ? `검색 결과 ${filtered.length}건 / 전체 ${total}건${
        from || to ? ` · 기간: ${from || '처음'} ~ ${to || '끝'}` : ''
      }`
    : `전체 ${total}건`;
  els.allReportsSearch.value = state.allReportsQuery;
  els.allReportsDateFrom.value = state.allReportsDateFrom;
  els.allReportsDateTo.value = state.allReportsDateTo;

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty muted';
    empty.textContent = total === 0
      ? '아직 작성된 리포트가 없습니다.'
      : '검색 결과가 없습니다.';
    root.appendChild(empty);
    return;
  }

  // Group reports by category. A report with multiple tags appears under each.
  const byCat = new Map(); // categoryId → { cat, reports[] }
  const noCat = [];
  for (const r of filtered) {
    if (!r.categories || r.categories.length === 0) {
      noCat.push(r);
      continue;
    }
    for (const cat of r.categories) {
      // (owner, id) composite key so own and team categories with the same
      // numeric id don't collide into the same section.
      const key = `${cat.owner || ''}:${cat.id}`;
      if (!byCat.has(key)) byCat.set(key, { cat, reports: [] });
      byCat.get(key).reports.push(r);
    }
  }

  // Render sections: own categories first (sorted by id), then team categories
  // grouped by owner (alphabetical), each group sorted by id.
  const sections = [...byCat.values()].sort((a, b) => {
    const ao = a.cat.owner ? 1 : 0;
    const bo = b.cat.owner ? 1 : 0;
    if (ao !== bo) return ao - bo;
    if (ao && a.cat.owner !== b.cat.owner) {
      return a.cat.owner < b.cat.owner ? -1 : 1;
    }
    return a.cat.id - b.cat.id;
  });
  if (noCat.length > 0) {
    sections.push({ cat: { id: -1, name: '태그 없음', color: '#9aa1ad' }, reports: noCat });
  }

  // Build one <li> for a report inside the current category section.
  // sectionCatId lets us hide that category from "other tags" so the user
  // doesn't see the section's own pill repeated.
  // hidePillForScheduleId optionally hides one schedule pill (used in
  // schedule-group mode where the group header already names that schedule).
  function buildReportLi(r, sectionCatId, hidePillForScheduleId) {
    const li = document.createElement('li');
    li.dataset.reportId = String(r.id);
    if (r.owner) {
      li.classList.add('team-readonly');
      li.dataset.owner = r.owner;
    }

    const preview = (r.body || '').replace(/[ \t]+/g, ' ').trim();
    const previewHtml = preview
      ? linkifyHtml(preview)
      : '<span class="muted">(빈 본문)</span>';

    const attChips = (r.attachments || []).map((a) => {
      if (a.kind === 'upload') {
        // Team-owned uploads must point at the peer's server, not ours.
        const base = (a.peerHost && a.peerPort)
          ? `http://${encodeURIComponent(a.peerHost)}:${Number(a.peerPort)}`
          : '';
        return uploadAttachmentLinkHtml(a, { base, className: 'att-chip', prefix: '📎 ' });
      }
      // local_path: only reachable when it's our own. Team peer's local
      // filesystem isn't accessible from here — render as non-clickable hint.
      if (a.owner) {
        return `<span class="att-chip" style="cursor:default;opacity:0.6;" title="원격 사용자 로컬 경로 — 접근 불가: ${escapeHtml(a.path)}">📁 ${escapeHtml(a.display_name)} (원격 로컬)</span>`;
      }
      const href = toFileHref(a.path);
      return `<a class="att-chip" href="${escapeHtml(href)}" target="_blank" rel="noopener" title="${escapeHtml(a.path)}">📁 ${escapeHtml(a.display_name)}</a>`;
    }).join('');

    const otherTags = (r.categories || [])
      .filter((c) => c.id !== sectionCatId)
      .map((c) => {
        const bg = c.color || '#9aa1ad';
        return `<span class="cat-tag mini" style="background:${escapeHtml(bg)}; color:${inkOn(bg)};">${escapeHtml(c.name)}</span>`;
      })
      .join('');

    const schedPills = (r.schedules || [])
      .filter((s) => s.id !== hidePillForScheduleId)
      .map((s) => {
        const sCat = findCategoryForSchedule(s);
        const bg = (sCat && sCat.color) || '#1f5fc9';
        const statusAttr = s.status ? ` data-status="${escapeHtml(s.status)}"` : '';
        return `<span class="schedule-pill"${statusAttr} style="background:${escapeHtml(bg)};color:${inkOn(bg)};">${escapeHtml(s.title)}</span>`;
      }).join('');

    // OFF mode (default — date 그룹) — append indicators next to the
    // schedule pills on this specific report:
    //   "내 코멘트 N"          : 내가 남긴 코멘트 수 (팀 리포트인 경우)
    //   "받은 코멘트 N / 확인 n": 받은 코멘트 누적·확인 수 (본인 리포트)
    // ON mode 에서는 같은 정보가 날짜 헤더에 이미 있으므로 여기선 숨김.
    const offModeMyCount = state.allReportsBySchedule ? 0 : countMyComments(r);
    const offModeRecv = state.allReportsBySchedule
      ? { total: 0, acked: 0 }
      : countReceivedComments(r);
    const offModeMyBadge = myCommentBadgeHtml(offModeMyCount);
    const offModeRecvBadge = receivedCommentBadgeHtml(offModeRecv.total, offModeRecv.acked);
    const offModeBadges = offModeMyBadge + offModeRecvBadge;
    const schedulesHtml = (schedPills || offModeBadges)
      ? `<div class="report-item-schedules">${schedPills}${offModeBadges}</div>`
      : '';

    // Sprint-review 선택 모드 — 행 좌측에 체크박스. 전체 리포트 와
    // 스프린트 리뷰 양쪽에서 동작 (체크 의미는 scope 별로 다름).
    const sprintMode = state.sprintReview.mode &&
      (state.scope === 'all-reports' || state.scope === 'sprint-review');
    const reportKey = `${r.owner || ''}:${r.id}`;
    const checkboxHtml = sprintMode && !r.sourceId
      ? `<input type="checkbox" class="sprint-review-check" data-report-key="${escapeHtml(reportKey)}"${state.sprintReview.selected.has(reportKey) ? ' checked' : ''} />`
      : '';
    // 스냅샷 전용(원본 작성자 오프라인) 표시
    const snapshotBadge = r.snapshot_only
      ? `<span class="muted" title="원본 작성자가 오프라인 — 스프린트 리뷰 시점의 사본을 보여줍니다">· 스냅샷</span>`
      : '';

    const innerHtml = `
      ${schedulesHtml}
      <div class="report-item-body">${previewHtml}</div>
      <div class="report-item-meta">
        ${attChips || '<span class="muted">첨부 없음</span>'}
        ${otherTags ? `<span class="other-tags">${otherTags}</span>` : ''}
        ${teamOwnerSuffix(r.owner)}
        ${r.mixedProjects ? '<span class="cat-tag">연결 확인 #' + r.id + '</span>' : ''}
        ${snapshotBadge}
      </div>
    `;
    if (sprintMode) {
      // flex row: 체크박스 ↔ 본문이 좌우 분리. .sprint-row 가 li 에 붙으면 CSS 에서 grid 처리.
      li.classList.add('sprint-row');
      li.innerHTML = `${checkboxHtml}<div class="sprint-row-content">${innerHtml}</div>`;
    } else {
      li.innerHTML = innerHtml;
    }
    return li;
  }

  // Render a date-grouped block (used by both modes): h4 header per date +
  // an <ol> of report items. ASC date order; within a date, ASC by id.
  function appendDateGroups(parent, reports, sectionCatId, hidePillForScheduleId) {
    const byDate = new Map();
    for (const r of reports) {
      if (!byDate.has(r.report_date)) byDate.set(r.report_date, []);
      byDate.get(r.report_date).push(r);
    }
    const dates = [...byDate.keys()].sort();
    for (const date of dates) {
      const dateGroup = document.createElement('div');
      dateGroup.className = 'reports-date-group';
      const dateHead = document.createElement('h4');
      dateHead.textContent = formatDateKo(date);
      // ON mode (스케줄별 그룹) — append indicators to date head:
      //   "내 코멘트 N"          : 내가 다른 팀원 리포트에 남긴 코멘트 수
      //   "받은 코멘트 N / 확인 n" : 본인 리포트에 받은 코멘트 누적·확인 수
      if (state.allReportsBySchedule) {
        const dayReports0 = byDate.get(date);
        const myCount = dayReports0.reduce((s, r) => s + countMyComments(r), 0);
        let recvTotal = 0, recvAcked = 0;
        for (const r of dayReports0) {
          const { total, acked } = countReceivedComments(r);
          recvTotal += total;
          recvAcked += acked;
        }
        if (myCount > 0) {
          dateHead.insertAdjacentHTML('beforeend', myCommentBadgeHtml(myCount));
        }
        if (recvTotal > 0) {
          dateHead.insertAdjacentHTML('beforeend', receivedCommentBadgeHtml(recvTotal, recvAcked));
        }
      }
      dateGroup.appendChild(dateHead);

      const list = document.createElement('ol');
      list.className = 'all-reports-list';
      const dayReports = byDate.get(date).slice().sort((a, b) => a.id - b.id);
      for (const r of dayReports) {
        list.appendChild(buildReportLi(r, sectionCatId, hidePillForScheduleId));
      }
      dateGroup.appendChild(list);
      parent.appendChild(dateGroup);
    }
  }

  for (const { cat, reports: catReports } of sections) {
    const section = document.createElement('section');
    section.className = 'reports-cat-section';

    const head = document.createElement('div');
    head.className = 'reports-cat-head';
    const catBg = cat.color || '#9aa1ad';
    head.innerHTML = `
      <span class="cat-tag" style="background:${escapeHtml(catBg)}; color:${inkOn(catBg)};">${escapeHtml(cat.name)}</span>${teamOwnerSuffix(cat.owner)}
      <span class="muted">${catReports.length}건</span>
    `;
    if (cat.owner) section.classList.add('team-readonly');
    section.appendChild(head);

    if (state.allReportsBySchedule) {
      // [schedule → date → reports] tree. A report appears once per linked
      // schedule that belongs to THIS category (other categories' schedules
      // for the same report show up under their own category section).
      // Reports with no linked schedule (legacy data) collect under a single
      // "스케줄 없음" group.
      const bySched = new Map(); // schedule.id → { sched, reports[] }
      const noSched = [];
      for (const r of catReports) {
        const inThisCat = (r.schedules || []).filter(
          (s) => s.category_id === cat.id
        );
        if (inThisCat.length === 0) {
          noSched.push(r);
          continue;
        }
        for (const s of inThisCat) {
          if (!bySched.has(s.id)) bySched.set(s.id, { sched: s, reports: [] });
          bySched.get(s.id).reports.push(r);
        }
      }
      const schedGroups = [...bySched.values()].sort((a, b) => {
        // Order by schedule planned_start ASC, then id — so the on-screen
        // sequence within a category mirrors the Gantt's chronological flow.
        const ka = a.sched.planned_start || '9999-12-31';
        const kb = b.sched.planned_start || '9999-12-31';
        if (ka !== kb) return ka < kb ? -1 : 1;
        return a.sched.id - b.sched.id;
      });
      for (const { sched, reports: schedReports } of schedGroups) {
        const schedGroup = document.createElement('div');
        schedGroup.className = 'reports-sched-group';
        const schedHead = document.createElement('h3');
        schedHead.className = 'reports-sched-head';
        const bg = cat.color || '#c9a55a';
        const schedStatusAttr = sched.status ? ` data-status="${escapeHtml(sched.status)}"` : '';
        schedHead.innerHTML = `
          <span class="schedule-pill"${schedStatusAttr} style="background:${escapeHtml(bg)};color:${inkOn(bg)};">${escapeHtml(sched.title)}</span>
          <span class="muted">${schedReports.length}건</span>
        `;
        schedGroup.appendChild(schedHead);
        appendDateGroups(schedGroup, schedReports, cat.id, sched.id);
        section.appendChild(schedGroup);
      }
      if (noSched.length > 0) {
        const orphan = document.createElement('div');
        orphan.className = 'reports-sched-group';
        const orphanHead = document.createElement('h3');
        orphanHead.className = 'reports-sched-head';
        orphanHead.innerHTML = `<span class="muted">스케줄 없음 (${noSched.length}건)</span>`;
        orphan.appendChild(orphanHead);
        appendDateGroups(orphan, noSched, cat.id, null);
        section.appendChild(orphan);
      }
    } else {
      // Default mode: [date → reports]. ASC ordering throughout — older
      // dates above newer; within a date, earlier id (creation) above.
      appendDateGroups(section, catReports, cat.id, null);
    }

    root.appendChild(section);
  }
}

els.allReportsBtn.addEventListener('click', () => {
  selectAllReportsView();
});

els.allReportsSearch.addEventListener('input', (e) => {
  state.allReportsQuery = e.target.value || '';
  renderAllReportsView();
});

// 스케줄별 그룹 토글 — 카테고리 안에서 [schedule → date → reports] 트리로 표시.
// localStorage 에 영속화해 화면 새로고침 후에도 유지.
state.allReportsBySchedule = localStorage.getItem('allReportsBySchedule') === '1';
function syncBySchedBtn() {
  els.allReportsByScheduleBtn.classList.toggle('active', state.allReportsBySchedule);
  els.allReportsByScheduleBtn.textContent = state.allReportsBySchedule
    ? '스케줄별 ON'
    : '스케줄별 OFF';
}
syncBySchedBtn();
els.allReportsByScheduleBtn.addEventListener('click', () => {
  state.allReportsBySchedule = !state.allReportsBySchedule;
  localStorage.setItem('allReportsBySchedule', state.allReportsBySchedule ? '1' : '0');
  syncBySchedBtn();
  renderAllReportsView();
});

els.allReportsDateFrom.addEventListener('input', (e) => {
  state.allReportsDateFrom = e.target.value || '';
  renderAllReportsView();
});
els.allReportsDateTo.addEventListener('input', (e) => {
  state.allReportsDateTo = e.target.value || '';
  renderAllReportsView();
});
els.allReportsDateClear.addEventListener('click', () => {
  state.allReportsDateFrom = '';
  state.allReportsDateTo = '';
  renderAllReportsView();
});

// Click on a report list item → open edit modal (skip if user clicked an
// attachment link inside).
els.allReportsContent.addEventListener('click', (e) => {
  if (e.target.closest('a, [data-html-choice]')) return;
  if (e.target.matches('input.sprint-review-check')) return;
  const li = e.target.closest('li[data-report-id]');
  if (!li) return;
  const id = Number(li.dataset.reportId);
  // Team-owned report: open the read-only viewer (lookup by owner+id).
  if (li.classList.contains('team-readonly')) {
    const owner = li.dataset.owner || '';
    const r = state.team.merged.reports.find(
      (x) => x.id === id && x.owner === owner
    );
    if (r) openTeamReportViewer(r);
    return;
  }
  const r = state.allReports.find((x) => x.id === id);
  if (!r) return;
  // Comment-only viewer (외부 협력자): owns nothing on this server, so the
  // "본인 리포트 모달" (no input form) is the wrong UI — show the team viewer
  // which has the comment form. owner is left empty here; openTeamReportViewer
  // falls back to state.team.self.name so comment-out forwards to the local
  // self-peer and writes the comment via /api/team/comment-in.
  if (!state.canWrite && state.canComment) {
    openTeamReportViewer(r);
    return;
  }
  openReportModal(r);
});
