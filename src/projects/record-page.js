// Standalone, script-free view shared by the frozen planner and offline ZIP.
const esc = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const table = (title, cols, rows) =>
  rows.length
    ? `<section><h2>${title} <small>${rows.length}</small></h2><div><table><thead><tr>${cols.map((c) => '<th>' + c + '</th>').join('')}</tr></thead><tbody>${rows.map((row) => '<tr>' + row.map((v) => '<td>' + esc(v) + '</td>').join('') + '</tr>').join('')}</tbody></table></div></section>`
    : '';
module.exports = function page(d) {
  const status = {
    done: '완료',
    pending: '대기',
    in_progress: '진행 중',
    blocked: '보류',
    not_started: '시작 전',
  };
  const tasks = (name, rows) =>
    rows.map((r) => [
      name,
      r.title,
      status[r.status] || r.status,
      r.planned_start + ' ~ ' + r.planned_end,
      (r.actual_start || r.planned_start) + ' ~ ' + (r.actual_end || r.planned_end),
      [r.performed_start, r.performed_end].filter(Boolean).join(' ~ '),
      r.description,
    ]);
  const names = d.members.map((m) => m.alias + ' #' + m.id);
  const comments = (id) =>
    d.comments
      .filter((c) => c.report_id === id)
      .map((c) => c.author + ' · ' + c.body)
      .join('\n');
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(d.name)}</title>
<style>:root{color-scheme:light dark;font:15px/1.6 system-ui,sans-serif}body{max-width:1150px;margin:auto;padding:24px}h1,h2{line-height:1.3;overflow-wrap:anywhere}h2{font-size:18px}small{color:#168f87}section{margin:28px 0}div{overflow-x:auto}table{width:100%;font-size:14px;border-collapse:collapse}th,td{padding:9px;text-align:left;border-bottom:1px solid #899baa55;white-space:pre-wrap;min-width:58px;overflow-wrap:anywhere}th{background:#19867c16}a{display:block;padding:5px}</style>
<small>Aletheia · 프로젝트 기록 · 읽기 전용</small><h1>${esc(d.name)}</h1>
<p>${esc(new Date(d.captured).toLocaleString('ko-KR'))} 기준 · ${esc([d.alias + ' (나)', ...names].join(' · '))}</p>
${table('업무', ['담당', '업무', '상태', '계획', '예상', '실적', '설명'], [...tasks(d.alias + ' (나)', d.schedules), ...d.members.flatMap((m, i) => tasks(names[i], m.rows))])}
${table(
  '리포트',
  ['번호', '날짜', '내용', '댓글'],
  d.reports.map((r) => [r.id, r.report_date, r.body, comments(r.id)])
)}
${d.attachments.length ? '<h2>첨부 파일</h2>' + d.attachments.map((a) => '<a download href="' + esc(a.file) + '">리포트 #' + a.report_id + ' · ' + esc(a.display_name) + '</a>').join('') : ''}
${table(
  '스프린트 리뷰',
  ['그룹', '리포트 번호'],
  d.groups.map((g) => [g.name, g.members.map((m) => m.report_id).join(', ')])
)}
${table(
  '공동작업',
  ['제목', 'URL', '설명', '태그'],
  d.links.map((l) => [(l.hidden ? '[숨김] ' : '') + l.title, l.url, l.description, l.tag])
)}
${table(
  '카테고리',
  ['이름', '설명'],
  d.categories.map((c) => [c.name, c.description])
)}</html>`;
};
