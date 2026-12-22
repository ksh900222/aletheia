'use strict';

// One foreground page per origin. Only opaque event IDs and display times survive navigation.
(() => {
  if (window.top !== window || location.protocol === 'file:') return;
  const ownerKey = 'aletheia.ep.alert.page';
  const seenKey = 'aletheia.ep.alert.times';
  const token = Math.random().toString(36).slice(2);
  const cards = new Map();
  const minute = 60000;
  const urgentLead = 2;
  const afterStart = 5 * minute;
  const earlyDuration = 12000;
  let memory = {},
    timer,
    controller,
    host,
    stack;

  function get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  function put(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {}
  }
  function readTimes() {
    try {
      const value = JSON.parse(get(seenKey));
      return value && typeof value === 'object' && !Array.isArray(value) ? value : memory;
    } catch {
      return memory;
    }
  }
  function save(entries) {
    memory = entries;
    put(seenKey, JSON.stringify(entries));
  }
  function active() {
    const owner = get(ownerKey);
    return !document.hidden && (!owner || owner === token);
  }
  function layer() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'ep-reminders';
    const shadow = host.attachShadow({ mode: 'open' });
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/ep-reminders.css';
    stack = document.createElement('div');
    stack.className = 'stack';
    stack.setAttribute('aria-live', 'polite');
    stack.hidden = true;
    const list = stack;
    css.onload = () => {
      list.hidden = false;
    };
    shadow.append(css, stack);
    // Top layer keeps reminders above report editors and dialogs without stealing focus.
    if (host.showPopover) host.popover = 'manual';
    document.body.append(host);
    host.showPopover?.();
  }
  function remove(key) {
    const card = cards.get(key);
    if (!card) return;
    clearTimeout(card.timer);
    card.node.remove();
    cards.delete(key);
    if (!cards.size) {
      host.remove();
      host = stack = null;
    }
  }
  function show(key, event, urgent, until, now) {
    const minutes = Math.ceil((event.at - now) / minute);
    const label =
      minutes > 0
        ? '회의 시작 ' + minutes + '분 전'
        : minutes === 0
          ? '회의 시작'
          : '회의 시작 ' + -minutes + '분 경과';
    const existing = cards.get(key);
    if (existing) {
      const when = existing.node.querySelector('.when');
      if (when.textContent !== label) when.textContent = label;
      return;
    }
    layer();
    const node = document.createElement('div');
    node.className = urgent ? 'notice urgent' : 'notice';
    node.setAttribute('role', urgent ? 'alert' : 'status');
    node.innerHTML = `
<div class="shine"></div>
<div class="summary"><span class="bell"><svg viewBox="0 0 24 24"><path d="M18 9a6 6 0 0 0-12 0c0 5-2 6-2 8h16c0-2-2-3-2-8ZM10 20q2 2.5 4 0M12 2v1M3.4 4.5l-1.6 3M20.6 4.5l1.6 3"/></svg></span><strong class="when"></strong>
<button type="button" aria-label="알림 닫기"><svg viewBox="0 0 24 24"><path d="M5 5l14 14M5 19 19 5"/></svg></button></div>
<h3></h3>
<div class="details">
<span><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></svg></span>
<span><svg viewBox="0 0 24 24"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="2.7"/></svg></span>
</div><div class="bar"></div>`;
    node.querySelector('.when').textContent = label;
    node.querySelector('h3').textContent = event.title || '제목 없는 일정';
    const [time, place] = node.querySelectorAll('.details span');
    time.append(event.start + (event.end ? '–' + event.end : ''));
    place.append(event.place?.trim() || '장소 미등록');
    node.querySelector('button').onclick = () => {
      const seen = readTimes();
      seen[key] = 0;
      save(seen);
      remove(key);
    };
    const duration = urgent ? urgentLead * minute + afterStart : earlyDuration;
    node.style.setProperty('--lifetime', duration + 'ms');
    node.style.setProperty('--delay', Math.min(0, until - now - duration) + 'ms');
    stack.append(node);
    cards.set(key, { node, timer: setTimeout(() => remove(key), until - now) });
  }
  function render(events) {
    const now = Date.now(),
      seen = readTimes(),
      live = new Set();
    let changed = false;
    for (const key of Object.keys(seen)) {
      if (Number(key.split(':')[0]) + afterStart <= now) {
        delete seen[key];
        changed = true;
      }
    }
    for (const event of events) {
      const remaining = event.at - now;
      const urgent = remaining <= urgentLead * minute && remaining > -afterStart;
      if (!urgent && Math.ceil(remaining / minute) !== 10) continue;
      // Keep one dismissal key across every minute of the urgent window.
      const key = event.at + ':' + event.id + ':' + (urgent ? urgentLead : 10);
      if (seen[key] === 0) continue;
      const until = urgent ? event.at + afterStart : (seen[key] ?? now + earlyDuration);
      if (seen[key] !== until) {
        seen[key] = until;
        changed = true;
      }
      if (until <= now) continue;
      live.add(key);
      show(key, event, urgent, until, now);
    }
    for (const key of cards.keys()) if (!live.has(key)) remove(key);
    if (changed) save(seen);
  }
  function stop() {
    clearTimeout(timer);
    controller?.abort();
    controller = null;
    for (const key of cards.keys()) remove(key);
  }
  async function refresh() {
    clearTimeout(timer);
    if (!active()) return stop();
    controller?.abort();
    const request = new AbortController();
    controller = request;
    const timeout = setTimeout(() => request.abort(), 8000);
    try {
      const res = await fetch('/api/ep/reminders', { cache: 'no-store', signal: request.signal });
      if (controller !== request || !active()) return;
      if (res.status === 401 || res.status === 403) return stop();
      if (res.ok) {
        const events = await res.json();
        if (controller === request && active()) render(events);
      }
    } catch {
      // A transient local server restart shouldn't interrupt editing.
    } finally {
      clearTimeout(timeout);
      if (controller === request && active()) {
        timer = setTimeout(refresh, 30000 - (Date.now() % 30000) + 60);
      }
    }
  }
  function release() {
    stop();
    if (get(ownerKey) === token) put(ownerKey, '');
  }
  function activate() {
    if (document.hidden) return release();
    put(ownerKey, token);
    refresh();
  }
  window.addEventListener('storage', (e) => {
    if (e.key === ownerKey) {
      if (!document.hidden && !get(ownerKey)) activate();
      else if (!active()) stop();
    }
    if (e.key === seenKey && cards.size) {
      const seen = readTimes();
      for (const key of cards.keys()) if (!seen[key]) remove(key);
    }
  });
  document.addEventListener('visibilitychange', activate);
  window.addEventListener('pagehide', release);
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) activate();
  });
  window.addEventListener('focus', activate);
  window.addEventListener('ep-source-changed', refresh);
  activate();
})();
