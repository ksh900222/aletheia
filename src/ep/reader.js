'use strict';
const fs = require('node:fs');
const Database = require('better-sqlite3');
const required = {
  current_records: 'id day kind start_at end_at title place all_day minutes',
  daily_inputs: 'day kind start_at end_at retired_at',
  daily_summary:
    'day work_status work_missing_since work_hours work_minutes attendance tap_count taps events',
  imports: 'last_sync',
};

function open(file, fn) {
  if (!fs.statSync(file).isFile()) throw Error('file');
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 800 });
  try {
    db.pragma('trusted_schema = OFF');
    db.pragma('query_only = ON');
    return db.transaction(() => {
      const type = db.prepare('SELECT type FROM sqlite_schema WHERE name=?').pluck();
      for (const [name, columns] of Object.entries(required)) {
        if (type.get(name) !== (name === 'imports' ? 'table' : 'view')) throw Error('schema');
        const names = new Set(db.pragma('table_info(' + name + ')').map((c) => c.name));
        if (columns.split(' ').some((c) => !names.has(c))) throw Error('schema');
      }
      return fn(db);
    })();
  } finally {
    db.close();
  }
}
function message(e) {
  if (['ENOENT', 'ENOTDIR'].includes(e.code)) return 'EP DB 파일을 찾을 수 없습니다.';
  if (['EACCES', 'EPERM', 'SQLITE_CANTOPEN', 'SQLITE_PERM', 'SQLITE_READONLY'].includes(e.code))
    return 'EP DB 파일과 폴더의 읽기 권한을 확인하세요.';
  if (e.code === 'SQLITE_BUSY' || e.code === 'SQLITE_LOCKED')
    return 'EP DB 사용 중입니다. 잠시 후 다시 시도하세요.';
  return 'EP Personal SQLite DB 형식과 필수 뷰·열을 확인하세요.';
}
function validMonth(value) {
  return typeof value === 'string' && /^(?:19|20|21)\d{2}-(0[1-9]|1[0-2])$/.test(value);
}
function kst(at) {
  const date = Date.parse(at.replace(' ', 'T'));
  return new Date(date + 9 * 3600000).toISOString();
}
function interval(row) {
  const end = kst(row.end_at);
  return [
    kst(row.start_at).slice(11, 16),
    end.slice(0, 10) > row.day ? '24:00' : end.slice(11, 16),
  ];
}
function seconds(time) {
  const [h, m, s] = time.split(':').map(Number);
  return h * 3600 + m * 60 + s;
}
function attendance(times) {
  const taps = [...new Set(times)].sort();
  const outings = [];
  let away = 0;
  for (let i = 1; i + 1 < taps.length; i += 2) {
    const duration = seconds(taps[i + 1]) - seconds(taps[i]);
    away += duration;
    outings.push({ start: taps[i], end: taps[i + 1], duration });
  }
  const span =
    taps.length && taps.length % 2 === 0 ? seconds(taps.at(-1)) - seconds(taps[0]) : null;
  return { taps, outings, away, span, net: span === null ? null : span - away };
}

// Return only a known status, never the original HR text or its notes.
function sharedAttendance(title) {
  if (typeof title !== 'string') return;
  const label = title.trim().replace(/^(오전|오후|국내|해외|재택|정상)\s+/, '$1');
  const type = label.match(/^[가-힣]+/)?.[0];
  if (/^(근무|정상근무|재택근무|외근|교육|주말|휴일|공휴일|휴무|대체휴무)$/.test(type)) return type;
  if (/^(휴가|연차|반차|반반차|오전반차|오후반차|출장)$/.test(type)) return type;
  if (/^(국내|해외|장기|단기)출장$/.test(type)) return '출장';
  if (/^(연차휴가|특별휴가|경조휴가|공가|병가|보상휴가|정기휴가|대체휴가|출산휴가)$/.test(type))
    return '휴가';
}

function read(db, month, privateView) {
  if (!validMonth(month)) throw Error('month');
  const start = month + '-01';
  const end = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 1)).toISOString().slice(0, 10);
  const days = new Map();
  function day(key) {
    if (!days.has(key)) days.set(key, { day: key, work: [], minutes: null, events: [] });
    return days.get(key);
  }
  const totals = { registeredDays: 0, minutes: 0 };
  let latest;
  if (privateView) {
    const summary = db
      .prepare(
        `SELECT day,work_status,work_missing_since,work_hours,work_minutes,attendance
      FROM daily_summary WHERE day>=? AND day<? ORDER BY day`
      )
      .all(start, end);
    for (const row of summary) {
      const d = day(row.day);
      d.attendance = row.attendance;
      d.lastKnown = row.work_status === 'last_known';
      d.missingSince = row.work_missing_since;
      d.work = row.work_hours ? row.work_hours.split(', ') : [];
      d.minutes = row.work_minutes;
      d.taps = [];
    }
    latest = db.prepare('SELECT MAX(last_sync) FROM imports').pluck().get();
    Object.assign(totals, { confirmedDays: 0, span: 0, net: 0 });
  }
  // Shared views exclude gates, retired records and the private daily summary.
  const kinds = privateView ? "('event','gate')" : "('event','work','attendance')";
  const rows = db.prepare(`SELECT day,kind,start_at,end_at,title,place,all_day,minutes
    FROM current_records WHERE day>=? AND day<? AND kind IN ${kinds} ORDER BY day,start_at,id`);
  for (const row of rows.iterate(start, end)) {
    if (row.kind === 'attendance') {
      const status = sharedAttendance(row.title);
      if (status) day(row.day).attendance = status;
      continue;
    }
    const d = day(row.day);
    if (row.kind === 'gate') d.taps.push(kst(row.start_at).slice(11, 19));
    else if (row.kind === 'work') {
      d.work.push(interval(row).join('~'));
      d.minutes += row.minutes;
    } else {
      const [start, end] = row.all_day ? [null, null] : interval(row);
      d.events.push({ start, end, title: row.title, place: row.place });
    }
  }
  for (const d of days.values()) {
    if (d.minutes !== null && !d.lastKnown) {
      totals.minutes += d.minutes;
      totals.registeredDays++;
    }
    if (privateView) {
      Object.assign(d, attendance(d.taps || []));
      if (d.span !== null) {
        totals.confirmedDays++;
        totals.span += d.span;
        totals.net += d.net;
      }
    }
  }
  return { month, days: [...days.values()], totals, ...(privateView ? { latest } : {}) };
}
module.exports = { open, message, validMonth, attendance, read };
