import type { Locale } from '../role-ui/role-workspace-i18n';

export const lenderKinds = ['DIRECTOR', 'LENDER', 'PERSON'] as const;
export const borrowingMethods = ['TRANSFER', 'CHEQUE', 'CASH'] as const;
export type LenderKind = typeof lenderKinds[number];
export type BorrowingMethod = typeof borrowingMethods[number];
export type BorrowingState = 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export type ReceiptState = 'RECORDED' | 'CONFIRMED' | 'REFUSED' | 'WITHDRAWN' | 'RETURNED';
export type AgreementAction = 'approve' | 'reject' | 'cancel' | 'receive';
export type ReceiptAction = 'confirm' | 'refuse' | 'withdraw' | 'return';
export type BorrowingAction = AgreementAction | ReceiptAction;
type User = { id: string; permissions: readonly string[] };
export type ReceiptFacts = { state: ReceiptState; method: BorrowingMethod; recordedBy: { id: string } };
export type BorrowingFacts = { state: BorrowingState; remaining: string; preparedBy: { id: string }; receipts: readonly ReceiptFacts[] };
type PaperKind = 'AGREEMENT' | 'TRANSFER_SLIP' | 'CHEQUE_COPY' | 'CHEQUE_CLEARANCE' | 'COMPANY_RECEIPT' | 'RETURN_PROOF';
type Paper = { kind: PaperKind; optional: boolean };
type Files = Readonly<Partial<Record<PaperKind, string>>>;

// Display only; the server applies the same rules again.
const can = (user: User, name: string) => user.permissions.includes('finance.borrowing.' + name);
export function borrowingActions(row: BorrowingFacts, user: User): AgreementAction[] {
  const actions: AgreementAction[] = [], money = row.receipts.some(item => item.state === 'RECORDED' || item.state === 'CONFIRMED');
  if (row.state === 'SUBMITTED' && row.preparedBy.id !== user.id && can(user, 'approve')) actions.push('approve', 'reject');
  if (row.state === 'APPROVED' && Number(row.remaining) > 0 && can(user, 'receive')) actions.push('receive');
  if ((row.state === 'SUBMITTED' || row.state === 'APPROVED' && !money) && can(user, 'prepare')) actions.push('cancel');
  return actions;
}
export function receiptActions(row: ReceiptFacts, user: User): ReceiptAction[] {
  const actions: ReceiptAction[] = [];
  if (row.state === 'RECORDED' && row.recordedBy.id !== user.id && can(user, 'approve')) actions.push('confirm', 'refuse');
  if (row.state === 'RECORDED' && can(user, 'receive')) actions.push('withdraw');
  if (row.state === 'CONFIRMED' && row.method !== 'CASH' && can(user, 'receive')) actions.push('return');
  return actions;
}
/** This person could decide, but recorded it themselves. */
export const waitsForOther = (state: string, by: { id: string }, user: User) => (state === 'SUBMITTED' || state === 'RECORDED') && by.id === user.id && can(user, 'approve');
export function borrowingPapers(action: BorrowingAction | 'create', method: BorrowingMethod | ''): Paper[] {
  const need = (...kinds: PaperKind[]) => kinds.map(kind => ({ kind, optional: false }));
  if (action === 'create') return need('AGREEMENT');
  if (action === 'return') return need('RETURN_PROOF');
  if (action !== 'receive' || !method) return [];
  return method === 'CASH' ? need('COMPANY_RECEIPT') : [...(method === 'CHEQUE' ? need('CHEQUE_COPY', 'CHEQUE_CLEARANCE') : need('TRANSFER_SLIP')), { kind: 'COMPANY_RECEIPT', optional: true }];
}
const evidence = (papers: readonly Paper[], files: Files) => papers.some(paper => !paper.optional && !files[paper.kind]) ? null : papers.flatMap(paper => files[paper.kind] ? [{ kind: paper.kind, documentId: files[paper.kind]! }] : []);
const satang = (value: string) => { const match = /^(\d{1,16})(?:\.(\d{1,2}))?$/.exec(value); return match ? BigInt(match[1]! + (match[2] ?? '').padEnd(2, '0')) : null; };
export type NewBorrowing = { lenderKind: LenderKind | ''; lenderName: string; lenderTaxId: string; lenderAddress: string; agreementReference: string; agreedOn: string; purpose: string; principal: string; interest: '' | 'yes' | 'no'; interestTerms: string; files: Files };
/** Interest starts unanswered: interest-free is a person's answer, not a default. */
export const emptyBorrowing: NewBorrowing = { lenderKind: '', lenderName: '', lenderTaxId: '', lenderAddress: '', agreementReference: '', agreedOn: '', purpose: '', principal: '', interest: '', interestTerms: '', files: {} };
export function borrowingBody(form: NewBorrowing): Record<string, unknown> | null {
  const papers = evidence(borrowingPapers('create', ''), form.files), text = (value: string) => value.trim() || null;
  if (!papers || !form.lenderKind || !text(form.lenderName) || !text(form.agreementReference) || !form.agreedOn || !text(form.purpose) || !satang(form.principal) || !form.interest || form.interest === 'yes' && !text(form.interestTerms)) return null;
  return { lenderKind: form.lenderKind, lenderName: text(form.lenderName), lenderTaxId: text(form.lenderTaxId), lenderAddress: text(form.lenderAddress), agreementReference: text(form.agreementReference), agreedOn: form.agreedOn, purpose: text(form.purpose),
    principal: form.principal, interestBearing: form.interest === 'yes', interestTerms: form.interest === 'yes' ? text(form.interestTerms) : null, evidence: papers };
}
export type BorrowingStep = { amount: string; method: BorrowingMethod | ''; date: string; reference: string; reason: string; files: Files };
export const emptyBorrowingStep: BorrowingStep = { amount: '', method: '', date: '', reference: '', reason: '', files: {} };
export const needsReason = (action: BorrowingAction) => ['reject', 'cancel', 'refuse', 'withdraw', 'return'].includes(action);
export function borrowingStepBody(action: BorrowingAction, version: number, remaining: string, receiptId: string | null, form: BorrowingStep): Record<string, unknown> | null {
  const list = borrowingPapers(action, form.method), papers = evidence(list, form.files), head = { expectedVersion: version, ...(receiptId ? { receiptId } : {}), ...(list.length ? { evidence: papers } : {}) };
  if (!papers) return null;
  if (needsReason(action)) return form.reason.trim() ? { ...head, reason: form.reason.trim() } : null;
  if (action !== 'receive') return head;
  const amount = satang(form.amount), left = satang(remaining);
  if (!amount || left === null || amount > left || !form.method || !form.date || form.method !== 'CASH' && !form.reference.trim()) return null;
  return { ...head, amount: form.amount, method: form.method, date: form.date, reference: form.reference.trim() || null };
}

const en = {
  title: 'Company Borrowing', intro: 'Money the company borrows from a director, a finance company or an individual. It is a debt, never income. Only people with this right see these records and papers.',
  notYet: 'Repayments, payment schedules and interest amounts are not recorded here yet.', none: 'No borrowing recorded.', add: 'Record a borrowing agreement', lenderKind: 'Kind of lender', DIRECTOR: 'Director', LENDER: 'Finance company', PERSON: 'Individual',
  lenderName: 'Lender', lenderTaxId: 'Lender tax number, if any', lenderAddress: 'Lender address, if needed', agreementReference: 'Agreement number or name', agreedOn: 'Date of the agreement', purpose: 'What the money is for', principal: 'Amount borrowed (THB)',
  interest: 'Does the agreement have interest?', yes: 'Yes', no: 'No, interest-free', interestTerms: 'Interest terms, exactly as written in the agreement', send: 'Send for approval', cancelForm: 'Close',
  AGREEMENT: 'Signed agreement', TRANSFER_SLIP: 'Transfer slip', CHEQUE_COPY: 'Copy of the cheque', CHEQUE_CLEARANCE: 'Proof the cheque cleared', COMPANY_RECEIPT: 'Our receipt to the lender', RETURN_PROOF: 'Proof the money went back', optional: 'if any',
  SUBMITTED: 'Waiting for approval', APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Withdrawn', RECORDED: 'Waiting for confirmation', CONFIRMED: 'Received', REFUSED: 'Refused', WITHDRAWN: 'Withdrawn', RETURNED: 'Went back',
  received: 'Received', remaining: 'Not received yet', ownRecord: 'You recorded this, so someone else must decide it.', next: 'Next step', approve: 'Approve', reject: 'Reject', cancel: 'Withdraw', receive: 'Record money received',
  confirm: 'Confirm the money arrived', refuse: 'Refuse', withdraw: 'Withdraw', return: 'Record money that went back', amount: 'Amount received (THB)', method: 'Received by', TRANSFER: 'Bank transfer', CHEQUE: 'Cheque', CASH: 'Cash', date: 'Date received',
  reference: 'Reference or cheque number', reason: 'Reason', sure: 'Please confirm', SUBMIT: 'Recorded', APPROVE: 'Approved', REJECT: 'Rejected', CANCEL: 'Withdrawn', RECEIVE: 'Money recorded', CONFIRM: 'Money confirmed', REFUSE: 'Money refused', WITHDRAW: 'Money record withdrawn', RETURN: 'Money went back',
  records: 'Loading records', retry: 'Retry', uncertain: 'If the outcome is uncertain, send the same details again; it will not be recorded twice.', noAccess: 'You need document access to attach', pick: 'Choose a private borrowing document', orUpload: 'or upload one below', type: 'Document type for', upload: 'Upload',
};
export type BorrowingWords = typeof en;
export const borrowingWords: Record<Locale, BorrowingWords> = { en,
  th: {
    title: 'เงินกู้ยืมของบริษัท', intro: 'เงินที่บริษัทกู้ยืมจากกรรมการ บริษัทเงินทุน หรือบุคคลธรรมดา รายการนี้เป็นหนี้ ไม่ใช่รายได้ เฉพาะผู้มีสิทธิ์เท่านั้นที่เห็นรายการและเอกสารเหล่านี้', notYet: 'ยังไม่สามารถบันทึกการชำระคืน ตารางผ่อนชำระ และจำนวนดอกเบี้ยที่นี่',
    none: 'ยังไม่มีรายการกู้ยืม', add: 'บันทึกสัญญากู้ยืม', lenderKind: 'ประเภทผู้ให้กู้', DIRECTOR: 'กรรมการ', LENDER: 'บริษัทเงินทุน', PERSON: 'บุคคลธรรมดา', lenderName: 'ผู้ให้กู้', lenderTaxId: 'เลขประจำตัวผู้เสียภาษีของผู้ให้กู้ (ถ้ามี)', lenderAddress: 'ที่อยู่ผู้ให้กู้ (ถ้าจำเป็น)',
    agreementReference: 'เลขที่หรือชื่อสัญญา', agreedOn: 'วันที่ทำสัญญา', purpose: 'กู้เงินไปใช้เพื่ออะไร', principal: 'จำนวนเงินกู้ (บาท)', interest: 'สัญญามีดอกเบี้ยหรือไม่', yes: 'มี', no: 'ไม่มีดอกเบี้ย', interestTerms: 'เงื่อนไขดอกเบี้ย ตามข้อความในสัญญา', send: 'ส่งขออนุมัติ', cancelForm: 'ปิด',
    AGREEMENT: 'สัญญาที่ลงนามแล้ว', TRANSFER_SLIP: 'สลิปโอนเงิน', CHEQUE_COPY: 'สำเนาเช็ค', CHEQUE_CLEARANCE: 'หลักฐานว่าเช็คผ่านแล้ว', COMPANY_RECEIPT: 'ใบเสร็จที่บริษัทออกให้ผู้ให้กู้', RETURN_PROOF: 'หลักฐานว่าเงินถูกคืน', optional: 'ถ้ามี', SUBMITTED: 'รออนุมัติ', APPROVED: 'อนุมัติแล้ว',
    REJECTED: 'ไม่อนุมัติ', CANCELLED: 'ถอนรายการแล้ว', RECORDED: 'รอยืนยันการรับเงิน', CONFIRMED: 'ได้รับเงินแล้ว', REFUSED: 'ไม่ยืนยัน', WITHDRAWN: 'ถอนรายการแล้ว', RETURNED: 'เงินถูกคืน', received: 'ได้รับแล้ว', remaining: 'ยังไม่ได้รับ', ownRecord: 'คุณเป็นผู้บันทึกรายการนี้ ต้องให้ผู้อื่นพิจารณา',
    next: 'ขั้นตอนถัดไป', approve: 'อนุมัติ', reject: 'ไม่อนุมัติ', cancel: 'ถอนรายการ', receive: 'บันทึกการรับเงิน', confirm: 'ยืนยันว่าได้รับเงินแล้ว', refuse: 'ไม่ยืนยัน', withdraw: 'ถอนรายการ', return: 'บันทึกเงินที่ถูกคืน', amount: 'จำนวนเงินที่ได้รับ (บาท)', method: 'วิธีรับเงิน', TRANSFER: 'โอนเงิน', CHEQUE: 'เช็ค', CASH: 'เงินสด',
    date: 'วันที่ได้รับเงิน', reference: 'เลขอ้างอิงหรือเลขที่เช็ค', reason: 'เหตุผล', sure: 'โปรดยืนยัน', SUBMIT: 'บันทึก', APPROVE: 'อนุมัติ', REJECT: 'ไม่อนุมัติ', CANCEL: 'ถอนรายการ', RECEIVE: 'บันทึกการรับเงิน', CONFIRM: 'ยืนยันการรับเงิน', REFUSE: 'ไม่ยืนยันการรับเงิน', WITHDRAW: 'ถอนรายการรับเงิน', RETURN: 'เงินถูกคืน',
    records: 'กำลังโหลดรายการ', retry: 'ลองอีกครั้ง', uncertain: 'หากไม่แน่ใจว่าบันทึกสำเร็จหรือไม่ ให้ส่งข้อมูลเดิมอีกครั้ง ระบบจะไม่บันทึกซ้ำ', noAccess: 'ต้องมีสิทธิ์ดูเอกสารจึงจะแนบได้', pick: 'เลือกเอกสารการกู้ยืม (เฉพาะผู้มีสิทธิ์)', orUpload: 'หรืออัปโหลดด้านล่าง', type: 'ประเภทเอกสารสำหรับ', upload: 'อัปโหลด',
  },
  'zh-TW': {
    title: '公司借款', intro: '公司向董事、金融公司或個人借入的款項。這是債務，不是收入。只有具備此權限的人員能看到這些紀錄與文件。', notYet: '目前尚不能在此登錄還款、還款時程與利息金額。', none: '尚無借款紀錄。', add: '登錄借款協議', lenderKind: '貸款人類別', DIRECTOR: '董事', LENDER: '金融公司', PERSON: '個人',
    lenderName: '貸款人', lenderTaxId: '貸款人稅籍編號（如有）', lenderAddress: '貸款人地址（如需要）', agreementReference: '協議編號或名稱', agreedOn: '協議日期', purpose: '借款用途', principal: '借款金額（泰銖）', interest: '協議是否計息？', yes: '是', no: '否，免息', interestTerms: '利息條款（依協議原文）', send: '送出核准', cancelForm: '關閉',
    AGREEMENT: '已簽署的協議', TRANSFER_SLIP: '轉帳單', CHEQUE_COPY: '支票影本', CHEQUE_CLEARANCE: '支票兌現證明', COMPANY_RECEIPT: '開給貸款人的收據', RETURN_PROOF: '款項退回證明', optional: '如有', SUBMITTED: '等待核准', APPROVED: '已核准', REJECTED: '已駁回', CANCELLED: '已撤回',
    RECORDED: '等待確認收款', CONFIRMED: '已收款', REFUSED: '未確認', WITHDRAWN: '已撤回', RETURNED: '已退回', received: '已收金額', remaining: '尚未收到', ownRecord: '此筆由您登錄，須由他人決定。', next: '下一步', approve: '核准', reject: '駁回', cancel: '撤回', receive: '登錄收款', confirm: '確認已收到款項', refuse: '不予確認',
    withdraw: '撤回', return: '登錄款項退回', amount: '收款金額（泰銖）', method: '收款方式', TRANSFER: '銀行轉帳', CHEQUE: '支票', CASH: '現金', date: '收款日期', reference: '參考號或支票號碼', reason: '原因', sure: '請確認', SUBMIT: '已登錄', APPROVE: '已核准', REJECT: '已駁回', CANCEL: '已撤回', RECEIVE: '已登錄收款',
    CONFIRM: '已確認收款', REFUSE: '未確認收款', WITHDRAW: '已撤回收款紀錄', RETURN: '款項退回', records: '載入紀錄中', retry: '重試', uncertain: '若不確定結果，請再次送出相同資料，系統不會重複記錄。', noAccess: '您需要文件檢視權限才能附上', pick: '選擇借款專用文件', orUpload: '或於下方上傳', type: '文件類型：', upload: '上傳',
  } };
