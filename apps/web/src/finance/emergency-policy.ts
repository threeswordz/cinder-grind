export type Locale = 'en' | 'th' | 'zh-TW';
export const incidentTypes = ['SAFETY', 'PROPERTY_PROTECTION', 'SITE_STOPPAGE'] as const;
export type IncidentState = 'OPEN' | 'CLOSED' | 'WORK_CHECKED' | 'FINANCE_CHECKED';
export type EmergencyAction = 'record' | 'withdraw' | 'close' | 'check-work' | 'check-finance' | 'return';
type Person = { id: string };
export type IncidentFacts = { state: IncidentState; authorisedBy: Person; spends: ReadonlyArray<{ state: string; recordedBy: Person }>; events: ReadonlyArray<{ action: string; actor: Person }> };

/** Which check is due, and whether this person may give it. Display only; the server applies the same rules again. */
export function checkDue(row: IncidentFacts, user: { id: string; permissions: readonly string[] }) {
  const stage = row.state === 'CLOSED' ? 'work' : row.state === 'WORK_CHECKED' ? 'finance' : null;
  if (!stage || !user.permissions.includes('finance.emergency.review_' + stage)) return { stage: null, own: false };
  const checkedWork = [...row.events].reverse().find(event => event.action === 'CHECK_WORK')?.actor.id;
  const own = row.spends.some(spend => spend.recordedBy.id === user.id) || stage === 'finance' && (row.authorisedBy.id === user.id || checkedWork === user.id);
  return { stage, own };
}
export function emergencyActions(row: IncidentFacts, user: { id: string; permissions: readonly string[] }): EmergencyAction[] {
  const can = (name: string) => user.permissions.includes('finance.emergency.' + name), actions: EmergencyAction[] = [];
  if (row.state === 'OPEN') {
    if (can('spend') && row.authorisedBy.id !== user.id) actions.push('record');
    if (can('spend') && row.spends.some(spend => spend.state === 'RECORDED')) actions.push('withdraw');
    if (can('spend') || can('authorize')) actions.push('close');
  }
  const due = checkDue(row, user);
  if (due.stage && !due.own) actions.push(due.stage === 'work' ? 'check-work' : 'check-finance', 'return');
  return actions;
}
export const isLimit = (value: string) => /^\d{1,16}(\.\d{1,2})?$/.test(value) && /[1-9]/.test(value);
export type IncidentForm = { incidentType: string; description: string; limit: string };
export const emptyIncident: IncidentForm = { incidentType: '', description: '', limit: '' };
export const incidentBody = (form: IncidentForm) => form.incidentType && form.description.trim() && isLimit(form.limit) ? { incidentType: form.incidentType, description: form.description.trim(), limit: form.limit } : null;
export type EmergencyStep = { amount: string; spentOn: string; description: string; reason: string; spendId: string; note: string; proof: string; photo: string };
export const emptyEmergencyStep: EmergencyStep = { amount: '', spentOn: '', description: '', reason: '', spendId: '', note: '', proof: '', photo: '' };
export function emergencyStepBody(action: EmergencyAction, version: number, form: EmergencyStep): Record<string, unknown> | null {
  const base = { expectedVersion: version }, note = form.note.trim();
  if (action === 'record') return isLimit(form.amount) && form.spentOn && form.description.trim() && form.reason.trim() && form.proof ? { ...base, amount: form.amount, spentOn: form.spentOn, description: form.description.trim(), reason: form.reason.trim(),
    evidence: [{ kind: 'PROOF', documentId: form.proof }, ...(form.photo ? [{ kind: 'PHOTO', documentId: form.photo }] : [])] } : null;
  if (action === 'close') return note ? { ...base, note } : base;
  if (action === 'withdraw') return form.spendId && note ? { ...base, spendId: form.spendId, note } : null;
  return note ? { ...base, note } : null;
}

const en = {
  title: 'Emergency Spending', intro: 'For safety, property protection or a stopped site. A limit is set for the incident before anything is spent; afterwards the work is checked, then the money.',
  notPaid: 'This records and reviews spending. It does not pay, order or change any budget.', project: 'Project', projects: 'Loading projects', records: 'Loading records', retry: 'Retry',
  uncertain: 'If the outcome is uncertain, send the same details again; it will not be recorded twice.', none: 'No emergency incidents for this project.', add: 'Set a limit for an incident', type: 'Kind of emergency',
  SAFETY: 'Safety', PROPERTY_PROTECTION: 'Protecting property, materials or machinery', SITE_STOPPAGE: 'Site stopped', what: 'What happened', limit: 'Spending limit (THB)', send: 'Set the limit',
  OPEN: 'Spending open', CLOSED: 'Waiting for work check', WORK_CHECKED: 'Waiting for money check', FINANCE_CHECKED: 'Checked', spent: 'Spent', remaining: 'Remaining', setBy: 'Limit set by', recordedBy: 'recorded by',
  WITHDRAWN: 'withdrawn', next: 'Next step', record: 'Record spending', withdraw: 'Withdraw spending', close: 'Finish spending', 'check-work': 'Confirm work check', 'check-finance': 'Confirm money check', return: 'Return for correction',
  own: 'You spent on, or already decided, this incident, so someone else must check it.', amount: 'Amount (THB)', date: 'Date spent', item: 'What was bought or hired', reason: 'Why it could not wait', which: 'Which spending', note: 'Note', sure: 'Please confirm',
  PROOF: 'Receipt or invoice', PHOTO: 'Photo', optional: 'if any', pick: 'Choose a project document', noAccess: 'You need document access to attach', orUpload: 'or upload one below', upload: 'Upload', docType: 'Document type for',
  AUTHORISE: 'limit set', RECORD: 'spending recorded', WITHDRAW: 'spending withdrawn', CLOSE: 'spending finished', CHECK_WORK: 'work checked', CHECK_FINANCE: 'money checked', RETURN: 'returned',
};
export type EmergencyWords = { [key in keyof typeof en]: string };
export const emergencyWords: Record<Locale, EmergencyWords> = { en,
  th: {
    title: 'ค่าใช้จ่ายฉุกเฉิน', intro: 'ใช้เมื่อเกี่ยวกับความปลอดภัย การป้องกันทรัพย์สิน หรือหน้างานต้องหยุด ต้องกำหนดวงเงินของเหตุการณ์ก่อนใช้เงิน จากนั้นตรวจงาน แล้วจึงตรวจการเงิน',
    notPaid: 'หน้านี้บันทึกและตรวจสอบค่าใช้จ่าย ไม่ได้จ่ายเงิน สั่งซื้อ หรือเปลี่ยนงบประมาณ', project: 'โครงการ', projects: 'กำลังโหลดโครงการ', records: 'กำลังโหลดรายการ', retry: 'ลองอีกครั้ง',
    uncertain: 'หากไม่แน่ใจว่าบันทึกสำเร็จหรือไม่ ให้ส่งข้อมูลเดิมอีกครั้ง ระบบจะไม่บันทึกซ้ำ', none: 'โครงการนี้ยังไม่มีเหตุฉุกเฉิน', add: 'กำหนดวงเงินของเหตุการณ์', type: 'ประเภทเหตุฉุกเฉิน',
    SAFETY: 'ความปลอดภัย', PROPERTY_PROTECTION: 'ป้องกันทรัพย์สิน วัสดุ หรือเครื่องจักร', SITE_STOPPAGE: 'หน้างานหยุด', what: 'เกิดอะไรขึ้น', limit: 'วงเงินใช้จ่าย (บาท)', send: 'กำหนดวงเงิน',
    OPEN: 'เปิดให้ใช้จ่าย', CLOSED: 'รอตรวจงาน', WORK_CHECKED: 'รอตรวจการเงิน', FINANCE_CHECKED: 'ตรวจครบแล้ว', spent: 'ใช้ไปแล้ว', remaining: 'คงเหลือ', setBy: 'ผู้กำหนดวงเงิน', recordedBy: 'บันทึกโดย',
    WITHDRAWN: 'ถอนรายการแล้ว', next: 'ขั้นตอนถัดไป', record: 'บันทึกค่าใช้จ่าย', withdraw: 'ถอนรายการค่าใช้จ่าย', close: 'จบการใช้จ่าย', 'check-work': 'ยืนยันการตรวจงาน', 'check-finance': 'ยืนยันการตรวจการเงิน', return: 'ส่งกลับให้แก้ไข',
    own: 'คุณเป็นผู้ใช้จ่ายหรือได้ตัดสินรายการนี้ไปแล้ว ต้องให้คนอื่นตรวจ', amount: 'จำนวนเงิน (บาท)', date: 'วันที่ใช้จ่าย', item: 'ซื้อหรือจ้างอะไร', reason: 'ทำไมจึงรอไม่ได้', which: 'รายการค่าใช้จ่ายใด', note: 'หมายเหตุ', sure: 'โปรดยืนยัน',
    PROOF: 'ใบเสร็จหรือใบแจ้งหนี้', PHOTO: 'รูปถ่าย', optional: 'ถ้ามี', pick: 'เลือกเอกสารของโครงการ', noAccess: 'ต้องมีสิทธิ์ดูเอกสารจึงจะแนบได้', orUpload: 'หรืออัปโหลดด้านล่าง', upload: 'อัปโหลด', docType: 'ประเภทเอกสารสำหรับ',
    AUTHORISE: 'กำหนดวงเงิน', RECORD: 'บันทึกค่าใช้จ่าย', WITHDRAW: 'ถอนรายการค่าใช้จ่าย', CLOSE: 'จบการใช้จ่าย', CHECK_WORK: 'ตรวจงานแล้ว', CHECK_FINANCE: 'ตรวจการเงินแล้ว', RETURN: 'ส่งกลับ',
  },
  'zh-TW': {
    title: '緊急支出', intro: '用於安全、保護財物或工地停工的情況。動用任何款項前須先為該事件設定上限；事後先查核工作，再查核款項。',
    notPaid: '本頁僅登錄與查核支出，不付款、不下單，也不變更任何預算。', project: '專案', projects: '載入專案中', records: '載入紀錄中', retry: '重試',
    uncertain: '若不確定結果，請再次送出相同資料，系統不會重複記錄。', none: '此專案尚無緊急事件。', add: '為事件設定上限', type: '緊急事件類別',
    SAFETY: '安全', PROPERTY_PROTECTION: '保護財物、材料或機具', SITE_STOPPAGE: '工地停工', what: '發生了什麼事', limit: '支出上限（泰銖）', send: '設定上限',
    OPEN: '可支出', CLOSED: '等待工作查核', WORK_CHECKED: '等待款項查核', FINANCE_CHECKED: '已查核完畢', spent: '已支出', remaining: '剩餘', setBy: '上限設定人', recordedBy: '登錄人',
    WITHDRAWN: '已撤回', next: '下一步', record: '登錄支出', withdraw: '撤回支出', close: '結束支出', 'check-work': '確認工作查核', 'check-finance': '確認款項查核', return: '退回更正',
    own: '您曾為此事件支出或已作出決定，須由他人查核。', amount: '金額（泰銖）', date: '支出日期', item: '購買或僱用了什麼', reason: '為何不能等待', which: '哪一筆支出', note: '備註', sure: '請確認',
    PROOF: '收據或發票', PHOTO: '照片', optional: '如有', pick: '選擇專案文件', noAccess: '您需要文件檢視權限才能附上', orUpload: '或在下方上傳', upload: '上傳', docType: '文件類型：',
    AUTHORISE: '已設定上限', RECORD: '已登錄支出', WITHDRAW: '已撤回支出', CLOSE: '支出結束', CHECK_WORK: '工作已查核', CHECK_FINANCE: '款項已查核', RETURN: '已退回',
  } };
