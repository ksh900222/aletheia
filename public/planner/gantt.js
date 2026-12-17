// ---------- Gantt view ----------
let GANTT_DAY_WIDTH = [4,10,32].includes(+localStorage.getItem('day-width')) ? +localStorage.getItem('day-width') : 32;
const GANTT_PAN_DAYS = 4;        // ~128px per arrow key
const GANTT_PAN_DAYS_LARGE = 7;  // Shift+arrow: one week

// Auto-scroll to today only when entering gantt or when the filtered
// context (category / search / owner / …) changes — never on bar
// drag/resize or sticky-date redraws, which would yank the viewport.
let ganttScrollToTodayPending = true;
let ganttLastContextKey = null;
let ganttSavedScrollLeft = 0;
let ganttHovering = false;
let ganttSuppressScrollSave = false;

function ganttContextKey() {
  return [
    state.scope,
    state.selectedCategoryId || '',
    state.scheduleQuery || '',
    state.hideDone ? '1' : '0',
    state.statusFilter || '',
    state.expandConnected ? '1' : '0',
    state.allOwner || '',
    state.memberCategory?.id || '',
  ].join('|');
}

function scrollGanttToToday() {
  const container = els.scheduleGantt;
  if (!container || container.classList.contains('hidden')) return;
  const grid = container.querySelector('.gantt-grid');
  if (!grid) return;
  const maxScroll = Math.max(0, container.scrollWidth - container.clientWidth);
  const line = container.querySelector('.gantt-today-line');
  let x;
  if (line) {
    x = parseFloat(line.style.left);
    if (Number.isNaN(x)) x = 0;
  } else if (grid.dataset.todaySide === 'after') {
    x = parseFloat(grid.style.width) || container.scrollWidth;
  } else {
    x = 0;
  }
  // Left-of-center so today sits ~35% from the left edge.
  const target = Math.round(x - container.clientWidth * 0.35);
  container.scrollLeft = Math.max(0, Math.min(maxScroll, target));
  ganttSavedScrollLeft = container.scrollLeft;
}

function applyGanttHorizontalScroll(jumpToToday) {
  const apply = () => {
    if (!jumpToToday) {
      els.scheduleGantt.scrollLeft = ganttSavedScrollLeft;
      return;
    }
    scrollGanttToToday();
    // An older project can be months away from today. On entry, keep at
    // least one bar in view. The explicit Today button still goes to today.
    const box = els.scheduleGantt;
    if (!state.hasProjectFeeds || !box.clientWidth) return;
    const start = box.scrollLeft, end = start + box.clientWidth;
    let nearest, gap = Infinity;
    for (const bar of box.querySelectorAll('.gantt-bar')) {
      const left = parseFloat(bar.style.left), right = left + parseFloat(bar.style.width);
      if (right > start && left < end) return;
      const distance = left >= end ? left - end : start - right;
      if (distance < gap) { gap = distance; nearest = left; }
    }
    if (nearest != null) {
      box.scrollLeft = Math.max(0, nearest - box.clientWidth * 0.2);
      ganttSavedScrollLeft = box.scrollLeft;
    }
  };
  apply();
  requestAnimationFrame(() => {
    apply();
    ganttSuppressScrollSave = false;
  });
}

// 대한민국 법정공휴일 (오프라인 fallback). 서버의 /api/holidays 가
// 네트워크 fetch 로 최신 정보를 매일 갱신해 SERVER_HOLIDAYS 에 들어옴.
// 둘의 합집합을 isHoliday() 가 사용하므로, 서버 fetch 가 실패해도
// 아래 하드코딩 값은 안전망 역할.
const KOREAN_HOLIDAYS = new Set([
  // 2025
  '2025-01-01', // 신정
  '2025-01-28', '2025-01-29', '2025-01-30', // 설날 연휴
  '2025-03-01', // 삼일절 (토)
  '2025-03-03', // 삼일절 대체공휴일
  '2025-05-05', // 어린이날 + 부처님오신날(음력 4/8)
  '2025-05-06', // 어린이날 대체공휴일 (부처님오신날과 겹침)
  '2025-06-06', // 현충일
  '2025-08-15', // 광복절
  '2025-10-03', // 개천절
  '2025-10-05', '2025-10-06', '2025-10-07', // 추석 연휴 (10/6 = 추석)
  '2025-10-08', // 추석 대체공휴일
  '2025-10-09', // 한글날
  '2025-12-25',
  // 2026
  '2026-01-01',
  '2026-02-16', '2026-02-17', '2026-02-18', // 설날 연휴 (2/17 = 설날)
  '2026-03-01', // 삼일절 (일)
  '2026-03-02', // 삼일절 대체공휴일
  '2026-05-05', // 어린이날
  '2026-05-24', // 부처님오신날 (음력 4/8)
  '2026-06-06', // 현충일 (토)
  '2026-08-15', // 광복절 (토)
  '2026-08-17', // 광복절 대체공휴일
  '2026-09-24', '2026-09-25', '2026-09-26', // 추석 연휴 (9/25 = 추석)
  '2026-10-03', // 개천절 (토)
  '2026-10-05', // 개천절 대체공휴일
  '2026-10-09', // 한글날 (금)
  '2026-12-25',
  // 2027
  '2027-01-01',
  '2027-02-06', '2027-02-07', '2027-02-08', // 설날 연휴 (2/7 = 설날, 일)
  '2027-02-09', // 설날 대체공휴일
  '2027-03-01', // 삼일절 (월)
  '2027-05-05', // 어린이날
  '2027-05-13', // 부처님오신날
  '2027-06-06', // 현충일 (일)
  '2027-06-07', // 현충일 대체공휴일
  '2027-08-15', // 광복절 (일)
  '2027-08-16', // 광복절 대체공휴일
  '2027-09-14', '2027-09-15', '2027-09-16', // 추석 연휴
  '2027-10-03', // 개천절 (일)
  '2027-10-04', // 개천절 대체공휴일
  '2027-10-09', // 한글날 (토)
  '2027-12-25',
]);

// Holidays fetched from the server (refreshed daily). Includes 임시공휴일
// (예: 총선) when the upstream API has them, plus any user-added overrides
// in data/holidays.json (manual list).
let SERVER_HOLIDAYS = new Set();

async function loadServerHolidays() {
  try {
    const data = await api('GET', '/api/holidays');
    SERVER_HOLIDAYS = new Set(data.dates || []);
  } catch (e) {
    SERVER_HOLIDAYS = new Set();
  }
}

function isHoliday(date) {
  return KOREAN_HOLIDAYS.has(date) || SERVER_HOLIDAYS.has(date);
}

// Reorder schedules for the Gantt chart:
//   1) Find connected components in the strong-edge UNDIRECTED graph.
//      → 강한 연결로 묶인 항목들이 시각적으로 인접하게 됨 (chain grouping).
//   2) Within each component, run Kahn's topo sort over the DIRECTED strong
//      edges → 선행이 위, 후행이 아래.
//   3) Sort components by min(planned_start) so 시작이 빠른 묶음이 위로.
//      싱글톤(고립 항목)도 같은 키로 묶음 사이에 자연스럽게 끼움.
// Weak edges 는 방향성·연결성 모두에서 무시 (non-directional sibling marker).
function topoSortForGantt(visible) {
  // Use composite (owner, id) keys so own and team schedules sharing the same
  // numeric id don't collide and both participate in chain sort.
  const ids = visible.map((s) => scheduleKey(s));
  const idSet = new Set(ids);
  const byId = new Map(visible.map((s) => [scheduleKey(s), s]));
  const idsForRef = (type, id, owner) => {
    if (type === 'schedule') return [depEndpointKey(owner, id)];
    if (owner) {
      return state.team.merged.schedules
        .filter((s) => s.category_id === id && s.owner === owner)
        .map(scheduleKey);
    }
    return state.allSchedules
      .filter((s) => s.category_id === id)
      .map(scheduleKey);
  };

  // Adjacency maps (directed for topo, undirected for components).
  const directed = new Map();
  const undirected = new Map();
  for (const id of ids) {
    directed.set(id, new Set());
    undirected.set(id, new Set());
  }
  const allDeps = teamOn()
    ? state.dependencies.concat(state.team.merged.dependencies)
    : state.dependencies;
  for (const d of allDeps) {
    if (d.link_type !== 'strong') continue;
    const owner = d.owner || '';
    const ps = idsForRef(d.pred_type, d.pred_id, owner);
    const qs = idsForRef(d.succ_type, d.succ_id, owner);
    for (const p of ps) {
      if (!idSet.has(p)) continue;
      for (const q of qs) {
        if (!idSet.has(q) || p === q) continue;
        directed.get(p).add(q);
        undirected.get(p).add(q);
        undirected.get(q).add(p);
      }
    }
  }

  // BFS to find connected components in the undirected strong-edge graph.
  const compOf = new Map();
  let numComps = 0;
  for (const id of ids) {
    if (compOf.has(id)) continue;
    const queue = [id];
    compOf.set(id, numComps);
    while (queue.length) {
      const cur = queue.shift();
      for (const n of undirected.get(cur)) {
        if (!compOf.has(n)) {
          compOf.set(n, numComps);
          queue.push(n);
        }
      }
    }
    numComps++;
  }
  const componentMembers = Array.from({ length: numComps }, () => []);
  for (const id of ids) componentMembers[compOf.get(id)].push(id);

  // Topo-sort within each component.
  // Two modes:
  //   - chainSort OFF: FIFO Kahn (선행 위 / 후행 아래 보장만; 형제 분기는 입력 순).
  //   - chainSort ON : DFS-우선 선택 — 방금 빼낸 노드의 직속 후행 중 in-deg 0이
  //     된 것을 즉시 다음에 빼냄. 그 결과 strong-체인이 인접한 두 줄(또는
  //     연속된 줄)로 떨어진다. 분기/병합 지점에서는 planned_start 가 빠른
  //     것을 우선해 시간 흐름과 정렬을 맞춤.
  const startOf = (id) => {
    const s = byId.get(id);
    return (s && s.planned_start) || '9999-12-31';
  };
  const sortedComps = componentMembers.map((compIds) => {
    const subset = new Set(compIds);
    const indeg = new Map();
    for (const id of compIds) {
      let d = 0;
      // count predecessors that are inside this component
      for (const p of ids) {
        if (subset.has(p) && directed.get(p).has(id)) d++;
      }
      indeg.set(id, d);
    }
    const sorted = [];
    const enqueued = new Set();

    if (state.chainSort) {
      // Chain-first: maintain a "ready" pool of in-deg-0 nodes. Pick the one
      // that continues the most recently emitted node's chain whenever
      // possible; otherwise pick by earliest planned_start. This keeps a
      // pred → succ pair on adjacent rows even when many siblings feed a
      // shared successor.
      const ready = new Set(compIds.filter((id) => indeg.get(id) === 0));
      for (const id of ready) enqueued.add(id);
      let lastEmitted = null;
      while (ready.size) {
        let pick = null;
        if (lastEmitted != null) {
          // Prefer a direct successor of lastEmitted that's now ready.
          let bestStart = null;
          for (const nid of directed.get(lastEmitted)) {
            if (ready.has(nid)) {
              const sv = startOf(nid);
              if (bestStart == null || sv < bestStart) {
                bestStart = sv;
                pick = nid;
              }
            }
          }
        }
        if (pick == null) {
          // No chain continuation available — fall back to earliest start.
          let bestStart = null;
          for (const id of ready) {
            const sv = startOf(id);
            if (bestStart == null || sv < bestStart) {
              bestStart = sv;
              pick = id;
            }
          }
        }
        ready.delete(pick);
        sorted.push(pick);
        lastEmitted = pick;
        // Relax successors.
        for (const nid of directed.get(pick)) {
          const dnew = indeg.get(nid) - 1;
          indeg.set(nid, dnew);
          if (dnew === 0 && !enqueued.has(nid)) {
            enqueued.add(nid);
            ready.add(nid);
          }
        }
      }
    } else {
      // Default: FIFO Kahn, initial queue in original input order.
      const queue = compIds.filter((id) => indeg.get(id) === 0);
      for (const id of queue) enqueued.add(id);
      while (queue.length) {
        const id = queue.shift();
        sorted.push(id);
        // Decrement indeg of successors inside the component, preserving input order.
        const succsInOrder = compIds.filter((nid) => directed.get(id).has(nid));
        for (const nid of succsInOrder) {
          const dnew = indeg.get(nid) - 1;
          indeg.set(nid, dnew);
          if (dnew === 0 && !enqueued.has(nid)) {
            enqueued.add(nid);
            queue.push(nid);
          }
        }
      }
    }
    // Append any leftover (cycle safety; shouldn't happen).
    for (const id of compIds) {
      if (!enqueued.has(id)) sorted.push(id);
    }
    return sorted;
  });

  // Sort components by min planned_start so earlier-start chains/items rise to top.
  function compMinStart(compIds) {
    let min = null;
    for (const id of compIds) {
      const s = byId.get(id);
      if (s && s.planned_start) {
        if (min == null || s.planned_start < min) min = s.planned_start;
      }
    }
    return min || '9999-12-31';
  }
  const componentInfo = sortedComps.map((comp) => ({
    ids: comp,
    minStart: compMinStart(comp),
  }));
  componentInfo.sort((a, b) => a.minStart.localeCompare(b.minStart));

  return componentInfo.flatMap((c) => c.ids).map((id) => byId.get(id)).filter(Boolean);
}

function todayIso() {
  // KST 기준 로컬 날짜. UTC 기반 toISOString() 은 자정~오전 9시에 어제로
  // 표시되는 H-9 버그를 일으키므로 사용 금지.
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

// H-8: 폼 더블클릭/엔터 연타 방지. submit 핸들러를 이걸로 감싸면
// 응답 도착 또는 에러까지 submit 버튼이 disable 되어 중복 POST 차단.
function withSubmitGuard(form, fn) {
  if (form._submitting) return Promise.resolve();
  form._submitting = true;
  const submitter = form.querySelector('button[type="submit"]');
  if (submitter) submitter.disabled = true;
  return Promise.resolve()
    .then(() => fn())
    .finally(() => {
      form._submitting = false;
      if (submitter) submitter.disabled = false;
    });
}

// H-19: 서버가 보내는 영문 enum 코드를 한국어 메시지로 매핑.
// alert 직접 호출부에서 `${err.message}` 대신 `${mapServerError(err)}` 사용.
const SERVER_ERROR_MESSAGES = {
  performed_start_required: '실제 완료일을 기록하려면 시작일도 입력해주세요.',
  performed_date_invalid: '실제 수행일을 확인해주세요.',
  performed_order_invalid: '실제 완료일은 시작일보다 빠를 수 없습니다.',
  schedule_changed: '일정이나 연결이 변경됐습니다. 새로고침 후 최신 내용을 확인하세요.',
  priority_taken: '다른 일정이 이 우선순위를 사용 중입니다. 일정 편집에서 확인하세요.',
  dependency_changed: '일정 간 연결이 변경됐습니다. 최신 내용을 확인한 뒤 다시 시도하세요.',
  private_dates: '실제 수행일은 일정 소유자만 기록할 수 있습니다.',
  schedule_constraints_unstable: '일정과 카테고리의 의존 관계를 함께 만족할 수 없어 변경을 취소했습니다.',
  private_report: '팀원 공유 제외 리포트는 스프린트 그룹에 추가할 수 없습니다.',
  // dependencies
  cycle_detected: '순환 의존이 발생합니다.',
  self_loop: '자기 자신을 가리킬 수 없습니다.',
  container_cycle: '카테고리와 그 안의 스케줄 사이에는 의존을 걸 수 없습니다.',
  pred_not_found: '선행 대상을 찾을 수 없습니다.',
  succ_not_found: '후행 대상을 찾을 수 없습니다.',
  current_not_found: '"현재" 대상을 찾을 수 없습니다.',
  duplicate: '동일한 의존이 이미 존재합니다.',
  invalid_priority: '우선순위는 1~3 또는 없음이어야 합니다.',
  no_edge: '선행 또는 후행 중 하나는 선택해야 합니다.',
  invalid_current: '"현재" 입력이 올바르지 않습니다.',
  invalid_link_type: '연결 유형이 올바르지 않습니다.',
  preview_changed: '미리보기 이후 데이터가 바뀌었습니다. 새로고침 후 다시 시도해주세요.',
  invalid_moves: '변경할 날짜와 일정을 확인해주세요.',
  invalid_relation: '연결 기준을 선택해주세요.',
  invalid_lag: '대기일은 0~3650 사이의 정수로 입력해주세요.',
  schedule_date_overflow: '조정 결과가 지원하는 날짜 범위를 벗어납니다.',
  invalid_on_delay: '충돌 시 동작값이 올바르지 않습니다.',
  invalid_entity_type: '선행/후행 종류가 올바르지 않습니다.',
  invalid_id: '선택된 항목의 ID가 올바르지 않습니다.',
  not_found: '편집 중이던 항목이 더 이상 존재하지 않습니다. 새로고침 후 다시 시도해주세요.',
  // schedules
  end_before_start: '종료일이 시작일보다 빠릅니다.',
  invalid_date: '날짜 형식이 올바르지 않습니다.',
  invalid_start: '시작일 형식이 올바르지 않습니다.',
  invalid_end: '종료일 형식이 올바르지 않습니다.',
  start_after_end: '시작일이 종료일보다 늦습니다.',
  empty_title: '제목을 입력해주세요.',
  category_not_found: '카테고리를 찾을 수 없습니다.',
  invalid_category_id: '카테고리가 올바르지 않습니다.',
  // reports
  empty_body: '내용을 입력해주세요.',
  body_too_long: '내용이 너무 깁니다.',
  date_out_of_range: '리포트 날짜가 연결된 업무 기간을 벗어났습니다.',
  // attachments
  report_not_found: '리포트를 찾을 수 없습니다. 새로고침 후 다시 시도해주세요.',
  no_file: '파일이 첨부되지 않았습니다.',
  path_required: '경로가 비어 있습니다.',
  path_invalid: '경로 형식이 잘못되었습니다.',
  path_too_long: '경로가 너무 깁니다.',
  path_not_absolute: '절대 경로만 등록할 수 있습니다.',
  // tasks
  invalid_recipients: '수신자 목록이 올바르지 않습니다.',
  no_recipients: '수신자를 한 명 이상 선택해주세요.',
  no_valid_recipients: '등록된 팀원 중 일치하는 수신자가 없습니다.',
  deadline_required: '마감일을 입력해주세요.',
  self_name_not_configured: '본인 이름이 설정되어 있지 않습니다. 팀 설정을 확인해주세요.',
  task_not_found: '업무 요청을 찾을 수 없습니다.',
  not_inbound: '받은 업무에 대해서만 동작합니다.',
  invalid_action: '동작이 올바르지 않습니다.',
  body_required_for_adjust: '조정 사유를 입력해주세요.',
  // team auth
  forbidden_write_from_ip: '이 IP에서는 변경 권한이 없습니다.',
  forbidden_local_only: '이 작업은 본인 PC에서만 가능합니다.',
  forbidden_read_from_ip: '이 IP에서는 읽기 권한이 없습니다.',
  not_team_member: '등록된 팀원이 아닌 IP입니다.',
  missing_origin: '발신자 정보가 누락되었습니다.',
  origin_mismatch: '발신자 이름이 IP와 일치하지 않습니다.',
  team_token_not_configured: '팀 공유 토큰이 설정되어 있지 않습니다.',
  invalid_team_token: '팀 공유 토큰이 일치하지 않습니다.',
  outbound_not_found: '대응되는 보낸 업무를 찾지 못했습니다.',
  // generic
  internal_error: '서버 내부 오류가 발생했습니다.',
  duplicate_name: '같은 이름이 이미 존재합니다.',
};
function mapServerError(err) {
  const code = (err && err.message) || '';
  if (SERVER_ERROR_MESSAGES[code]) return SERVER_ERROR_MESSAGES[code];
  return code || '알 수 없는 오류';
}

// H-13: 탭이 백그라운드일 때 폴링 멈췄다가 visible 되면 즉시 1회 + 재시작.
// 모든 setInterval 폴링 호출은 이 헬퍼를 통해 등록.
const _polls = [];
function registerPoll(fn, ms) {
  const entry = { fn, ms, timer: null };
  _polls.push(entry);
  const start = () => { if (!entry.timer) entry.timer = setInterval(fn, ms); };
  const stop  = () => { if (entry.timer) { clearInterval(entry.timer); entry.timer = null; } };
  if (document.visibilityState !== 'hidden') start();
  entry.start = start; entry.stop = stop;
  return entry;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    for (const e of _polls) e.stop();
  } else {
    // 탭이 visible 로 돌아오면 등록된 모든 폴링 (loadTeamState, pollTeamEvents,
    // checkAndReloadIfChanged 등) 을 즉시 1회 실행 + 인터벌 재시작.
    // checkAndReloadIfChanged 는 자동으로 본인 DB 변경 여부도 검사한다.
    for (const e of _polls) { e.fn(); e.start(); }
  }
});

// ───── DB 변경 감지 + 조건부 reload (옵션 B) ─────
// 서버의 computeVersion() 핑거프린트를 비교해 변경됐을 때만 본인 데이터를
// 다시 fetch. 평소엔 ~100 바이트 응답 한 번 (변경 없을 때 reload 없음).
let _lastSeenVersion = null;
async function checkAndReloadIfChanged(personalChange = false) {
  let version;
  try {
    const res = await fetch('/api/version');
    if (!res.ok) return;
    const data = await res.json();
    version = data && data.version;
    if (!version) return;
  } catch { return; /* network blip — 다음 기회 재시도 */ }

  // 최초 호출: 기준값만 저장하고 reload 안 함 (boot 시점 데이터는 이미 신선).
  if (_lastSeenVersion === null && !personalChange) {
    _lastSeenVersion = version;
    return;
  }
  if (version === _lastSeenVersion) return; // 변경 없음 — 화면 그대로

  // 모달이 열려 있으면 사용자 입력 보호를 위해 reload skip.
  // (모달 닫힌 뒤 다음 visibility/poll 사이클에 다시 시도됨)
  if (document.querySelector('.modal:not(.hidden)')) {
    console.log('[version-sync] modal open — skipping reload, will retry');
    return;
  }

  try {
    await refreshAll();
    // 현재 scope 가 단순 카테고리 뷰가 아니면 그 view 의 추가 데이터도 갱신.
    if (state.scope === 'all-reports' || state.scope === 'sprint-review') {
      try { await loadAllReports(); } catch { /* non-fatal */ }
    }
    if (state.scope === 'sprint-review') {
      try { await loadSprintGroups(); } catch { /* non-fatal */ }
    }
    if (state.scope === 'collab') {
      try { await loadCollabLinks(); } catch { /* non-fatal */ }
    }
    if (typeof renderCategoryView === 'function') renderCategoryView();
    _lastSeenVersion = version;
  } catch (e) {
    console.warn('[version-sync] reload 실패, 다음 기회 재시도:', e && e.message);
  }
}

// 폴링: 탭이 활성 상태로 있더라도 다른 곳에서 변경 시 catch 하기 위함.
// registerPoll 이라 탭 hidden 시 자동 정지 + visible 복귀 시 즉시 1회 실행.
// 3초 주기 — SSE 가 안 닿는 경우 (네트워크 불안정·서버 일시 재시작 등) 의
// 안전망. 평소엔 SSE push 가 먼저 도착하므로 폴링은 거의 no-op.
registerPoll(checkAndReloadIfChanged, 3000);

// Number of comments on this report authored by the current user. Used to
// surface "내 코멘트 N" badges so commenters can locate their own threads.
function countMyComments(r) {
  if (r?.sourceId) return r.comments.filter((c) => c.mine).length;
  const selfName = (state.team.self && state.team.self.name) || '';
  if (!selfName || !r || !Array.isArray(r.comments)) return 0;
  return r.comments.filter((c) => c.author === selfName).length;
}

function myCommentBadgeHtml(count) {
  if (!count || count <= 0) return '';
  return ` <span class="my-comment-badge" title="내가 남긴 코멘트가 있습니다">내 코멘트 ${count}</span>`;
}

// Counts of comments RECEIVED on this report from other team members.
// Only meaningful for own reports; team-owned reports' ack state is the
// other peer's concern.
//
// Returns { total, acked } so the badge can show "받은 N / 확인 n" — the
// user wanted to see the whole picture, not just unread.
function countReceivedComments(r) {
  const empty = { total: 0, acked: 0 };
  if (!r || r.owner) return empty;
  if (!Array.isArray(r.comments)) return empty;
  const selfName = (state.team.self && state.team.self.name) || '';
  let total = 0, acked = 0;
  for (const c of r.comments) {
    if (c.author === selfName) continue;
    total += 1;
    if (c.acknowledged) acked += 1;
  }
  return { total, acked };
}

function receivedCommentBadgeHtml(total, acked) {
  if (!total || total <= 0) return '';
  const allAcked = acked >= total;
  // Different visual when everything's been read (drops the warning vibe).
  const cls = allAcked ? 'received-comment-badge all-acked' : 'received-comment-badge';
  return ` <span class="${cls}" title="받은 코멘트 ${total}개 · 확인 ${acked}개">받은 코멘트 ${total} / 확인 ${acked}</span>`;
}

// "2025-05-06" → "2025년 05월 06일 (수)". UTC base avoids local-tz drift
// since report dates are stored as plain YYYY-MM-DD calendar dates.
function formatDateKo(iso) {
  if (!iso || typeof iso !== 'string') return iso || '';
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  const y = Number(m[1]), mm = Number(m[2]), dd = Number(m[3]);
  const dow = ['일','월','화','수','목','금','토'][
    new Date(Date.UTC(y, mm - 1, dd)).getUTCDay()
  ];
  return `${y}년 ${m[2]}월 ${m[3]}일 (${dow})`;
}

const GANTT_ROW_H = 36;
const GANTT_BAR_TOP = 7;
const GANTT_BAR_H = 22;

// Header date click — sticky focus mode for daily-report entry.
//   - clicking a new date sets the focus
//   - clicking the same date clears it
//   - ESC also clears (handled in the global keydown listener)
// While focus is active, only bars whose [planned_start, planned_end] covers
// the focused date are highlighted; clicking such a bar opens the report
// modal instead of the schedule edit modal.
function onDateCellClick(date) {
  if (state.dateFocus === date) {
    state.dateFocus = null;
  } else {
    state.dateFocus = date;
  }
  renderSchedules();
}

function clearDateFocus() {
  if (state.dateFocus !== null) {
    state.dateFocus = null;
    renderSchedules();
  }
}
