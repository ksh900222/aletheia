const db = require('../db');
module.exports = async function excel(req, res, next) {
  try {
    const workbook = new (require('exceljs').Workbook)();
    const sheet = workbook.addWorksheet('일정', { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.columns = [
      '카테고리',
      '일정',
      '상태',
      '담당자',
      '최초·도입 기준',
      '계획 시작',
      '계획 종료',
      '예상 시작',
      '예상 종료',
      '실제 시작',
      '실제 완료',
      '투입 시간',
      '목표일',
    ].map((header, i) => ({ header, width: i === 1 ? 42 : 18 }));
    const rows = db
      .prepare(
        `SELECT c.name,s.title,s.status,COALESCE(w.person,'나'),t.baseline_end,
      s.planned_start,s.planned_end,s.actual_start,s.actual_end,t.performed_start,t.performed_end,w.hours,w.target
      FROM schedules s JOIN categories c ON c.id=s.category_id JOIN schedule_tracking t ON t.schedule_id=s.id
      LEFT JOIN work_info w ON w.schedule_id=s.id ORDER BY s.planned_start`
      )
      .raw()
      .all();
    sheet.addRows(rows);
    sheet.autoFilter = 'A1:M1';
    sheet.getRow(1).font = { bold: true, color: { argb: 'FFD8B568' } };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14161C' } };
    res.attachment('aletheia.xlsx').send(Buffer.from(await workbook.xlsx.writeBuffer()));
  } catch (err) {
    next(err);
  }
};
