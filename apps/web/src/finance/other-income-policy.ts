import type { Locale } from '../role-ui/role-workspace-i18n';

export const incomeKinds = ['SCRAP', 'RENTAL', 'ASSET', 'SERVICE'] as const;
export const incomeMethods = ['TRANSFER', 'CHEQUE', 'CASH'] as const;
export type IncomeKind = typeof incomeKinds[number];
export type IncomeMethod = typeof incomeMethods[number];
export type IncomeState = 'SUBMITTED' | 'APPROVED' | 'RECEIVED' | 'REJECTED' | 'CANCELLED';
export type IncomeAction = 'approve' | 'reject' | 'cancel' | 'receive' | 'papers' | 'return';
export type IncomeFacts = { state: IncomeState; preparedBy: { id: string }; receivedMethod: IncomeMethod | null; withheldAmount: string | null; events: ReadonlyArray<{ action: string; evidence: ReadonlyArray<{ kind: string }> }> };
type Paper = { kind: PaperKind; optional: boolean };
type PaperKind = 'AGREEMENT' | 'TRANSFER_SLIP' | 'CHEQUE_COPY' | 'CHEQUE_CLEARANCE' | 'COMPANY_RECEIPT' | 'WHT_CERTIFICATE' | 'RETURN_PROOF';

// Display only; the server applies the same rules again.
export function incomeActions(row: IncomeFacts, user: { id: string; permissions: readonly string[] }): IncomeAction[] {
  const can = (name: string) => user.permissions.includes('finance.other_income.' + name), own = row.preparedBy.id === user.id, actions: IncomeAction[] = [];
  if (row.state === 'SUBMITTED' && !own && can('approve')) actions.push('approve', 'reject');
  if (row.state === 'APPROVED' && can('receive')) actions.push('receive');
  if (row.state === 'RECEIVED' && can('receive')) actions.push('papers', ...(row.receivedMethod === 'CASH' ? [] : ['return' as const]));
  if (['SUBMITTED', 'APPROVED'].includes(row.state) && can('prepare')) actions.push('cancel');
  return actions;
}
export const waitsForOther = (row: IncomeFacts, user: { id: string; permissions: readonly string[] }) => row.state === 'SUBMITTED' && row.preparedBy.id === user.id && user.permissions.includes('finance.other_income.approve');
/** Tax was kept back, and nobody has added the certificate since the money arrived. */
export function certificateMissing(row: IncomeFacts): boolean {
  const since = row.events.slice(row.events.map(event => event.action).lastIndexOf('RECEIVE'));
  return row.state === 'RECEIVED' && Number(row.withheldAmount) > 0 && !since.some(event => event.evidence.some(paper => paper.kind === 'WHT_CERTIFICATE'));
}
export function incomePapers(action: IncomeAction | 'create', method: IncomeMethod | ''): Paper[] {
  const need = (...kinds: PaperKind[]) => kinds.map(kind => ({ kind, optional: false })), may = (...kinds: PaperKind[]) => kinds.map(kind => ({ kind, optional: true }));
  if (action === 'create') return need('AGREEMENT');
  if (action === 'return') return need('RETURN_PROOF');
  if (action === 'papers') return may('COMPANY_RECEIPT', 'WHT_CERTIFICATE');
  if (action !== 'receive' || !method) return [];
  return method === 'CASH' ? [...need('COMPANY_RECEIPT'), ...may('WHT_CERTIFICATE')] : [...(method === 'CHEQUE' ? need('CHEQUE_COPY', 'CHEQUE_CLEARANCE') : need('TRANSFER_SLIP')), ...may('COMPANY_RECEIPT', 'WHT_CERTIFICATE')];
}
type Files = Readonly<Partial<Record<PaperKind, string>>>;
const evidence = (papers: readonly Paper[], files: Files) => papers.some(paper => !paper.optional && !files[paper.kind]) ? null : papers.flatMap(paper => files[paper.kind] ? [{ kind: paper.kind, documentId: files[paper.kind]! }] : []);
const satang = (value: string) => { const match = /^(\d{1,16})(?:\.(\d{1,2}))?$/.exec(value); return match ? BigInt(match[1]! + (match[2] ?? '').padEnd(2, '0')) : null; };
/** What reaches the company, or null while the entry is not usable. */
export function netReceived(amount: string, withheld: string): string | null {
  const whole = satang(amount), kept = satang(withheld);
  if (whole === null || kept === null || kept >= whole) return null;
  const text = (whole - kept).toString().padStart(3, '0');
  return text.slice(0, -2) + '.' + text.slice(-2);
}
export type NewIncome = { kind: IncomeKind | ''; payerName: string; payerTaxId: string; payerAddress: string; description: string; amount: string; agreedOn: string; dueOn: string; rentalFrom: string; rentalThrough: string; files: Files };
export const emptyIncome: NewIncome = { kind: '', payerName: '', payerTaxId: '', payerAddress: '', description: '', amount: '', agreedOn: '', dueOn: '', rentalFrom: '', rentalThrough: '', files: {} };
export function incomeBody(form: NewIncome): Record<string, unknown> | null {
  const papers = evidence(incomePapers('create', ''), form.files), amount = satang(form.amount), rental = form.kind === 'RENTAL';
  if (!papers || !form.kind || !form.payerName.trim() || !form.description.trim() || !amount || !form.agreedOn || rental && (!form.rentalFrom || !form.rentalThrough || form.rentalThrough < form.rentalFrom)) return null;
  return { kind: form.kind, payerName: form.payerName.trim(), payerTaxId: form.payerTaxId.trim() || null, payerAddress: form.payerAddress.trim() || null, description: form.description.trim(), amount: form.amount, agreedOn: form.agreedOn, dueOn: form.dueOn || null,
    ...(rental ? { rentalFrom: form.rentalFrom, rentalThrough: form.rentalThrough } : {}), evidence: papers };
}
export type IncomeStep = { method: IncomeMethod | ''; date: string; reference: string; withheld: string; reason: string; files: Files };
/** The withheld tax starts empty: zero is a person's answer, not a default. */
export const emptyIncomeStep: IncomeStep = { method: '', date: '', reference: '', withheld: '', reason: '', files: {} };
export function incomeStepBody(action: IncomeAction, version: number, amount: string, form: IncomeStep): Record<string, unknown> | null {
  const list = incomePapers(action, form.method), papers = evidence(list, form.files), head = { expectedVersion: version, ...(list.length ? { evidence: papers } : {}) };
  if (!papers || action === 'papers' && !papers.length) return null;
  if (['reject', 'cancel', 'return'].includes(action)) return form.reason.trim() ? { ...head, reason: form.reason.trim() } : null;
  if (action !== 'receive') return head;
  if (!form.method || !form.date || form.method !== 'CASH' && !form.reference.trim() || netReceived(amount, form.withheld) === null) return null;
  return { ...head, method: form.method, date: form.date, reference: form.reference.trim() || null, withheld: form.withheld };
}

const en = {
  title: 'Other Income',
  intro: 'Money the company earns outside the construction contract: scrap or surplus material, rentals, old assets and other services. It is not a customer invoice, and it does not change stock or the equipment list.',
  none: 'No other income for this project.', add: 'Record other income', kind: 'Kind of income', SCRAP: 'Scrap or surplus material', RENTAL: 'Rental of tools or equipment', ASSET: 'Sale of an old asset',
  SERVICE: 'Service outside the contract', payerName: 'Who pays', payerTaxId: 'Payer tax number, if any', payerAddress: 'Payer address, if needed', description: 'What was sold, rented or done', amount: 'Agreed amount (THB)',
  agreedOn: 'Date agreed', dueOn: 'Payment due, if agreed', rentalFrom: 'First day of the rental', rentalThrough: 'Last day of the rental', send: 'Send for approval', cancelForm: 'Close', AGREEMENT: 'Agreement or sale document',
  TRANSFER_SLIP: 'Transfer slip', CHEQUE_COPY: 'Copy of the cheque', CHEQUE_CLEARANCE: 'Proof the cheque cleared', COMPANY_RECEIPT: 'Our receipt to the payer', WHT_CERTIFICATE: 'Withholding tax certificate',
  RETURN_PROOF: 'Proof the money went back', optional: 'if any', SUBMITTED: 'Waiting for approval', APPROVED: 'Approved, money not received yet', RECEIVED: 'Received', REJECTED: 'Rejected', CANCELLED: 'Withdrawn',
  certificate: 'Withholding tax certificate still missing', ownRecord: 'You recorded this, so someone else must decide it.', next: 'Next step', approve: 'Approve', reject: 'Reject', cancel: 'Withdraw',
  receive: 'Record money received', papers: 'Add papers', return: 'Record money that went back', method: 'Received by', TRANSFER: 'Bank transfer', CHEQUE: 'Cheque', CASH: 'Cash', date: 'Date received',
  reference: 'Reference or cheque number', withheld: 'Tax the payer kept back (enter 0 if none)', net: 'Money received', reason: 'Reason', backInfo: 'The income will be owed again and can be received again.',
  confirm: 'Please confirm', SUBMIT: 'Recorded', APPROVE: 'Approved', REJECT: 'Rejected', CANCEL: 'Withdrawn', RECEIVE: 'Money received', PAPERS: 'Papers added', RETURN: 'Money went back', project: 'Project',
  projects: 'Loading projects', records: 'Loading records', retry: 'Retry', uncertain: 'If the outcome is uncertain, send the same details again; it will not be recorded twice.', noAccess: 'You need document access to attach',
  pick: 'Choose a project document', orUpload: 'or upload one below', type: 'Document type for', upload: 'Upload',
};
export type IncomeWords = typeof en;
export const incomeWords: Record<Locale, IncomeWords> = { en,
  th: {
    title: 'รายได้อื่น',
    intro: 'เงินที่บริษัทได้รับนอกเหนือจากสัญญาก่อสร้าง ได้แก่ การขายเศษหรือวัสดุเหลือใช้ การให้เช่า การขายทรัพย์สินเก่า และบริการอื่น รายการนี้ไม่ใช่ใบแจ้งหนี้ลูกค้า และไม่เปลี่ยนแปลงสต๊อกหรือทะเบียนเครื่องมือ',
    none: 'โครงการนี้ยังไม่มีรายได้อื่น', add: 'บันทึกรายได้อื่น', kind: 'ประเภทรายได้', SCRAP: 'เศษหรือวัสดุเหลือใช้', RENTAL: 'ให้เช่าเครื่องมือหรือเครื่องจักร', ASSET: 'ขายทรัพย์สินเก่า', SERVICE: 'บริการนอกสัญญา',
    payerName: 'ผู้จ่ายเงิน', payerTaxId: 'เลขประจำตัวผู้เสียภาษีของผู้จ่าย (ถ้ามี)', payerAddress: 'ที่อยู่ผู้จ่าย (ถ้าจำเป็น)', description: 'ขาย ให้เช่า หรือทำงานอะไร', amount: 'ยอดตามข้อตกลง (บาท)', agreedOn: 'วันที่ตกลง',
    dueOn: 'กำหนดชำระ (ถ้ามี)', rentalFrom: 'วันแรกที่ให้เช่า', rentalThrough: 'วันสุดท้ายที่ให้เช่า', send: 'ส่งขออนุมัติ', cancelForm: 'ปิด', AGREEMENT: 'ข้อตกลงหรือเอกสารการขาย', TRANSFER_SLIP: 'สลิปโอนเงิน',
    CHEQUE_COPY: 'สำเนาเช็ค', CHEQUE_CLEARANCE: 'หลักฐานว่าเช็คผ่านแล้ว', COMPANY_RECEIPT: 'ใบเสร็จที่บริษัทออกให้ผู้จ่าย', WHT_CERTIFICATE: 'หนังสือรับรองการหักภาษี ณ ที่จ่าย', RETURN_PROOF: 'หลักฐานว่าเงินถูกคืน',
    optional: 'ถ้ามี', SUBMITTED: 'รออนุมัติ', APPROVED: 'อนุมัติแล้ว ยังไม่ได้รับเงิน', RECEIVED: 'ได้รับเงินแล้ว', REJECTED: 'ไม่อนุมัติ', CANCELLED: 'ถอนรายการแล้ว', certificate: 'ยังขาดหนังสือรับรองการหักภาษี ณ ที่จ่าย',
    ownRecord: 'คุณเป็นผู้บันทึกรายการนี้ ต้องให้ผู้อื่นพิจารณา', next: 'ขั้นตอนถัดไป', approve: 'อนุมัติ', reject: 'ไม่อนุมัติ', cancel: 'ถอนรายการ', receive: 'บันทึกการรับเงิน', papers: 'เพิ่มเอกสาร',
    return: 'บันทึกเงินที่ถูกคืน', method: 'วิธีรับเงิน', TRANSFER: 'โอนเงิน', CHEQUE: 'เช็ค', CASH: 'เงินสด', date: 'วันที่ได้รับเงิน', reference: 'เลขอ้างอิงหรือเลขที่เช็ค', withheld: 'ภาษีที่ผู้จ่ายหักไว้ (ใส่ 0 ถ้าไม่มี)',
    net: 'เงินที่ได้รับ', reason: 'เหตุผล', backInfo: 'รายการนี้จะกลับไปเป็นยอดรอรับ และบันทึกรับเงินใหม่ได้', confirm: 'โปรดยืนยัน', SUBMIT: 'บันทึก', APPROVE: 'อนุมัติ', REJECT: 'ไม่อนุมัติ', CANCEL: 'ถอนรายการ',
    RECEIVE: 'รับเงิน', PAPERS: 'เพิ่มเอกสาร', RETURN: 'เงินถูกคืน', project: 'โครงการ', projects: 'กำลังโหลดโครงการ', records: 'กำลังโหลดรายการ', retry: 'ลองอีกครั้ง',
    uncertain: 'หากไม่แน่ใจว่าบันทึกสำเร็จหรือไม่ ให้ส่งข้อมูลเดิมอีกครั้ง ระบบจะไม่บันทึกซ้ำ', noAccess: 'ต้องมีสิทธิ์ดูเอกสารจึงจะแนบได้', pick: 'เลือกเอกสารของโครงการ', orUpload: 'หรืออัปโหลดด้านล่าง',
    type: 'ประเภทเอกสารสำหรับ', upload: 'อัปโหลด',
  },
  'zh-TW': {
    title: '其他收入', intro: '公司在工程合約以外的收入：廢料或剩餘材料、出租、舊資產與其他服務。這不是客戶發票，也不會變更庫存或設備清單。', none: '此專案沒有其他收入。', add: '登錄其他收入', kind: '收入類別', SCRAP: '廢料或剩餘材料', RENTAL: '工具或設備出租', ASSET: '出售舊資產', SERVICE: '合約外服務', payerName: '付款人',
    payerTaxId: '付款人稅籍編號（如有）', payerAddress: '付款人地址（如需要）', description: '出售、出租或服務內容', amount: '約定金額（泰銖）', agreedOn: '約定日期', dueOn: '付款期限（如有）', rentalFrom: '出租首日', rentalThrough: '出租末日', send: '送出核准', cancelForm: '關閉',
    AGREEMENT: '協議或銷售文件', TRANSFER_SLIP: '轉帳單', CHEQUE_COPY: '支票影本', CHEQUE_CLEARANCE: '支票兌現證明', COMPANY_RECEIPT: '開給付款人的收據', WHT_CERTIFICATE: '扣繳憑單', RETURN_PROOF: '款項退回證明', optional: '如有', SUBMITTED: '等待核准', APPROVED: '已核准，尚未收款',
    RECEIVED: '已收款', REJECTED: '已駁回', CANCELLED: '已撤回', certificate: '尚缺扣繳憑單', ownRecord: '此筆由您登錄，須由他人決定。', next: '下一步', approve: '核准', reject: '駁回', cancel: '撤回', receive: '登錄收款', papers: '補充文件', return: '登錄款項退回', method: '收款方式',
    TRANSFER: '銀行轉帳', CHEQUE: '支票', CASH: '現金', date: '收款日期', reference: '參考號或支票號碼', withheld: '付款人扣繳稅款（若無請填 0）', net: '實收金額', reason: '原因', backInfo: '此筆收入將恢復為待收，並可再次登錄收款。', confirm: '請確認', SUBMIT: '已登錄', APPROVE: '已核准',
    REJECT: '已駁回', CANCEL: '已撤回', RECEIVE: '已收款', PAPERS: '已補充文件', RETURN: '款項退回', project: '專案', projects: '載入專案中', records: '載入紀錄中', retry: '重試', uncertain: '若不確定結果，請再次送出相同資料，系統不會重複記錄。', noAccess: '您需要文件檢視權限才能附上', pick: '選擇專案文件',
    orUpload: '或於下方上傳', type: '文件類型：', upload: '上傳',
  } };
