import type { Locale } from '../role-ui/role-workspace-i18n';

export type ReceiptAction = 'save' | 'complete' | 'reopen';
export const papers = ['PAYMENT_EVIDENCE', 'CHEQUE_COPY', 'CHEQUE_CLEARANCE', 'COMPANY_RECEIPT', 'DEDUCTION_DETAILS'] as const;
export type PaperKind = typeof papers[number];
export type Missing = 'METHOD' | PaperKind | 'DEDUCTION_DECISION' | 'TAX_DECISION' | 'WHT_CERTIFICATE' | 'ALLOCATION';
export type Deduction = { kind: 'RETENTION' | 'OTHER'; amount: string; reason: string };
export type ReceiptDetails = { method: Method | null; receiptNumber: string | null; receiptDate: string | null; chequeNumber: string | null; chequeClearedOn: string | null; deductions: Deduction[] | null };
export type Method = 'TRANSFER' | 'CHEQUE' | 'OTHER';
/** deducted: '' until someone says yes or no. */
export type ReceiptForm = { method: Method | ''; receiptNumber: string; receiptDate: string; chequeNumber: string; chequeClearedOn: string; deducted: '' | 'yes' | 'no'; deductions: Deduction[]; files: Readonly<Partial<Record<PaperKind, string>>> };
export const emptyDeduction: Deduction = { kind: 'RETENTION', amount: '', reason: '' };

/** A paper that was archived, detached or changed is not carried into the next save. */
export function receiptForm(details: ReceiptDetails | null, evidence: ReadonlyArray<{ kind: string; documentId: string; current?: boolean }>): ReceiptForm {
  const deductions = details?.deductions ?? null;
  return { method: details?.method ?? '', receiptNumber: details?.receiptNumber ?? '', receiptDate: details?.receiptDate ?? '', chequeNumber: details?.chequeNumber ?? '', chequeClearedOn: details?.chequeClearedOn ?? '',
    deducted: !deductions ? '' : deductions.length ? 'yes' : 'no', deductions: deductions?.length ? deductions : [emptyDeduction], files: Object.fromEntries(evidence.filter(row => row.current !== false).map(row => [row.kind, row.documentId])) };
}
/** The papers this receipt needs, given how it was paid and what was deducted. */
export const papersFor = (form: ReceiptForm): PaperKind[] => [...(form.method === 'CHEQUE' ? ['CHEQUE_COPY', 'CHEQUE_CLEARANCE'] as const : ['PAYMENT_EVIDENCE'] as const), 'COMPANY_RECEIPT', ...(form.deducted === 'yes' ? ['DEDUCTION_DETAILS'] as const : [])];
/** What to send, or null while a started deduction is unfinished. Unfinished papers may be saved; the server says what is missing. */
export function receiptBody(form: ReceiptForm, version: number): Record<string, unknown> | null {
  const text = (value: string) => value.trim() || null, cheque = form.method === 'CHEQUE', deductions = form.deductions.map(row => ({ ...row, amount: row.amount.trim(), reason: row.reason.trim() }));
  if (form.deducted === 'yes' && deductions.some(row => !/^\d{1,13}(\.\d{1,2})?$/.test(row.amount) || Number(row.amount) <= 0 || !row.reason)) return null;
  return { expectedVersion: version, method: form.method || null, receiptNumber: text(form.receiptNumber), receiptDate: text(form.receiptDate), chequeNumber: cheque ? text(form.chequeNumber) : null, chequeClearedOn: cheque ? text(form.chequeClearedOn) : null,
    deductions: form.deducted === '' ? null : form.deducted === 'no' ? [] : deductions, evidence: papersFor(form).flatMap(kind => form.files[kind] ? [{ kind, documentId: form.files[kind] }] : []) };
}

const en = {
  title: 'Customer Receipts', intro: 'Money received from customers that still misses a paper or a decision.', none: 'Every approved receipt is complete.', partial: 'You do not see every project, so this list is not complete.', more: 'Only the oldest 500 are shown.', open: 'Open', back: 'Back to the list', retry: 'Retry',
  missing: 'Still missing', nothingMissing: 'Nothing is missing.', cancelled: 'This receipt was cancelled.', COMPLETE: 'Complete', matched: 'Matched to', method: 'How the customer paid', TRANSFER: 'Bank transfer', CHEQUE: 'Cheque', OTHER: 'Other', chequeNumber: 'Cheque number', chequeClearedOn: 'Date the cheque cleared',
  receiptNumber: 'Number of our receipt', receiptDate: 'Date of our receipt', deducted: 'Did the customer deduct retention or anything else, apart from tax?', yes: 'Yes', no: 'No', kind: 'Deduction', RETENTION: 'Retention', deductionOther: 'Other deduction', amount: 'Amount', reason: 'Details', add: 'Add a deduction', drop: 'Remove',
  tax: 'Tax withheld by the customer', noFile: 'No file attached yet', upload: 'Upload a file', fileType: 'Type of file', noAccess: 'You need document access to attach papers.', notCurrent: 'no longer on file, or changed', save: 'Save what I have', complete: 'Mark as complete', reopen: 'Reopen', note: 'Reason', history: 'History', SAVE: 'Saved', REOPEN: 'Reopened',
  uncertain: 'If the outcome is uncertain, send the same details again; it will not be recorded twice.', METHOD: 'how the customer paid', PAYMENT_EVIDENCE: 'Transfer slip or payment evidence', CHEQUE_COPY: 'Copy of the cheque', CHEQUE_CLEARANCE: 'Proof the cheque cleared', COMPANY_RECEIPT: 'Our receipt to the customer', DEDUCTION_DETAILS: 'Details of the deduction',
  DEDUCTION_DECISION: 'whether anything was deducted', TAX_DECISION: 'whether tax was withheld', WHT_CERTIFICATE: 'a current withholding certificate', ALLOCATION: 'matching the full amount to invoices',
};
export type ReceiptWords = typeof en;
export const receiptWords: Record<Locale, ReceiptWords> = { en,
  th: {
    title: 'รับเงินจากลูกค้า', intro: 'เงินที่ได้รับจากลูกค้าซึ่งยังขาดเอกสารหรือยังไม่ได้ระบุข้อมูล', none: 'รายการรับเงินที่อนุมัติแล้วครบถ้วนทุกรายการ', partial: 'คุณไม่เห็นทุกโครงการ รายการนี้จึงไม่ครบ', more: 'แสดงเฉพาะ 500 รายการที่เก่าที่สุด', open: 'เปิด', back: 'กลับไปที่รายการ', retry: 'ลองอีกครั้ง',
    missing: 'ยังขาด', nothingMissing: 'ไม่มีสิ่งที่ขาด', cancelled: 'รายการรับเงินนี้ถูกยกเลิกแล้ว', COMPLETE: 'ครบถ้วน', matched: 'จับคู่กับ', method: 'ลูกค้าจ่ายด้วยวิธีใด', TRANSFER: 'โอนเงิน', CHEQUE: 'เช็ค', OTHER: 'อื่น ๆ', chequeNumber: 'เลขที่เช็ค', chequeClearedOn: 'วันที่เช็คผ่าน',
    receiptNumber: 'เลขที่ใบเสร็จของบริษัท', receiptDate: 'วันที่ในใบเสร็จของบริษัท', deducted: 'ลูกค้าหักเงินประกันผลงานหรือรายการอื่นหรือไม่ (ไม่รวมภาษี)', yes: 'มี', no: 'ไม่มี', kind: 'รายการหัก', RETENTION: 'เงินประกันผลงาน', deductionOther: 'รายการหักอื่น', amount: 'จำนวนเงิน', reason: 'รายละเอียด', add: 'เพิ่มรายการหัก', drop: 'ลบ',
    tax: 'ภาษีที่ลูกค้าหัก ณ ที่จ่าย', noFile: 'ยังไม่มีไฟล์แนบ', upload: 'อัปโหลดไฟล์', fileType: 'ประเภทไฟล์', noAccess: 'ต้องมีสิทธิ์ดูเอกสารจึงจะแนบเอกสารได้', notCurrent: 'ไม่มีในแฟ้มแล้ว หรือมีการเปลี่ยนแปลง', save: 'บันทึกเท่าที่มี', complete: 'ยืนยันว่าครบถ้วน', reopen: 'เปิดแก้ไขอีกครั้ง', note: 'เหตุผล', history: 'ประวัติ', SAVE: 'บันทึกแล้ว', REOPEN: 'เปิดแก้ไขแล้ว',
    uncertain: 'หากไม่แน่ใจว่าบันทึกสำเร็จหรือไม่ ให้ส่งข้อมูลเดิมอีกครั้ง ระบบจะไม่บันทึกซ้ำ', METHOD: 'วิธีที่ลูกค้าจ่าย', PAYMENT_EVIDENCE: 'สลิปโอนเงินหรือหลักฐานการจ่าย', CHEQUE_COPY: 'สำเนาเช็ค', CHEQUE_CLEARANCE: 'หลักฐานว่าเช็คผ่านแล้ว', COMPANY_RECEIPT: 'ใบเสร็จที่บริษัทออกให้ลูกค้า', DEDUCTION_DETAILS: 'รายละเอียดการหักเงิน',
    DEDUCTION_DECISION: 'มีการหักเงินหรือไม่', TAX_DECISION: 'มีการหักภาษีหรือไม่', WHT_CERTIFICATE: 'หนังสือรับรองการหักภาษีฉบับปัจจุบัน', ALLOCATION: 'การจับคู่ยอดเต็มกับใบแจ้งหนี้',
  },
  'zh-TW': {
    title: '客戶收款', intro: '已收到客戶款項，但仍缺文件或尚未確認的項目。', none: '所有已核准的收款都已齊全。', partial: '您看不到所有專案，因此此清單並不完整。', more: '僅顯示最早的 500 筆。', open: '開啟', back: '返回清單', retry: '重試',
    missing: '尚缺', nothingMissing: '沒有缺少任何項目。', cancelled: '此收款已取消。', COMPLETE: '齊全', matched: '沖銷', method: '客戶付款方式', TRANSFER: '銀行轉帳', CHEQUE: '支票', OTHER: '其他', chequeNumber: '支票號碼', chequeClearedOn: '支票兌現日期',
    receiptNumber: '本公司收據號碼', receiptDate: '本公司收據日期', deducted: '除稅款外，客戶是否扣除保留款或其他款項？', yes: '是', no: '否', kind: '扣款', RETENTION: '保留款', deductionOther: '其他扣款', amount: '金額', reason: '說明', add: '新增扣款', drop: '移除',
    tax: '客戶扣繳的稅款', noFile: '尚未附上檔案', upload: '上傳檔案', fileType: '檔案類型', noAccess: '您需要文件檢視權限才能附上文件。', notCurrent: '已不在檔案中，或已變更', save: '先儲存現有資料', complete: '標記為齊全', reopen: '重新開啟', note: '原因', history: '紀錄', SAVE: '已儲存', REOPEN: '已重新開啟',
    uncertain: '若不確定結果，請再次送出相同資料，系統不會重複記錄。', METHOD: '客戶付款方式', PAYMENT_EVIDENCE: '轉帳單或付款證明', CHEQUE_COPY: '支票影本', CHEQUE_CLEARANCE: '支票兌現證明', COMPANY_RECEIPT: '開給客戶的收據', DEDUCTION_DETAILS: '扣款明細',
    DEDUCTION_DECISION: '是否有扣款', TAX_DECISION: '是否有扣繳稅款', WHT_CERTIFICATE: '目前有效的扣繳憑單', ALLOCATION: '將全額沖銷至發票',
  } };
