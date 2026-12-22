'use strict';
const { createHash } = require('node:crypto');
const cache = require('./cache');

const minute = 60000;
const afterStart = 5 * minute;
const korea = (at) => new Date(at + 9 * 60 * minute).toISOString().slice(0, 10);

// EP splits events at Korean midnight. A continuation isn't a second meeting.
function upcoming(now, readMonth) {
  // The alert can still be live after midnight, including on the first of a month.
  const first = korea(now - afterStart);
  const last = korea(now + 12 * minute);
  const days = new Map();
  for (const month of new Set([first.slice(0, 7), last.slice(0, 7)])) {
    for (const day of readMonth(month)?.days || []) {
      if (day.day === first || day.day === last) days.set(day.day, day.events || []);
    }
  }
  const result = [];
  for (const [date, events] of days) {
    for (const event of events) {
      const { start, end, title, place } = event;
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(start)) continue;
      const at = Date.parse(date + 'T' + start + ':00+09:00');
      if (at + afterStart <= now || at > now + 12 * minute) continue;
      if (
        start === '00:00' &&
        days.get(first)?.some((e) => e.end === '24:00' && e.title === title && e.place === place)
      )
        continue;
      // Same event on multiple personal computers shares an opaque browser key.
      const id = createHash('sha256')
        .update(JSON.stringify([at, title, place]))
        .digest('hex');
      result.push({ id, at, start, end, title, place });
    }
  }
  return result;
}

function list(now = Date.now()) {
  const source = require('./source');
  const personal = require('../projects/personal');
  const events = new Map();
  function include(readMonth) {
    for (const event of upcoming(now, readMonth)) {
      if (!events.has(event.id)) events.set(event.id, event);
    }
  }
  if (source.saved().file) include(source.month);
  const gid = personal.profile()?.gid;
  if (gid) {
    for (const d of personal.rows()) {
      if (d.state === 'approved') include((month) => cache.reminderSnapshot(d, gid, month));
    }
  }
  return [...events.values()].sort((a, b) => a.at - b.at);
}
module.exports = { list, upcoming };
