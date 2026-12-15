// Inclusive day count: 5/3 ~ 5/5 → 3 days.
function daysBetweenInclusive(startIso, endIso) {
  if (!startIso || !endIso) return null;
  const s = new Date(`${startIso}T00:00:00Z`).getTime();
  const e = new Date(`${endIso}T00:00:00Z`).getTime();
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return null;
  return Math.round((e - s) / 86400000) + 1;
}
function addDaysIso(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[m]);
}

// Pick black or white text for a colored background so the user-defined
// category color stays readable regardless of how light/dark they made it.
// WCAG-style perceived luminance: yellow/cyan need black, navy/maroon need
// white. Threshold chosen empirically; categories close to medium gray
// (~#808080) tip toward white because the surrounding theme is dark.
function inkOn(bgHex) {
  const m = String(bgHex || '').match(/^#?([0-9a-f]{6})$/i);
  if (!m) return '#fff';
  const n = m[1];
  const r = parseInt(n.slice(0, 2), 16);
  const g = parseInt(n.slice(2, 4), 16);
  const b = parseInt(n.slice(4, 6), 16);
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  return lum >= 160 ? '#1a1a1a' : '#fff';
}

// Escape HTML and turn http(s)/file URLs into clickable <a> tags. Used for
// report body previews so a pasted URL becomes a hyperlink instead of inert
// text. Trailing punctuation that's commonly adjacent to but not part of a
// URL (.,;:!?)]}) is stripped from the link and re-emitted as plain text.
function linkifyHtml(s) {
  const text = String(s ?? '');
  const urlRe = /\b(?:https?|file):\/\/[^\s<>'"`]+/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = urlRe.exec(text)) !== null) {
    out += escapeHtml(text.slice(last, m.index));
    let url = m[0];
    let trail = '';
    while (/[.,;:!?)\]}]$/.test(url)) {
      trail = url.slice(-1) + trail;
      url = url.slice(0, -1);
    }
    const safe = escapeHtml(url);
    out += `<a href="${safe}" target="_blank" rel="noopener">${safe}</a>`;
    out += escapeHtml(trail);
    last = m.index + m[0].length;
  }
  out += escapeHtml(text.slice(last));
  return out;
}
