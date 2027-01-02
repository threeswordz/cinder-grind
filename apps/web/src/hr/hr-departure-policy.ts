export type Language = 'en' | 'th' | 'zh-TW';
export type Words = Readonly<Record<string, string>>;
export const departureWords: Readonly<Record<Language, Words>> = {
  en: { heading: 'Leaving employees', show: 'Show leaving employees', none: 'No departure is recorded.', start: 'Record a departure', employee: 'Employee', lastDay: 'Final working day', endTime: 'End of working hours (HH:MM)', reason: 'Reason', save: 'Save departure', close: 'Close',
    OPEN: 'Collecting checks', SENT: 'Waiting for approval', APPROVED: 'Approved', CANCELLED: 'Cancelled', accessEnds: 'ERP access ends', accessWaiting: 'The end of ERP access is not confirmed yet.', noLogin: 'This employee has no ERP login.', endDate: 'The employment record has no matching end date yet. Update it in the employee record.',
    held: 'Still held according to the system', cash: 'Petty cash', mainFund: 'main fund', claims: 'unpaid reimbursement claims', checks: 'Returns and handover', addCheck: 'Add a check', kind: 'Kind', ASSET: 'Tool, equipment or asset', HANDOVER: 'Work handover', DOCUMENT: 'Document', detail: 'What to return or confirm', checker: 'Person responsible', add: 'Add',
    waiting: 'waiting', PROBLEM: 'problem', CONFIRMED: 'confirmed', REMOVED: 'removed', remove: 'Remove', note: 'Note', summary: 'Final amounts', summaryHelp: 'List what the employee still owes and what the company still owes. Leave it empty if nothing is outstanding. Salary itself is paid through payroll.', addLine: 'Add an amount', what: 'What it is for', owedBy: 'Who owes it', EMPLOYEE: 'Employee owes', COMPANY: 'Company owes', amount: 'Amount (THB)',
    send: 'Send for approval', approve: 'Approve summary', RETURN: 'Return', access: 'Confirm end of ERP access', accessAsk: 'End this person’s ERP access at', cancel: 'Cancel departure', net: 'Net', companyOwes: 'company owes the employee', employeeOwes: 'employee owes the company', even: 'nothing outstanding', failed: 'The records could not be loaded.', retry: 'Retry', uncertain: 'If the outcome is uncertain, send the same details again; it will not be recorded twice.' },
  th: { heading: 'พนักงานที่กำลังออก', show: 'แสดงพนักงานที่กำลังออก', none: 'ไม่มีรายการออกจากงาน', start: 'บันทึกการออกจากงาน', employee: 'พนักงาน', lastDay: 'วันทำงานวันสุดท้าย', endTime: 'เวลาเลิกงาน (ชช:นน)', reason: 'เหตุผล', save: 'บันทึก', close: 'ปิด',
    OPEN: 'กำลังตรวจรายการ', SENT: 'รออนุมัติ', APPROVED: 'อนุมัติแล้ว', CANCELLED: 'ยกเลิก', accessEnds: 'สิ้นสุดสิทธิ์ ERP', accessWaiting: 'ยังไม่ได้ยืนยันวันสิ้นสุดสิทธิ์ ERP', noLogin: 'พนักงานนี้ไม่มีบัญชี ERP', endDate: 'ทะเบียนการจ้างยังไม่มีวันสิ้นสุดที่ตรงกัน โปรดแก้ไขในทะเบียนพนักงาน',
    held: 'รายการที่ระบบแสดงว่ายังถืออยู่', cash: 'เงินสดย่อย', mainFund: 'กองกลาง', claims: 'รายการเบิกคืนที่ยังไม่จ่าย', checks: 'การคืนและส่งมอบ', addCheck: 'เพิ่มรายการตรวจ', kind: 'ประเภท', ASSET: 'เครื่องมือ อุปกรณ์ หรือทรัพย์สิน', HANDOVER: 'ส่งมอบงาน', DOCUMENT: 'เอกสาร', detail: 'สิ่งที่ต้องคืนหรือยืนยัน', checker: 'ผู้รับผิดชอบ', add: 'เพิ่ม',
    waiting: 'รอ', PROBLEM: 'มีปัญหา', CONFIRMED: 'ยืนยันแล้ว', REMOVED: 'ลบแล้ว', remove: 'ลบ', note: 'หมายเหตุ', summary: 'ยอดสุดท้าย', summaryHelp: 'ระบุยอดที่พนักงานค้างและยอดที่บริษัทค้าง เว้นว่างหากไม่มียอดค้าง ส่วนค่าจ้างจ่ายผ่านระบบเงินเดือน', addLine: 'เพิ่มยอด', what: 'รายละเอียด', owedBy: 'ผู้ค้าง', EMPLOYEE: 'พนักงานค้าง', COMPANY: 'บริษัทค้าง', amount: 'จำนวนเงิน (บาท)',
    send: 'ส่งขออนุมัติ', approve: 'อนุมัติสรุป', RETURN: 'ส่งกลับ', access: 'ยืนยันวันสิ้นสุดสิทธิ์ ERP', accessAsk: 'สิ้นสุดสิทธิ์ ERP ของพนักงานนี้เมื่อ', cancel: 'ยกเลิกการออกจากงาน', net: 'สุทธิ', companyOwes: 'บริษัทค้างพนักงาน', employeeOwes: 'พนักงานค้างบริษัท', even: 'ไม่มียอดค้าง', failed: 'โหลดข้อมูลไม่สำเร็จ', retry: 'ลองใหม่', uncertain: 'หากไม่แน่ใจผลลัพธ์ ให้ส่งข้อมูลเดิมอีกครั้ง ระบบจะไม่บันทึกซ้ำ' },
  'zh-TW': { heading: '離職員工', show: '顯示離職員工', none: '沒有離職紀錄。', start: '記錄離職', employee: '員工', lastDay: '最後工作日', endTime: '下班時間（HH:MM）', reason: '原因', save: '儲存', close: '關閉',
    OPEN: '確認中', SENT: '等待核准', APPROVED: '已核准', CANCELLED: '已取消', accessEnds: 'ERP 權限結束', accessWaiting: '尚未確認 ERP 權限結束時間。', noLogin: '此員工沒有 ERP 帳號。', endDate: '聘僱紀錄尚無相符的結束日期，請在員工紀錄中更新。',
    held: '系統顯示仍持有', cash: '零用金', mainFund: '主基金', claims: '筆未付報銷', checks: '歸還與交接', addCheck: '新增確認項目', kind: '類別', ASSET: '工具、設備或資產', HANDOVER: '工作交接', DOCUMENT: '文件', detail: '需歸還或確認的項目', checker: '負責人', add: '新增',
    waiting: '等待中', PROBLEM: '有問題', CONFIRMED: '已確認', REMOVED: '已移除', remove: '移除', note: '備註', summary: '最終金額', summaryHelp: '列出員工與公司各自尚欠的金額；若無未結款項請留空。薪資透過薪資作業支付。', addLine: '新增金額', what: '用途', owedBy: '欠款方', EMPLOYEE: '員工欠款', COMPANY: '公司欠款', amount: '金額（泰銖）',
    send: '送出核准', approve: '核准總結', RETURN: '退回', access: '確認 ERP 權限結束', accessAsk: '此人的 ERP 權限結束於', cancel: '取消離職', net: '淨額', companyOwes: '公司欠員工', employeeOwes: '員工欠公司', even: '無未結款項', failed: '無法載入紀錄。', retry: '重試', uncertain: '若不確定結果，請重新送出相同內容；系統不會重複記錄。' },
};
export type Line = { detail: string; owedBy: string; amount: string };
export const emptyLine: Line = { detail: '', owedBy: 'EMPLOYEE', amount: '' };
export const emptyStart = { employeeId: '', lastDay: '', endTime: '', reason: '' };
export const emptyCheck = { kind: 'ASSET', detail: '', checkerUserId: '' };
export const startBody = (form: typeof emptyStart) => form.employeeId && /^\d{4}-\d{2}-\d{2}$/.test(form.lastDay) && /^([01]\d|2[0-3]):[0-5]\d$/.test(form.endTime) && form.reason.trim() ? { ...form, reason: form.reason.trim() } : null;
/** Null while a line is incomplete; an empty list is a real answer: nothing is outstanding. */
export function summaryLines(lines: readonly Line[]): Line[] | null {
  const rows = lines.map(line => ({ ...line, detail: line.detail.trim(), amount: line.amount.trim().replace(/,/g, '') }));
  return rows.every(row => row.detail && /^\d{1,12}(\.\d{1,2})?$/.test(row.amount) && Number(row.amount) > 0) ? rows : null;
}
export function balanceText(t: Words, balance: string) {
  const amount = balance.replace('-', '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return Number(balance) === 0 ? t.even! : t.net + ' ' + amount + ' THB · ' + (balance.startsWith('-') ? t.employeeOwes : t.companyOwes);
}
export const momentText = (iso: string) => new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Bangkok' }).slice(0, 16);
