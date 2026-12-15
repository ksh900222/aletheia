// A selection, a fresh roster and a final confirmation are required for both operations.
(() => {
  const modal = $('#record-modal'),
    selector = $('#record-project'),
    submit = $('#record-submit');
  const summary = $('#record-summary'),
    people = $('#record-people'),
    hint = $('#record-hint'),
    retry = $('#record-retry');
  const close = $('#record-close'),
    legacy = $('#legacy-archive');
  let mode,
    preview,
    generation = 0,
    busy = false;
  const endpoint = '/api/work/projects/';
  const statuses = {
    online: '보관 승인 완료',
    consent: '상대방의 회사 보관 승인 필요',
    changed: '자료 변경 · 재승인 필요',
    withdrawn: '공유 종료',
    disconnected: '기기 연결 해제',
    offline: '응답 없음 · 앱 버전과 연결 확인',
    missing: '현황 수신 미설정',
    frozen: '동결 당시 기록',
  };
  async function request(url, body, zip = false) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      const blocked = error.members
        ?.filter((m) => m.state !== 'online')
        .map((m) => m.alias + ' · ' + statuses[m.state]);
      throw Error([error.error || '요청에 실패했습니다.', ...(blocked || [])].join(' '));
    }
    return zip ? res.blob() : res.json();
  }
  function reset() {
    generation++;
    preview = null;
    submit.disabled = true;
    retry.disabled = true;
    people.replaceChildren();
    $('#record-missing').replaceChildren();
    hint.textContent = '';
    return generation;
  }
  async function inspect() {
    const seq = reset();
    if (!selector.value) {
      summary.textContent = '프로젝트를 선택하세요.';
      return;
    }
    summary.textContent = '팀원의 공유 일정을 확인하고 있습니다…';
    try {
      const result = await request(endpoint + 'check-record', { id: Number(selector.value), mode });
      if (seq !== generation) return;
      preview = result;
      const format = $('#record-format');
      format.disabled = !!result.legacy;
      if (result.legacy) format.value = 'zip';
      if (mode === 'archive')
        submit.textContent = format.value === 'db' ? '회사 DB 다운로드' : 'ZIP 다운로드';
      if (result.missing?.length) {
        const { originals } = await import('/planner/originals.js');
        if (seq !== generation) return;
        originals($('#record-missing'), result.id, result.missing, inspect);
      }
      const { teamSize: total, connected } = result;
      summary.textContent = result.frozenAt
        ? '동결된 기록 · 팀원 ' + total + '명'
        : total
          ? '팀원 보관 준비 ' + connected + ' / ' + total
          : '나만 있는 프로젝트';
      for (const m of result.members) {
        const li = document.createElement('li');
        li.textContent =
          m.alias +
          (m.id ? ' #' + m.id : '') +
          ' · ' +
          statuses[m.state] +
          (m.state === 'online'
            ? ' · ' +
              m.project +
              ' · 일정 ' +
              m.schedules +
              ' · 리포트 ' +
              m.reports +
              ' · 첨부 ' +
              m.attachments
            : '');
        if (!['online', 'frozen'].includes(m.state)) li.className = 'record-blocked';
        people.append(li);
      }
      hint.textContent = result.frozenAt
        ? result.legacy
          ? '이전 동결본은 팀원 원본이 없어 열람용 ZIP만 지원합니다.'
          : '이미 저장된 동결 기록을 내려받습니다.'
        : !result.ready
          ? '각 팀원이 최신 앱의 프로젝트 → 내 현황 공유하기에서 담당 기기에 회사 보관을 승인해야 합니다. 현황 수신과 첨부 원본도 확인하세요.'
          : total
            ? '실행 직전에 연결을 다시 확인합니다.'
            : '이 프로젝트에 등록된 팀원이 없습니다. 내 자료만 포함됩니다.';
      submit.disabled = !result.ready;
    } catch (e) {
      if (seq === generation) summary.textContent = e.message;
    } finally {
      if (seq === generation) retry.disabled = false;
    }
  }
  async function open(kind) {
    if (busy || !state.isOwner) return;
    mode = kind;
    const freezing = mode === 'freeze';
    const seq = reset();
    $('#open-company').classList.toggle('hidden', freezing);
    $('#record-type').classList.toggle('hidden', freezing);
    $('#record-format').value = 'db';
    $('#record-format').disabled = false;
    $('#record-title').textContent = freezing ? '프로젝트 동결' : '프로젝트 데이터 보관';
    $('#record-description').textContent = freezing
      ? '참여자 전체 기록을 회사 DB 파일 하나로 내려받고 이 PC에서 읽기 전용으로 고정합니다. 되돌릴 수 없습니다. 다른 프로젝트와 상대방의 원본은 계속 편집할 수 있습니다. 기존 공유는 중지할 때까지 유지됩니다.'
      : '편집 상태를 유지하며 승인된 전체 기록을 내려받습니다. DB는 위의 회사 DB 열기에서, ZIP은 압축을 풀고 index.html에서 확인하세요.';
    submit.textContent = freezing ? '동결 및 DB 저장' : '회사 DB 다운로드';
    legacy.classList.toggle('hidden', freezing || !(state.legacyTeam || state.archivedPeers.length));
    selector.replaceChildren(new Option('프로젝트 선택', ''));
    summary.textContent = '프로젝트 목록 확인 중…';
    modal.classList.remove('hidden');
    try {
      const { projects } = await api('GET', endpoint);
      if (seq !== generation) return;
      for (const p of projects) {
        const option = new Option(p.name + (p.frozenAt ? ' · 동결' : ''), String(p.id));
        option.disabled = freezing && !!p.frozenAt;
        selector.add(option);
        if (!option.disabled && p.id === state.projectId) selector.value = option.value;
      }
      if (!projects.some((p) => !freezing || !p.frozenAt)) {
        summary.textContent = '대상 프로젝트가 없습니다. 프로젝트 메뉴에서 먼저 만들어 주세요.';
        return;
      }
      selector.focus();
      await inspect();
    } catch (e) {
      if (seq === generation) summary.textContent = e.message;
    }
  }
  function dismiss() {
    if (busy) return;
    reset();
    modal.classList.add('hidden');
  }
  archiveEls.openBtn.onclick = () => open('archive');
  archiveEls.freezeBtn.onclick = () => open('freeze');
  legacy.onclick = () => {
    dismiss();
    openArchiveModal();
  };
  close.onclick = dismiss;
  modal.onclick = (e) => {
    if (e.target === modal) dismiss();
  };
  modal.onkeydown = (e) => {
    if (e.key === 'Escape') dismiss();
  };
  $('#record-format').onchange = () => {
    submit.textContent = $('#record-format').value === 'db' ? '회사 DB 다운로드' : 'ZIP 다운로드';
  };
  selector.onchange = inspect;
  retry.onclick = inspect;
  submit.onclick = async () => {
    if (!preview?.ready || busy || Number(selector.value) !== preview.id) return;
    const { id, token, name, teamSize } = preview;
    const freezing = mode === 'freeze';
    const format = freezing ? 'db' : $('#record-format').value;
    const action = freezing
      ? '회사 DB를 저장하고 이 PC에서 동결할까요? 동결 후 해제할 수 없습니다.'
      : '승인한 전체 기록과 첨부 원본을 내려받을까요?';
    if (
      !confirm(
        '「' + name + '」 · ' + (teamSize ? '팀원 ' + teamSize + '명' : '나만 포함') + '\n' + action
      )
    )
      return;
    busy = true;
    for (const el of [selector, submit, retry, close, legacy]) el.disabled = true;
    summary.textContent = '참여자 기록과 첨부 원본을 가져와 검사 중입니다. 창을 열어 두세요.';
    try {
      const blob = await request(
        freezing ? '/api/admin/freeze' : endpoint + 'archive',
        { id, token, format },
        true
      );
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'Aletheia-' + name.replace(/[^\p{L}\p{N} ._-]/gu, '_') + '-' + id + '.' + format;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      modal.classList.add('hidden');
      if (freezing) {
        localStorage.setItem('home-project', String(id));
        setTimeout(() => location.assign(location.pathname), 400);
      }
    } catch (e) {
      reset();
      summary.textContent = e.message;
      hint.textContent = '다시 확인한 뒤 진행하세요.';
    } finally {
      busy = false;
      for (const el of [selector, retry, close, legacy]) el.disabled = false;
    }
  };
})();
