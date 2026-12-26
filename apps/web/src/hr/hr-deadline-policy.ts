export type Language = 'en' | 'th' | 'zh-TW';
export type Stage = 'OVERDUE' | 'THREE' | 'SEVEN' | 'TEN' | 'LATER';
type Words = Readonly<Record<string, string>>;
export const words: Readonly<Record<Language, Words>> = {
  en: { heading: 'Dates to act on', none: 'Nothing is due in the next 10 days.', PROBATION: 'Probation ends', CONTRACT: 'Contract ends', DOCUMENT: 'Passport, work permit or labour document expires', INSURANCE: 'Life insurance expires', ANNUAL_LEAVE: 'One year of service: annual leave starts',
    today: 'today', overdue: 'days late', left: 'days left', missing: 'No end date is recorded for', add: 'Record a date', employee: 'Employee', kind: 'Kind of date', due: 'Date', detail: 'What it is about', detailHelp: 'For example “Work permit”. Do not write document numbers here.',
    save: 'Save date', close: 'Close', outcome: 'What was done', done: 'Done', cancel: 'Recorded by mistake', later: 'Later dates', closed: 'Recently closed', auto: 'From the employment record', failed: 'The dates could not be loaded.', retry: 'Retry', uncertain: 'If the outcome is uncertain, send the same details again; it will not be recorded twice.' },
  th: { heading: 'วันครบกำหนดที่ต้องดำเนินการ', none: 'ไม่มีรายการครบกำหนดใน 10 วันข้างหน้า', PROBATION: 'ครบทดลองงาน', CONTRACT: 'สัญญาจ้างหมดอายุ', DOCUMENT: 'หนังสือเดินทาง/ใบอนุญาตทำงาน/เอกสารแรงงานหมดอายุ', INSURANCE: 'ประกันชีวิตหมดอายุ', ANNUAL_LEAVE: 'ครบอายุงาน 1 ปี ได้รับสิทธิ์พักร้อน',
    today: 'วันนี้', overdue: 'วันที่เลยกำหนด', left: 'วันก่อนครบกำหนด', missing: 'ยังไม่ได้บันทึกวันสิ้นสุดของ', add: 'บันทึกวันครบกำหนด', employee: 'พนักงาน', kind: 'ประเภท', due: 'วันที่', detail: 'รายละเอียด', detailHelp: 'เช่น “ใบอนุญาตทำงาน” ห้ามใส่เลขที่เอกสาร',
    save: 'บันทึก', close: 'ปิดรายการ', outcome: 'ผลการดำเนินการ', done: 'เสร็จแล้ว', cancel: 'บันทึกผิด', later: 'รายการถัดไป', closed: 'ปิดล่าสุด', auto: 'จากทะเบียนการจ้าง', failed: 'โหลดข้อมูลไม่สำเร็จ', retry: 'ลองใหม่', uncertain: 'หากไม่แน่ใจผลลัพธ์ ให้ส่งข้อมูลเดิมอีกครั้ง ระบบจะไม่บันทึกซ้ำ' },
  'zh-TW': { heading: '待處理日期', none: '未來 10 天內沒有到期項目。', PROBATION: '試用期屆滿', CONTRACT: '合約到期', DOCUMENT: '護照、工作證或勞工文件到期', INSURANCE: '人壽保險到期', ANNUAL_LEAVE: '服務滿一年，開始享有特休',
    today: '今天', overdue: '天已逾期', left: '天後到期', missing: '尚未記錄結束日期：', add: '記錄日期', employee: '員工', kind: '日期類別', due: '日期', detail: '說明', detailHelp: '例如「工作證」。請勿填寫證件號碼。',
    save: '儲存日期', close: '結案', outcome: '處理結果', done: '已完成', cancel: '記錄錯誤', later: '之後的日期', closed: '最近結案', auto: '來自聘僱紀錄', failed: '無法載入日期。', retry: '重試', uncertain: '若不確定結果，請重新送出相同內容；系統不會重複記錄。' },
};
export const recordable = ['PROBATION', 'CONTRACT', 'DOCUMENT', 'INSURANCE'] as const;
export const stageColor = (stage: Stage) => stage === 'OVERDUE' || stage === 'THREE' ? 'error' as const : stage === 'SEVEN' ? 'warning' as const : 'info' as const;
export const dayText = (t: Words, days: number) => days === 0 ? t.today! : Math.abs(days) + ' ' + (days < 0 ? t.overdue : t.left);
export type DeadlineForm = { employeeId: string; kind: string; dueOn: string; detail: string };
export const emptyDeadline: DeadlineForm = { employeeId: '', kind: '', dueOn: '', detail: '' };
export const deadlineBody = (form: DeadlineForm): DeadlineForm | null => form.employeeId && form.kind && /^\d{4}-\d{2}-\d{2}$/.test(form.dueOn) && form.detail.trim() ? { ...form, detail: form.detail.trim() } : null;
