// Drafts stay on this browser. Database restores rotate the scope, and a
// different project or a LAN viewer must never inherit the current editor.
const reportDrafts = (() => {
  const panel = $('#report-drafts');
  const status = $('#report-draft-status');
  const keep = $('#report-draft-keep');
  let database, active;
  function openStore() {
    if (!database) database = new Promise((resolve, reject) => {
      const request = indexedDB.open('aletheia-report-drafts', 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('drafts', { keyPath: 'id' });
        store.createIndex('scope', 'scope');
        request.result.createObjectStore('files');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return database;
  }

  async function access(mode, run) {
    const db = await openStore();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['drafts', 'files'], mode);
      const result = run(tx.objectStore('drafts'), tx.objectStore('files'));
      tx.oncomplete = () => resolve(result?.result);
      tx.onabort = () => reject(tx.error);
    });
  }
  const unique = () => Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
  function remove(row) {
    // Another tab may be editing this same draft. Never erase its newer copy.
    return access('readwrite', (store, files) => {
      const read = store.get(row.id);
      read.onsuccess = () => {
        if (row.revision && read.result?.revision !== row.revision) return;
        store.delete(row.id);
        files.delete(row.id);
      };
    });
  }
  function load(scope) {
    return access('readonly', (store, files) => {
      const read = store.index('scope').getAll(scope);
      read.onsuccess = () => {
        for (const row of read.result) {
          const pending = files.get(row.id);
          pending.onsuccess = () => { row.files = pending.result || []; };
        }
      };
      return read;
    });
  }
  function failure(session) {
    if (active !== session) return;
    status.textContent = '임시 저장 실패 · 닫기 전에 직접 저장하세요.';
    keep.classList.add('hidden');
  }

  async function save() {
    const session = active;
    if (!session) return false;
    const sequence = ++session.sequence;
    const dirty = isReportModalDirty();
    keep.classList.toggle('hidden', !dirty);
    status.textContent = dirty ? '임시 저장 중…' : '';
    const row = {
      id: session.id, scope: session.scope, revision: unique(), time: Date.now(),
      base: state.reportModalSnapshot, form: snapshotReportForm(),
    };
    const pending = state.pendingAttachments.slice();
    // Avoid copying large blobs on every keystroke. The metadata and
    // changed file list are committed in one transaction.
    const updateFiles = !session.files || session.files.length !== pending.length ||
      pending.some((item, i) => item !== session.files[i]);
    if (updateFiles || !dirty) session.files = null;
    try {
      if (dirty) {
        await access('readwrite', (store, files) => {
          store.put(row);
          if (updateFiles) files.put(pending, session.id);
        });
      } else {
        await remove(session);
      }
      if (active !== session || sequence !== session.sequence) return false;
      if (dirty) session.files = pending;
      if (session.source) {
        await remove(session.source);
        session.source = null;
      }
      if (active !== session || sequence !== session.sequence) return false;
      status.textContent = dirty ? '이 브라우저에 임시 저장됨' : '';
      return dirty;
    } catch {
      if (sequence === session.sequence) failure(session);
      return false;
    }
  }

  function finish(preserve = false) {
    const session = active;
    active = null;
    panel.replaceChildren();
    status.textContent = '';
    keep.classList.add('hidden');
    if (!session || preserve) return;
    const failed = () => showToast('브라우저에 임시 저장본이 남아 있을 수 있습니다.', 'info');
    remove(session).catch(failed);
    if (session.source) remove(session.source).catch(failed);
  }

  function show(session, row) {
    const box = document.createElement('div');
    box.className = 'report-draft';
    const title = document.createElement('span');
    title.textContent = '임시 저장 · ' + new Date(row.time).toLocaleString('ko-KR') +
      (row.files.length ? ' · 첨부 대기 ' + row.files.length + '개' : '');
    box.append(title);
    const button = (label, click) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'btn';
      el.textContent = label;
      el.addEventListener('click', click);
      box.append(el);
    };
    const tags = row.form.categoryIds ? row.form.categoryIds.split(',').map(Number) : [];
    const safe = row.scope === session.scope &&
      JSON.stringify(row.base) === JSON.stringify(state.reportModalSnapshot) &&
      tags.every(id => state.categories.some(c => c.id === id && !c.frozen));
    if (safe) button('이어서 작성', () => {
      if (isReportModalDirty()) {
        showToast('지금 작성 중인 내용을 먼저 저장하거나 임시 저장 후 닫아 주세요.', 'info');
        return;
      }
      const form = row.form;
      els.reportForm.body.value = form.body;
      $('#report-entries').querySelectorAll('textarea').forEach((el, i) => el.value = form.entries[i].text);
      els.reportForm.report_date.value = form.report_date;
      els.reportExcludeFromTeam.checked = form.excludeFromTeam;
      renderReportCategoryChecks(tags);
      state.pendingAttachments = row.files;
      renderAttachmentList(state.savedAttachments);
      fitReportEntries();
      session.source = row;
      box.remove();
      save();
    });
    const preview = document.createElement('textarea');
    preview.readOnly = true;
    preview.rows = 5;
    preview.setAttribute('aria-label', '임시 저장 내용');
    preview.value = [...row.form.entries.map(e => e.text), row.form.body].filter(Boolean).join('\n\n');
    preview.hidden = safe;
    if (!safe) title.append(' · 원본이 달라졌습니다. 필요한 내용만 복사하세요.');
    button(safe ? '내용 보기' : '내용 접기', event => {
      preview.hidden = !preview.hidden;
      event.currentTarget.textContent = preview.hidden ? '내용 보기' : '내용 접기';
    });
    button('삭제', async () => {
      if (!confirm('이 임시 저장본과 대기 중인 첨부를 삭제할까요?')) return;
      try { await remove(row); box.remove(); } catch { failure(session); }
    });
    box.append(preview);
    for (const item of row.files) {
      button(item.display_name, () => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(item.file);
        a.download = item.display_name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      });
    }
    panel.append(box);
  }

  function scope(key) {
    return JSON.stringify([state.draftScope, state.projectId || 0, key]);
  }
  function begin(report, context) {
    finish(true);
    if (!state.draftScope || !state.canWrite || state.reportFrozen) return;
    const fresh = context ? ['day', context.schedule.id, context.date] :
      ['new', state.selectedCategoryId || 0];
    const session = active = {
      id: unique(), sequence: 0, scope: scope(report ? ['report', report.id] : fresh),
    };
    const keys = [session.scope];
    if (report && context) keys.push(scope(fresh));
    for (const key of keys) {
      load(key).then(rows => {
        if (active !== session) return;
        for (const row of rows.sort((a, b) => b.time - a.time)) show(session, row);
      }).catch(() => failure(session));
    }
  }

  // Once a new report is committed, recover outstanding files under its
  // permanent ID, without replaying the already saved body.
  function committed(report) {
    if (!active) return;
    active.scope = scope(['report', report.id]);
    save();
  }
  els.reportForm.addEventListener('input', e => {
    if (e.target !== els.attachmentFileInput) save();
  });
  keep.addEventListener('click', async () => {
    if (await save()) closeReportModal({ preserveDraft: true });
  });
  return { begin, save, finish, committed };
})();
