// Display business values from each snapshot without exposing device-local
// row numbers, daily report keys or the raw synchronization payload.
const labels = {
  title: '제목',
  name: '이름',
  description: '설명',
  body: '내용',
  alias: '사용자 이름',
  planned_start: '시작일',
  planned_end: '종료일',
  actual_start: '실제 시작일',
  actual_end: '실제 종료일',
  status: '상태',
  priority: '우선순위',
  color: '색상',
  report_date: '업무일',
  category_id: '카테고리',
  schedule_id: '일정',
  report_id: '리포트',
  project: '프로젝트',
  pred_id: '선행 항목',
  succ_id: '후행 항목',
  pred_type: '선행 종류',
  succ_type: '후행 종류',
  link_type: '연결 방식',
  on_delay: '지연 시 처리',
  relation: '선후행 관계',
  lag_days: '간격(일)',
  path: '경로',
  display_name: '파일 이름',
  size_bytes: '크기(바이트)',
  url: '주소',
  author: '작성자',
  acknowledged: '확인',
  exclude_from_team: '팀 공유 제외',
  hidden: '숨김',
  hide_from_all_gantt: '전체 간트에서 숨김',
  created_at: '작성 시각',
  updated_at: '수정 시각',
};
const refs = {
  category_id: 'categories',
  schedule_id: 'schedules',
  report_id: 'reports',
  project: 'projects',
};
const skip = new Set([
  'id',
  'uid',
  'rev',
  'parts',
  'snapshot',
  'overview',
  'content',
  'created_at',
  'updated_at',
]);
const statuses = { pending: '대기', in_progress: '진행 중', done: '완료', blocked: '보류' };
function describe(entries) {
  const find = (kind, id) => entries.get(JSON.stringify([kind, id]))?.row;
  const schedules = new Map();
  for (const { entity, row } of entries.values()) {
    if (row && JSON.parse(entity)[0] === 'report_schedules') {
      const title = find('schedules', row.schedule_id)?.title;
      if (title) {
        if (!schedules.has(row.report_id)) schedules.set(row.report_id, []);
        schedules.get(row.report_id).push(title);
      }
    }
  }
  function value(row, k) {
    if (!row) return '삭제됨';
    const v = row[k];
    if (v == null) return '미지정';
    if (v === '') return '빈 값';
    let ref = refs[k];
    if (k === 'pred_id' || k === 'succ_id')
      ref = row[k.replace('_id', '_type')] === 'schedule' ? 'schedules' : 'categories';
    if (ref) {
      const other = find(ref, v);
      return other?.name || other?.title || other?.report_date || '연결 항목 없음';
    }
    if (k === 'on_delay') return v === 'auto_shift' ? '자동 이동' : '경고만 표시';
    if (k === 'status' && Object.hasOwn(statuses, v)) return statuses[v];
    if (['hidden', 'exclude_from_team', 'hide_from_all_gantt', 'acknowledged'].includes(k))
      return v ? '예' : '아니요';
    return String(v);
  }
  function context(row) {
    if (!row) return '';
    if (row.report_date) return [row.report_date, ...(schedules.get(row.id) || [])].join(' · ');
    if (row.pred_id) return value(row, 'pred_id') + ' → ' + value(row, 'succ_id');
    return (
      row.title || row.name || row.display_name || (row.report_id && value(row, 'report_id')) || ''
    );
  }
  return { value, context };
}

module.exports = function comparison(current, entries) {
  const local = describe(current);
  const remote = describe(new Map(entries.map((x) => [x.entity, x])));
  return (a, b) => {
    const different = (k) => a?.[k] !== b?.[k];
    const keys = Object.keys(a || b).filter(
      (k) => !skip.has(k) && different(k) && (a?.[k] != null || b?.[k] != null)
    );
    if (!keys.length) keys.push(...['updated_at', 'created_at'].filter(different));
    const fields = keys.map((k) => ({
      label: labels[k] || k,
      local: local.value(a, k),
      remote: remote.value(b, k),
    }));
    if (!fields.length)
      fields.push({
        label: '자료',
        local: a ? '이 PC의 원본' : '삭제됨',
        remote: b ? '상대 PC의 원본' : '삭제됨',
      });
    return { context: local.context(a) || remote.context(b), fields };
  };
};
