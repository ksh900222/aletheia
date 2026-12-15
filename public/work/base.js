export const $ = (q) => document.querySelector(q);
export const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
export const view = $('#screen');
export const msg = (v) => {
  $('#msg').textContent = v || '';
};
export const state = {};
export async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch('/api/' + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 204) return;
  const data = await res.json();
  if (!res.ok) throw Error(data.error || '요청에 실패했습니다.');
  return data;
}
export const day = (d, n) => new Date(Date.parse(d) + 86400000 * n).toISOString().slice(0, 10);
export const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());
export const diff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
export const stamp = (d) => d.slice(5).replace('-', '/');
export const opts = (rows, sel) =>
  rows
    .map(
      ([v, k]) =>
        `<option value="${esc(v)}" ${String(sel) === String(v) ? 'selected' : ''}>${esc(k)}</option>`
    )
    .join('');
export const catOpts = () => opts(state.cats.map((c) => [c.id, c.name]));
export const table = (headers, rows) =>
  `<table><thead><tr>${headers.map((x) => '<th>' + esc(x) + '</th>').join('')}</tr></thead><tbody>${rows.join('') || '<tr><td colspan="' + headers.length + '">해당 항목이 없습니다.</td></tr>'}</tbody></table>`;
export function box(title, html) {
  return '<section class="box"><h2>' + esc(title) + '</h2>' + html + '</section>';
}
export function dateStatus(r) {
  return r.performed_end || r.status === 'done'
    ? '완료'
    : r.status === 'blocked'
      ? '차단'
      : r.status === 'in_progress'
        ? '진행 중'
        : r.status === 'pending'
          ? '대기'
          : '미시작';
}
export function listen(selector, event, work) {
  $(selector).addEventListener(event, async (e) => {
    const b = e.submitter || e.target.closest('button');
    if (b?.disabled) return;
    if (b) b.disabled = true;
    try {
      await work(e);
    } catch (err) {
      msg(err.message);
      window.scrollTo(0, 0);
    } finally {
      if (b) b.disabled = false;
    }
  });
}
export function rowsTable(rows) {
  return table(
    ['일정', '담당', '상태', '기준 종료', '예상 종료', '실제 완료', '목표 대비'],
    rows.map((r) => {
      const due = r.target || r.baseline_end || r.planned_end;
      const end = r.performed_end || (r.status === 'done' ? null : r.actual_end);
      const gap = end ? diff(due, end) : null;
      return `<tr><td class="wrap">${r.owner ? esc(r.title) : '<a href="/?schedule=' + r.id + '">' + esc(r.title) + '</a>'}</td><td>${esc(r.person)}</td><td>${dateStatus(r)}</td><td>${esc(r.baseline_end || '—')}</td><td>${esc(r.actual_end)}</td><td>${esc(r.performed_end || '—')}</td><td class="${gap > 0 ? 'warn' : ''}">${gap === null ? '—' : (gap > 0 ? '+' : '') + gap + '일'}</td></tr>`;
    })
  );
}
