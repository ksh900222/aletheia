const { diffDays } = require('../engine/scheduler');
const isDate = require('../isoDate');
function add(date, n) {
  const d = new Date(Date.parse(date) + n * 86400000);
  if (!(d.getUTCFullYear() >= 1 && d.getUTCFullYear() <= 9999)) throw Error('날짜 범위 초과');
  return d.toISOString().slice(0, 10);
}
function solve(tasks, edges, profiles, holidays = [], offset = 0) {
  if (!Number.isInteger(offset) || Math.abs(offset) > 3650) throw Error('이동 일수를 확인하세요.');
  const holiday = new Set(holidays),
    people = new Map(profiles.map((p) => [p.name, p]));
  const list = tasks.map((t) => ({ ...t, incoming: [], outgoing: [], degree: 0 }));
  const index = new Map(list.map((t) => [t.id, t]));
  for (const e of edges) {
    if (e.link_type !== 'strong' || e.on_delay !== 'auto_shift') continue;
    if (e.pred_type !== 'schedule' || e.succ_type !== 'schedule')
      throw Error('기존 카테고리 연결을 개별 일정 연결로 전환한 뒤 계산하세요.');
    const a = index.get(e.pred_id),
      b = index.get(e.succ_id);
    if (!a || !b) continue;
    b.incoming.push(e);
    a.outgoing.push(e);
    b.degree++;
  }
  const ordered = list.filter((t) => t.degree === 0);
  for (const t of ordered)
    for (const e of t.outgoing) {
      const next = index.get(e.succ_id);
      if (!--next.degree) ordered.push(next);
    }
  if (list.length !== ordered.length) throw Error('순환 관계를 확인해주세요.');
  let budget = 2000000;
  function work(t, date) {
    if (--budget < 0) throw Error('계산 범위가 너무 큽니다. 기간과 근무일을 확인하세요.');
    return !holiday.has(date) && !t.leave.has(date) && t.days.includes(new Date(date).getUTCDay());
  }
  function seek(t, d, step) {
    while (!work(t, d)) d = add(d, step);
    return d;
  }
  function span(t, date, step) {
    let d = seek(t, date, step);
    for (let j = 1; j < t.duration; j++) d = seek(t, add(d, step), step);
    return d;
  }
  const usage = new Map();
  let finish = '';
  for (const t of ordered) {
    const profile = people.get(t.person);
    t.days = profile?.days || [1, 2, 3, 4, 5];
    t.leave = new Set(profile?.leave);
    t.capacity = profile?.capacity || 8;
    if (!t.days.length || !isDate(t.planned_start) || !isDate(t.planned_end))
      throw Error('근무일과 계획일을 확인하세요.');
    t.fixed = t.status === 'done' || !!t.performed_end;
    if (t.fixed) {
      t.start = t.actual_start || t.planned_start;
      t.end = t.actual_end || t.planned_end;
      continue;
    }
    let start = add(t.planned_start, offset),
      endMin = '';
    if (!t.hours && !t.milestone) {
      const count = diffDays(t.planned_start, t.planned_end) + 1;
      if (count > 3650) throw Error('10년 이상 일정은 예상 시간을 입력하세요.');
      let units = 0;
      for (let n = 0; n < count; n++) if (work(t, add(t.planned_start, n))) units++;
      t.hours = Math.max(1, units) * t.capacity;
    }
    if (t.milestone) t.hours = 0;
    t.duration = Math.max(1, Math.ceil(t.hours / t.capacity));
    for (const e of t.incoming) {
      const p = index.get(e.pred_id);
      const d = add(e.relation === 'SS' ? p.start : p.end, e.lag_days + (e.relation === 'FS' ? 1 : 0));
      if (e.relation === 'FF') {
        if (d > endMin) endMin = d;
      } else if (d > start) start = d;
    }
    t.start = seek(t, start, 1);
    t.end = span(t, t.start, 1);
    if (t.end < endMin) {
      t.end = seek(t, endMin, 1);
      t.start = span(t, t.end, -1);
    }
    if (t.end > finish) finish = t.end;
    let remaining = t.hours;
    for (let date = t.start; remaining > 0; date = seek(t, add(date, 1), 1)) {
      const key = JSON.stringify([t.person, date]);
      if (!usage.has(key))
        usage.set(key, { person: t.person, date, hours: 0, capacity: t.capacity, jobs: [] });
      const bucket = usage.get(key),
        hours = Math.min(t.capacity, remaining);
      bucket.hours += hours;
      bucket.jobs.push(t.title);
      remaining -= hours;
      if (!remaining) break;
    }
  }
  // Backward CPM pass. SS bounds the latest start; FS and FF bound the
  // latest finish. Lag is always measured in calendar days, as in the Gantt.
  for (const t of [...ordered].reverse()) {
    if (t.fixed) continue;
    let endLimit = finish,
      startLimit = finish;
    for (const e of t.outgoing) {
      const s = index.get(e.succ_id);
      if (s.fixed) continue;
      const d = add(
        e.relation === 'FF' ? s.lateEnd : s.lateStart,
        -e.lag_days - (e.relation === 'FS' ? 1 : 0)
      );
      if (e.relation === 'SS') {
        if (d < startLimit) startLimit = d;
      } else if (d < endLimit) endLimit = d;
    }
    const byEnd = span(t, endLimit, -1);
    t.lateStart = seek(t, byEnd < startLimit ? byEnd : startLimit, -1);
    t.lateEnd = span(t, t.lateStart, 1);
    t.float = diffDays(t.start, t.lateStart);
  }
  const jobs = ordered
    .filter((t) => !t.fixed)
    .map((t) => ({
      id: t.id,
      title: t.title,
      person: t.person,
      hours: t.hours,
      start: t.start,
      end: t.end,
      float: t.float,
      target: t.target,
      milestone: t.milestone,
      late: t.target ? diffDays(t.target, t.end) : null,
      history_version: t.history_version,
      changed: t.start !== t.planned_start || t.end !== t.planned_end,
    }));
  return {
    finish,
    jobs,
    overloads: [...usage.values()]
      .filter((u) => u.hours > u.capacity)
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
}
module.exports = { solve, add };
