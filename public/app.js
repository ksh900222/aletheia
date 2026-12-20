const state = {
  categories: [],
  schedules: [],          // schedules of selected category
  allSchedules: [],       // every schedule (for dep selectors / labels)
  dependencies: [],       // every dependency (filtered for display)
  reports: [],            // reports tagged with selected category
  selectedCategoryId: null,
  editingReportId: null,  // when modal is in edit mode
  scheduleView: 'list',   // 'list' | 'gantt'
  scheduleQuery: '',      // free-text filter for schedule title
  scope: 'category',      // 'category' | 'all' | 'all-reports' | 'sprint-review' | 'collab'
  collabLinks: [],        // /api/collab-links 응답 (숨김 포함 전체)
  collabQuery: '',        // 공동작업 검색어
  collabShowHidden: false, // 「숨긴 항목 보기」
  editingCollabId: null,  // 공동작업 모달이 편집 모드일 때 대상 id
  expandConnected: false, // category mode: include schedules connected via dependencies
  showArrows: false,      // overlay dependency arrows on the Gantt
  chainSort: false,       // chain-first sort: keep strong-edge chains adjacent
  hideDone: false,        // gantt: hide schedules whose status is 'done'
  statusFilter: '',       // '' = 전체. 값이 있으면 그 상태만 모아서 본다.
  dateFocus: null,        // YYYY-MM-DD when a header date cell is clicked (sticky)
  depDraft: null,         // {scheduleId, linkType} when first bar is selected (Shift/Alt+click)
  undoStack: [],          // [{kind, ...}] — see performUndo for record shapes
  redoStack: [],          // mirror; cleared whenever a new tracked action happens
  reportQuery: '',        // free-text filter for reports (per-category panel)
  allOwner: '',           // 전체 간트 owner filter: '' = all, '__self' = own only, '<peerName>' = that peer
  sprintReview: {         // 「선택」 모드 상태
    mode: false,
    selected: new Set(),  // composite keys "<owner>:<reportId>" — 현재 체크된 항목들
    // 스프린트 리뷰 scope 에서 편집 모드 진입 시 원래 멤버 set 을 기억해 둔다.
    // 「선택 확인」 클릭 시 originalMembers - selected = 제거할 멤버.
    originalMembers: null,
  },
  sprintGroups: [],       // /api/sprint-groups 응답: 본인 + replicated peer 그룹. 각 g 는
                          // {creator, id, name, member_count, members:[{report_id,report_owner,snapshot_date,snapshot_body,...}]}
  activeSprintGroupKey: null, // 활성 그룹의 composite key "<creator>:<id>"
  allReports: [],         // all reports across categories (loaded for all-reports view)
  allReportsQuery: '',    // search query in all-reports view
  allReportsDateFrom: '', // YYYY-MM-DD inclusive lower bound for all-reports view (empty = no bound)
  allReportsDateTo: '',   // YYYY-MM-DD inclusive upper bound for all-reports view (empty = no bound)
  allReportsBySchedule: false, // when true, group within each category by schedule first, then date
  pendingAttachments: [], // [{ kind:'upload', file, display_name } | { kind:'local_path', path, display_name }]
  reportLinkedSchedule: null, // {schedule, date} when modal was opened from a Gantt bar click
  reportModalSnapshot: null,  // form values captured at open time — dirty check on close to confirm discard
  canWrite: true,         // IP-based authorization; flipped to false at boot if /api/auth/me says so
  canComment: true,       // COMMENT_ALLOWLIST tier — readonly except comment post/edit/delete
  clientIp: null,         // remote IP as the server saw us — shown in the read-only banner
  commenterName: '',      // author string the server attaches to OUR comments — used for is-mine matching
};

const $ = (sel) => document.querySelector(sel);
const els = {
  categoryList: $('#category-list'),
  emptyState: $('#empty-state'),
  categoryView: $('#category-view'),
  catTitle: $('#cat-title'),
  catHideToggle: $('#cat-hide-toggle'),
  catHideToggleWrap: $('#cat-hide-toggle-wrap'),
  catDesc: $('#cat-desc'),
  scheduleRows: $('#schedule-rows'),
  scheduleTable: $('#schedule-table'),
  scheduleGantt: $('#schedule-gantt'),
  scheduleSearch: $('#schedule-search'),
  viewBtns: document.querySelectorAll('.view-btn'),
  dependencyRows: $('#dependency-rows'),
  addCategoryBtn: $('#add-category-btn'),
  editCategoryBtn: $('#edit-category-btn'),
  deleteCategoryBtn: $('#delete-category-btn'),
  addScheduleBtn: $('#add-schedule-btn'),
  addDependencyBtn: $('#add-dependency-btn'),
  categoryModal: $('#category-modal'),
  categoryModalTitle: $('#category-modal-title'),
  categoryForm: $('#category-form'),
  scheduleModal: $('#schedule-modal'),
  scheduleModalTitle: $('#schedule-modal-title'),
  scheduleForm: $('#schedule-form'),
  dependencyModal: $('#dependency-modal'),
  dependencyModalTitle: $('#dependency-modal-title'),
  dependencyForm: $('#dependency-form'),
  dependencyCreateModal: $('#dependency-create-modal'),
  dependencyCreateForm: $('#dependency-create-form'),
  collabBtn: $('#collab-btn'),
  collabView: $('#collab-view'),
  collabRows: $('#collab-rows'),
  collabSummary: $('#collab-summary'),
  collabSearch: $('#collab-search'),
  collabShowHidden: $('#collab-show-hidden'),
  collabAddBtn: $('#collab-add-btn'),
  collabModal: $('#collab-modal'),
  collabModalTitle: $('#collab-modal-title'),
  collabModalMeta: $('#collab-modal-meta'),
  collabForm: $('#collab-form'),
  collabUrlError: $('#collab-url-error'),
  allViewBtn: $('#all-view-btn'),
  allReportsBtn: $('#all-reports-btn'),
  allReportsTitle: $('#all-reports-title'),
  sprintReviewBtn: $('#sprint-review-btn'),
  sprintReviewToggleBtn: $('#sprint-review-toggle-btn'),
  sprintReviewGroups: $('#sprint-review-groups'),
  sprintGroupModal: $('#sprint-group-modal'),
  sprintGroupForm: $('#sprint-group-form'),
  sprintGroupModalHint: $('#sprint-group-modal-hint'),
  ganttConnBanner: $('#gantt-conn-banner'),
  ganttConnBannerText: $('#gantt-conn-banner-text'),
  ganttConnCancel: $('#gantt-conn-cancel'),
  expandConnectedBtn: $('#expand-connected-btn'),
  showArrowsBtn: $('#show-arrows-btn'),
  chainSortBtn: $('#chain-sort-btn'),
  hideDoneToggle: $('#hide-done-toggle'),
  statusFilter: $('#status-filter'),
  ganttTodayBtn: $('#gantt-today-btn'),
  scheduleDeleteBtn: $('#schedule-delete-btn'),
  scheduleSubmitBtn: $('#schedule-submit-btn'),
  scheduleSectionTitle: $('#schedule-section-title'),
  reportSearch: $('#report-search'),
  allReportsView: $('#all-reports-view'),
  allReportsContent: $('#all-reports-content'),
  allReportsSearch: $('#all-reports-search'),
  allReportsByScheduleBtn: $('#all-reports-by-schedule-btn'),
  allReportsSummary: $('#all-reports-summary'),
  allReportsDateFrom: $('#all-reports-date-from'),
  allReportsDateTo: $('#all-reports-date-to'),
  allReportsDateClear: $('#all-reports-date-clear'),
  allReportsOwner: $('#all-reports-owner'),
  allReportsOwnerWrap: $('#all-reports-owner-wrap'),
  allOwner: $('#all-owner'),
  allOwnerWrap: $('#all-owner-wrap'),
  // Reports
  reportRows: $('#report-rows'),
  reportModal: $('#report-modal'),
  reportModalTitle: $('#report-modal-title'),
  reportForm: $('#report-form'),
  reportMetaBox: $('#report-meta-box'),
  reportCategoryChecks: $('#report-category-checks'),
  attachmentsSection: $('#attachments-section'),
  attachmentList: $('#attachment-list'),
  attachmentFileInput: $('#attachment-file-input'),
  reportExcludeFromTeam: $('#report-exclude-from-team'),
  reportDeleteBtn: $('#report-delete-btn'),
};

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

async function api(method, url, body, projectId = state.projectId) {
  // Short-circuit write attempts when the client is known to lack write
  // permission. The server enforces this regardless, but doing it here too
  // turns a confusing "HTTP 403" alert into a clear Korean message and
  // prevents needless network traffic.
  if (!state.canWrite && !READ_METHODS.has(method.toUpperCase())) {
    const err = new Error('쓰기 권한이 없습니다 (허용된 IP에서만 가능).');
    err.status = 403;
    throw err;
  }
  const opts = { method, headers: {} };
  if(projectId && /^\/api\/(categories|schedules|dependencies|reports|collab-links|sprint-groups|attachments|recompute)(?:\/|\?|$)/.test(url))
    opts.headers['X-Aletheia-Project']=String(projectId);
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // If the server tells us we're not on the write allowlist, lock the UI
    // into read-only mode so subsequent clicks get a friendly message
    // instead of repeating round-trips.
    if (res.status === 403 && data && data.error === 'forbidden_write_from_ip') {
      applyReadOnlyMode(data.ip, { canComment: state.canComment });
      const err = new Error('쓰기 권한이 없습니다 (허용된 IP에서만 가능).');
      err.status = 403;
      err.body = data;
      throw err;
    }
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.body = data;
    throw err;
  }
  return data;
}

function applyReadOnlyMode(ip, opts) {
  if (!state.canWrite && document.body.classList.contains('readonly')) return;
  state.canWrite = false;
  if (ip) state.clientIp = ip;
  document.body.classList.add('readonly');
  // COMMENT_ALLOWLIST IPs: keep readonly for write affordances, but mark body
  // so comment form / save button / edit textarea stay enabled (see CSS).
  const canComment = !!(opts && opts.canComment);
  state.canComment = canComment;
  if (canComment) document.body.classList.add('can-comment');
  let banner = document.getElementById('readonly-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'readonly-banner';
    banner.className = 'readonly-banner';
    document.body.prepend(banner);
  }
  const ipText = state.clientIp ? ` (현재 IP: ${state.clientIp})` : '';
  banner.textContent = canComment
    ? `코멘트 전용 모드 — 본인이 작성한 코멘트의 등록·수정·삭제만 가능합니다.${ipText}`
    : `읽기 전용 모드 — 이 IP에서는 추가/수정/삭제가 불가능합니다.${ipText}`;
}

// Boot-time IP check. The server is the source of truth; we just mirror its
// answer into the UI so write affordances can be hidden up front. Any error
// here is non-fatal — the server will still enforce 403 on actual writes.
const plannerAuth = (async () => {
  try {
    const me = await fetch('/api/auth/me').then((r) => r.json());
    if (me.version) {
      const release = document.createElement('small');
      release.textContent = me.recovered ? '업데이트 실패 · 이전 버전 ' + me.version + ' 실행 중' : 'v' + me.version;
      document.querySelector('.topbar h1').after(release);
    }
    if (me.desktop) {
      const quit = document.createElement('button');
      quit.className = 'btn';
      quit.textContent = '앱 종료';
      quit.onclick = async () => {
        if (!confirm('이 컴퓨터에서 실행 중인 Aletheia를 종료할까요?')) return;
        try {
          const res = await fetch('/api/desktop/quit', { method: 'POST', headers: { 'X-Aletheia': 'quit' } });
          if (!res.ok) throw Error();
          document.body.textContent = 'Aletheia를 종료했습니다. 창을 닫아도 됩니다.';
          document.body.style.cssText = 'display:grid;place-items:center;height:100vh';
          window.stop();
        } catch {
          alert('종료에 실패했습니다. 앱을 다시 열어 확인하세요.');
        }
      };
      document.querySelector('.topbar').append(quit);
    }
    if(me.account){
      document.body.classList.add('remote-account');
      const logout=document.createElement('button');
      logout.className='btn';logout.textContent=me.account+' 로그아웃';
      logout.onclick=async()=>{await fetch('/session/logout',{method:'POST'});location.reload();};
      document.querySelector('.topbar').append(logout);
    }
    state.isOwner = !!me.isOwner;
    state.draftScope = state.isOwner && me.draftScope;
    state.legacyTeam = !!me.legacyTeam;
    if (!me.isOwner) for (const id of ['archive-manage-btn','freeze-btn']) document.getElementById(id).classList.add('hidden');
    if (!me.legacyTeam) document.body.classList.add('personal-planner');
    const projectLink = document.querySelector('#projects-link');
    const deviceLink = document.querySelector('#devices-link');
    deviceLink.classList.toggle('hidden',!state.isOwner);
    projectLink.classList.toggle('hidden',!state.isOwner);
    if (state.isOwner) {
      const syncBadge=async()=>{
        if(document.hidden)return;
        try{
          const info=await api('GET','/api/work/projects/summary');
          deviceLink.textContent=info.pending?'연결 관리 · 요청 '+info.pending:'연결 관리';
          projectLink.textContent=info.review?'프로젝트 · 검토 '+info.review:'프로젝트';
        }catch{projectLink.textContent='프로젝트 · 확인 필요';}
      };
      syncBadge();
      setInterval(syncBadge,15000);
    }
    document.querySelector('#work-link').classList.toggle('hidden',!state.isOwner);
    document.querySelector('#ep-link').classList.toggle('hidden',!state.isOwner);
    state.clientIp = me.ip || null;
    state.commenterName = me.commenterName || '';
    if (!me.canWrite) applyReadOnlyMode(me.ip, { canComment: !!me.canComment });
  } catch {
    // Network hiccup at boot: leave canWrite=true; the server still enforces.
  }
})();

function categoryLabel(c) {
  return !state.projectId && c.projectName ? c.name + ' · ' + c.projectName : c.name;
}
function renderCategories() {
  els.categoryList.innerHTML = '';
  els.collabBtn.classList.toggle('active', state.scope === 'collab');
  els.allViewBtn.classList.toggle('active', state.scope === 'all');
  els.allReportsBtn.classList.toggle('active', state.scope === 'all-reports');
  if (els.sprintReviewBtn) {
    els.sprintReviewBtn.classList.toggle('active', state.scope === 'sprint-review');
  }
  if (!state.categories.length && !state.projectId && !state.team.merged.categories.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = '아직 카테고리가 없습니다';
    els.categoryList.appendChild(li);
    return;
  }
  for (const c of state.categories) {
    const li = document.createElement('li');
    if (state.scope === 'category' && c.id === state.selectedCategoryId) {
      li.classList.add('active');
    }
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    if (c.color) swatch.style.background = c.color;
    const name = document.createElement('span');
    name.textContent = categoryLabel(c);
    li.append(swatch, name);
    li.addEventListener('click', () => selectCategory(c.id));
    els.categoryList.appendChild(li);
  }

  // Team-mode: list peer categories below own ones, grouped by owner. They are
  // keyed by owner as different devices can share the same numeric IDs.
  if (teamOn() && state.team.merged.categories.length > 0) {
    const divider = document.createElement('li');
    divider.className = 'muted team-cat-divider';
    divider.textContent = '── 팀원 카테고리 ──';
    divider.style.cursor = 'default';
    divider.style.pointerEvents = 'none';
    divider.style.fontSize = '11px';
    divider.style.paddingTop = '8px';
    els.categoryList.appendChild(divider);
    for (const c of state.team.merged.categories) {
      const li = document.createElement('li');
      li.classList.add('team-readonly');
      if (c.sourceId) {
        li.setAttribute('role','button');
        li.tabIndex = 0;
        li.classList.toggle('active', state.scope === 'all' &&
          state.memberCategory?.owner === c.owner && state.memberCategory.id === c.id);
        li.addEventListener('click', () => selectAllView(c));
        li.addEventListener('keydown', e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            li.click();
          }
        });
      }
      const swatch = document.createElement('span');
      swatch.className = 'swatch';
      if (c.color) swatch.style.background = c.color;
      const wrapper = document.createElement('span');
      wrapper.style.display = 'flex';
      wrapper.style.alignItems = 'center';
      wrapper.style.justifyContent = 'space-between';
      wrapper.style.flex = '1';
      const name = document.createElement('span');
      name.textContent = c.name;
      wrapper.appendChild(name);
      wrapper.insertAdjacentHTML('beforeend', teamOwnerSuffix(c.owner));
      li.append(swatch, wrapper);
      els.categoryList.appendChild(li);
    }
  }
}

function renderCategoryView() {
  const member = state.scope === 'all' && state.memberCategory;
  renderMemberCategory(member);
  // Keep the 전체 간트 담당자 dropdown in sync regardless of which branch
  // below runs — the helper hides itself when scope !== 'all' or team mode
  // is OFF, so it's safe to always call.
  if (typeof syncAllOwnerOptions === 'function') syncAllOwnerOptions();

  if (state.scope === 'collab') {
    els.emptyState.classList.add('hidden');
    els.categoryView.classList.add('hidden');
    els.allReportsView.classList.add('hidden');
    els.collabView.classList.remove('hidden');
    document.body.classList.remove('scope-all', 'scope-all-reports', 'scope-sprint-review');
    renderCollabView();
    return;
  }
  els.collabView.classList.add('hidden');

  // 전체 리포트 와 스프린트 리뷰 는 동일한 #all-reports-view DOM 을 공유하고
  // body 의 scope-* 클래스로 차이를 표현. renderAllReportsView 는 그 안에서 분기.
  if (state.scope === 'all-reports' || state.scope === 'sprint-review') {
    els.emptyState.classList.add('hidden');
    els.categoryView.classList.add('hidden');
    els.allReportsView.classList.remove('hidden');
    document.body.classList.remove('scope-all');
    document.body.classList.toggle('scope-all-reports', state.scope === 'all-reports');
    document.body.classList.toggle('scope-sprint-review', state.scope === 'sprint-review');
    renderAllReportsView();
    return;
  }
  els.allReportsView.classList.add('hidden');
  document.body.classList.remove('scope-all-reports');
  document.body.classList.remove('scope-sprint-review');

  // All-view: show every schedule, hide category-specific UI.
  if (state.scope === 'all') {
    els.emptyState.classList.add('hidden');
    els.categoryView.classList.remove('hidden');
    document.body.classList.add('scope-all');
    els.catTitle.textContent = state.projectId ? state.projectName+' · 간트' : '전체 간트';
    els.catDesc.textContent = state.projectId ?
      `내 업무 ${state.allSchedules.length}건 · 팀원 공유 업무 ${state.team.merged.schedules.length}건` :
      `모든 카테고리의 스케줄 (${state.allSchedules.length}건)`;
    if (member) {
      els.catTitle.textContent = member.name + ' · ' + member.owner;
      els.catDesc.textContent = member.description || '팀원 공유 카테고리 · 읽기 전용';
    } else if (!state.projectId && state.team.shared?.owners.length) {
      els.catDesc.textContent = '내 업무 ' + state.allSchedules.length + '건 · 팀원 공유 업무 ' + state.team.merged.schedules.length + '건';
    }
    els.scheduleSectionTitle.textContent = member ? '공유 일정' : '전체 스케줄';
    renderSchedules();
    return;
  }

  document.body.classList.remove('scope-all');
  const c = state.categories.find((x) => x.id === state.selectedCategoryId);
  if (!c) {
    els.emptyState.classList.remove('hidden');
    els.categoryView.classList.add('hidden');
    return;
  }
  els.emptyState.classList.add('hidden');
  els.categoryView.classList.remove('hidden');
  els.catTitle.textContent = c.name;
  els.catDesc.textContent = c.description || '';
  if (els.catHideToggle) els.catHideToggle.checked = !!c.hide_from_all_gantt;
  // 「전체 간트/리포트에서 숨기기」 토글은 팀 모드 (혹은 보관된 팀원) 가 있을
  // 때만 의미가 있으므로 단독 사용 시엔 토글 자체를 숨긴다.
  if (els.catHideToggleWrap) {
    els.catHideToggleWrap.classList.toggle('hidden', !!state.projectId || !teamOn());
  }
  els.scheduleSectionTitle.textContent = '스케줄';
  renderSchedules();
  renderDependencies();
  renderReports();
}

// Build an undirected graph where two schedules are connected iff there is any
// dependency edge (strong or weak) that links them — directly schedule↔schedule,
// or via a category endpoint that contains either of them.
function buildConnectedGraph() {
  const graph = new Map();
  const addEdge = (a, b) => {
    if (a === b) return;
    if (!graph.has(a)) graph.set(a, new Set());
    if (!graph.has(b)) graph.set(b, new Set());
    graph.get(a).add(b);
    graph.get(b).add(a);
  };
  const byCat = new Map();
  for (const s of state.allSchedules) {
    if (!byCat.has(s.category_id)) byCat.set(s.category_id, []);
    byCat.get(s.category_id).push(s.id);
  }
  const idsForRef = (type, id) => {
    if (type === 'schedule') return [id];
    return byCat.get(id) || [];
  };
  for (const d of state.dependencies) {
    const A = idsForRef(d.pred_type, d.pred_id);
    const B = idsForRef(d.succ_type, d.succ_id);
    for (const a of A) for (const b of B) addEdge(a, b);
  }
  return graph;
}

function transitivelyConnected(rootIds) {
  const graph = buildConnectedGraph();
  const visited = new Set(rootIds);
  const queue = [...rootIds];
  while (queue.length) {
    const id = queue.shift();
    const ns = graph.get(id);
    if (!ns) continue;
    for (const n of ns) {
      if (!visited.has(n)) {
        visited.add(n);
        queue.push(n);
      }
    }
  }
  return visited;
}

// Resolve which schedules to show given current scope/expand/query.
// Returns { schedules, baseIdSet } where baseIdSet contains the originally
// selected schedules (the "primary" rows; the rest are connected extras).
function effectiveSchedules() {
  let base;
  let baseIdSet;
  if (state.scope === 'all') {
    base = state.allSchedules.slice();
    // Team mode: append peer schedules. They keep numeric ids but carry an
    // `owner` field so renderers and lookups can distinguish them.
    if (teamOn() && state.team.merged.schedules.length > 0) {
      base = base.concat(state.team.merged.schedules);
    }
    if (state.memberCategory) {
      base = base.filter(s => s.owner === state.memberCategory.owner && s.category_id === state.memberCategory.id);
    }
    if (state.allOwner) {
      if (state.allOwner === '__self') {
        base = base.filter((s) => !s.owner);
      } else {
        base = base.filter((s) => s.owner === state.allOwner);
      }
    }
    // 「전체 간트/리포트에서 숨기기」: 검색·담당자 필터가 둘 다 없는 "모두 보기"
    // 상태에서만 hide_from_all_gantt = 1 인 카테고리의 스케줄을 가린다.
    // 본인 카테고리 + peer 카테고리 (snapshot 으로 받음) 모두 동일하게 적용.
    // 동일 플래그가 「전체 리포트」(renderAllReportsView) 의 필터에도 적용됨.
    // 단독 사용 (팀 모드 OFF + 보관 팀원 없음) 시엔 숨김 자체가 의미 없으므로
    // 필터를 적용하지 않는다.
    // 상태 필터는 "그 상태만 모아 보기"라, 카테고리 숨김으로 빠지면 안 된다.
    const noFilter =
      !state.scheduleQuery.trim() &&
      !state.allOwner &&
      !state.statusFilter &&
      teamOn();
    if (noFilter) {
      base = base.filter((s) => {
        const cat = findCategoryForSchedule(s);
        return !(cat && cat.hide_from_all_gantt);
      });
    }
    baseIdSet = new Set(base.map((s) => s.id));
  } else {
    base = state.schedules;
    baseIdSet = new Set(base.map((s) => s.id));
    if (state.expandConnected && base.length > 0) {
      const ids = transitivelyConnected(Array.from(baseIdSet));
      base = state.allSchedules.filter((s) => ids.has(s.id));
    }
  }
  const q = state.scheduleQuery.trim().toLowerCase();
  if (q) {
    // 제목 / 카테고리명 / 담당자 이름 중 하나라도 매치하면 노출.
    // 본인 스케줄은 s.owner 가 비어 있어 owner 매치로는 안 잡히지만, 검색어가
    // 본인 self.name 의 일부면 본인 스케줄을 함께 보여준다 (팀원 이름으로
    // 검색하는 것과 대칭).
    const selfNameLower = ((state.team.self && state.team.self.name) || '').toLowerCase();
    base = base.filter((s) => {
      if ((s.title || '').toLowerCase().includes(q)) return true;
      const cat = findCategoryForSchedule(s);
      if (cat && (cat.name || '').toLowerCase().includes(q)) return true;
      if ((s.owner || '').toLowerCase().includes(q)) return true;
      // 본인 스케줄 (owner 빈 값) + 검색어가 self.name 안에 포함 → 매치
      if (!s.owner && selfNameLower && selfNameLower.includes(q)) return true;
      return false;
    });
  }
  // 상태별 보기: 검색 결과 안에서도 그 상태만 남긴다. 완료 숨김은 간트
  // 렌더에서 따로 끄므로 여기서는 상태 일치만 본다.
  if (state.statusFilter) {
    base = base.filter((s) => s.status === state.statusFilter);
  }
  return { schedules: base, baseIdSet };
}

// Look up a category for a schedule, choosing the right pool based on whether
// the schedule belongs to a team peer or to the current user.
const categoryIndexes = new WeakMap();
function findCategoryForSchedule(s) {
  const rows=s.owner ? state.team.merged.categories : state.categories;
  if(!categoryIndexes.has(rows))categoryIndexes.set(rows,new Map(rows.map(c=>[scheduleKey(c),c])));
  return categoryIndexes.get(rows).get(depEndpointKey(s.owner,s.category_id));
}

// 「전체 간트/리포트에서 숨기기」 — 리포트가 noFilter 상태에서 숨겨져야 하는지
// 판정. rule B: 태깅된 모든 카테고리가 hide_from_all_gantt = 1 일 때만 true.
// 카테고리 미태깅 리포트는 false (= 노출). 본인 리포트는 state.categories,
// peer 리포트는 state.team.merged.categories 에서 canonical 플래그를 읽는다.
function reportFullyHidden(r) {
  const cats = r.categories || [];
  if (cats.length === 0) return false;
  for (const c of cats) {
    const canonical = r.owner
      ? state.team.merged.categories.find((x) => x.id === c.id && x.owner === r.owner)
      : state.categories.find((x) => x.id === c.id);
    const hide = canonical
      ? !!canonical.hide_from_all_gantt
      : !!c.hide_from_all_gantt;
    if (!hide) return false;
  }
  return true;
}

// Composite key uniquely identifies a schedule across own + team space. Own
// schedules use empty owner; team schedules carry the peer's display name.
function scheduleKey(s) { return `${s.owner || ''}:${s.id}`; }
function depEndpointKey(owner, id) { return `${owner || ''}:${id}`; }

// 스케줄 행에 "고아 리포트 점" 을 찍기 위한 인덱스. (scheduleKey → 연결된
// 리포트 배열). 본인 own + peer 리포트 모두 포함. 호출자가 매 렌더마다
// 다시 만들기엔 (보통 수십~수백 개) 비용이 가벼움.
function buildReportsByScheduleIndex() {
  const map = new Map();
  const push = (owner, schedId, r) => {
    const k = `${owner || ''}:${schedId}`;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(r);
  };
  for (const r of state.allReports || []) {
    for (const sch of r.schedules || []) push('', sch.id, r);
  }
  if (state.team && state.team.merged) {
    for (const r of state.team.merged.reports || []) {
      for (const sch of r.schedules || []) push(sch.owner || r.owner || '', sch.id, r);
    }
  }
  return map;
}

function filteredSchedules() {
  return effectiveSchedules().schedules;
}

function emptyScheduleMessage() {
  if (state.statusFilter) return '해당 상태의 스케줄이 없습니다.';
  if (state.scheduleQuery.trim()) return '검색 결과가 없습니다.';
  if (state.scope === 'all') return '아직 스케줄이 없습니다.';
  if (state.schedules.length === 0) {
    return '스케줄이 없습니다. "+ 스케줄 추가"로 만들어보세요.';
  }
  return '검색 결과가 없습니다.';
}

function renderSchedules() {
  $('#batch-tools').classList.toggle('hidden', !state.canWrite || (state.scope==='all' && !!state.memberCategory) || state.scheduleView==='gantt');
  $('#multi-select').checked=false;
  // Update visibility based on viewMode.
  if (els.ganttTodayBtn) {
    els.ganttTodayBtn.classList.toggle('hidden', state.scheduleView !== 'gantt');
  }
  if (state.scheduleView === 'gantt') {
    els.scheduleTable.classList.add('hidden');
    els.scheduleGantt.classList.remove('hidden');
    renderGantt();
    return;
  }
  els.scheduleTable.classList.remove('hidden');
  els.scheduleGantt.classList.add('hidden');

  els.scheduleRows.innerHTML = '';
  const { schedules: visible, baseIdSet } = effectiveSchedules();
  // 전체 간트(=리스트) 에서도 본인 항목 뒤에 자신의 이름을 표시한다.
  // 팀원 항목은 이미 teamOwnerSuffix(owner) 가 적용됨.
  const selfNameForList = (state.team.self && state.team.self.name) || '';
  const showOwnerForOwnList =
    state.scope === 'all' && teamOn() && !!selfNameForList;
  if (visible.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = state.scope === 'all' ? 10 : 9;
    td.className = 'muted';
    td.style.textAlign = 'center';
    td.style.padding = '20px';
    td.textContent = emptyScheduleMessage();
    tr.appendChild(td);
    els.scheduleRows.appendChild(tr);
    return;
  }
  for (const s of visible) {
    const isTeam = !!s.owner;
    const slack = s.slack_days || 0;
    const slackHtml = slack > 0
      ? `<span class="slack-pill">+${slack}일</span>`
      : `<span class="slack-pill zero">—</span>`;
    const planShifted = s.actual_start !== s.planned_start || s.actual_end !== s.planned_end;
    const days = daysBetweenInclusive(s.planned_start, s.planned_end);
    const cat = findCategoryForSchedule(s);
    const catBg = (cat && cat.color) || '#c9a55a';
    const catCell = `<td class="all-view-only"><span class="cat-tag" style="background:${catBg}; color:${inkOn(catBg)};">${escapeHtml(cat ? categoryLabel(cat) : '?')}</span></td>`;
    const isExtra = !isTeam && !baseIdSet.has(s.id);
    const tr = document.createElement('tr');
    if (isExtra) tr.style.opacity = '0.85';
    if (isTeam) tr.classList.add('team-readonly');
    const ownSuffixHtml = !isTeam && showOwnerForOwnList
      ? teamOwnerSuffix(selfNameForList)
      : '';
    const titleHtml = isTeam
      ? `${escapeHtml(s.title)}${teamOwnerSuffix(s.owner)}`
      : `${escapeHtml(s.title)}${ownSuffixHtml}${isExtra ? ' <span class="muted" title="연결된 항목">·연결</span>' : ''}`;
    const statusCell = isTeam
      ? `<td><span class="status-pill ${s.status}">${s.status}</span></td>`
      : `<td><span class="status-pill ${s.status}" data-action="cycle-status" data-id="${s.id}" role="button" title="클릭하여 다음 상태로 변경">${s.status}</span></td>`;
    const actionsCell = isTeam
      ? `<td class="actions"></td>`
      : `<td class="actions">
        <button class="btn" data-action="edit-schedule" data-id="${s.id}">편집</button>
        <button class="btn btn-danger" data-action="delete-schedule" data-id="${s.id}">삭제</button>
      </td>`;
    tr.innerHTML = `
      <td>${!isTeam&&state.canWrite ? `<input class="batch-id" type="checkbox" aria-label="일정 선택" value="${s.id}" data-version="${s.history_version??''}">` : ''}${titleHtml}${s.performed_start
        ? '<small class="performed-range">실제 ' + escapeHtml(s.performed_start) + ' – ' +
          escapeHtml(s.performed_end || '진행 중') + '</small>' : ''}</td>
      ${catCell}
      <td>${s.planned_start}</td>
      <td>${s.planned_end}</td>
      <td>${days != null ? `${days}일` : ''}</td>
      <td>${planShifted ? `<b>${s.actual_start}</b>` : s.actual_start || ''}</td>
      <td>${planShifted ? `<b>${s.actual_end}</b>` : s.actual_end || ''}</td>
      <td>${slackHtml}</td>
      ${statusCell}
      ${actionsCell}
    `;
    if (isTeam) {
      const detail = document.createElement('button');
      detail.className = 'btn';
      detail.textContent = '상세';
      detail.onclick = () => openScheduleModal(s, { readOnly: true });
      tr.querySelector('.actions').append(detail);
    }
    els.scheduleRows.appendChild(tr);
  }
}

// Status cycle: 사용자 지정 순서. 한 번 클릭하면 다음으로 진행.
const STATUS_CYCLE = ['in_progress', 'pending', 'blocked', 'done', 'not_started'];
function nextStatusOf(s) {
  const idx = STATUS_CYCLE.indexOf(s);
  if (idx === -1) return STATUS_CYCLE[0];
  return STATUS_CYCLE[(idx + 1) % STATUS_CYCLE.length];
}
