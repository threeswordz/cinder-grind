import type { Locale } from '../role-ui/role-workspace-i18n';

export type ProofAction = 'send' | 'cash' | 'confirm' | 'fail';
export const proofFiles = { send: ['TRANSFER_SLIP'], cash: ['SIGNED_VOUCHER', 'RECIPIENT_RECEIPT'], confirm: ['BANK_CONFIRMATION', 'RECIPIENT_PROOF'], fail: ['FAILURE_PROOF'] } as const satisfies Record<ProofAction, readonly string[]>;
export type ProofForm = { date: string; reference: string; recipientName: string; note: string; files: Readonly<Record<string, string>> };
export const emptyProofForm: ProofForm = { date: '', reference: '', recipientName: '', note: '', files: {} };

const en = {
  title: 'Transfer or cash', none: 'Not recorded as paid yet.', SENT: 'Transferred, waiting for confirmation', COMPLETED: 'Paid, with evidence', FAILED: 'Transfer failed', nextStep: 'Next payment step',
  send: 'Record bank transfer', cash: 'Record cash payment', confirm: 'Confirm transfer received', fail: 'Record failed transfer',
  sendDate: 'Transfer date', cashDate: 'Date paid', confirmDate: 'Date confirmed', reference: 'Bank transfer reference', recipientName: 'Who received the cash', cashNote: 'Payment details', failNote: 'Why the transfer failed', note: 'Note (optional)',
  TRANSFER_SLIP: 'Transfer slip', SIGNED_VOUCHER: 'Signed payment voucher', RECIPIENT_RECEIPT: 'Recipient receipt', BANK_CONFIRMATION: 'Bank statement or debit confirmation', RECIPIENT_PROOF: 'Receipt or message from the recipient', FAILURE_PROOF: 'Evidence of the failed transfer',
  failWarning: 'This also cancels the payment, so the amount becomes unpaid again.', noAccess: 'You need document access to attach the required evidence.', upload: 'Upload the evidence under payment documents first.', retry: 'Retry',
  uncertain: 'If the outcome is uncertain, send the same details again; it will not be recorded twice.', SEND: 'Transferred', CASH: 'Paid in cash', CONFIRM: 'Confirmed', FAIL: 'Failed',
};
export type ProofWords = typeof en;
export const proofWords: Record<Locale, ProofWords> = { en,
  th: {
    title: 'โอนเงินหรือเงินสด', none: 'ยังไม่มีการบันทึกการจ่ายเงิน', SENT: 'โอนแล้ว รอการยืนยัน', COMPLETED: 'จ่ายแล้ว มีหลักฐานครบ', FAILED: 'โอนไม่สำเร็จ', nextStep: 'ขั้นตอนการจ่ายเงินถัดไป',
    send: 'บันทึกการโอนเงิน', cash: 'บันทึกการจ่ายเงินสด', confirm: 'ยืนยันว่าผู้รับได้รับเงินแล้ว', fail: 'บันทึกการโอนไม่สำเร็จ',
    sendDate: 'วันที่โอน', cashDate: 'วันที่จ่าย', confirmDate: 'วันที่ยืนยัน', reference: 'เลขอ้างอิงการโอน', recipientName: 'ชื่อผู้รับเงินสด', cashNote: 'รายละเอียดการจ่ายเงิน', failNote: 'สาเหตุที่โอนไม่สำเร็จ', note: 'หมายเหตุ (ไม่บังคับ)',
    TRANSFER_SLIP: 'สลิปโอนเงิน', SIGNED_VOUCHER: 'ใบสำคัญจ่ายที่ลงนามแล้ว', RECIPIENT_RECEIPT: 'ใบเสร็จจากผู้รับเงิน', BANK_CONFIRMATION: 'รายการเดินบัญชีหรือหลักฐานการตัดบัญชี', RECIPIENT_PROOF: 'ใบเสร็จหรือข้อความยืนยันจากผู้รับ', FAILURE_PROOF: 'หลักฐานการโอนไม่สำเร็จ',
    failWarning: 'รายการจ่ายเงินนี้จะถูกยกเลิกด้วย และยอดจะกลับเป็นค้างจ่าย', noAccess: 'ต้องมีสิทธิ์ดูเอกสารจึงจะแนบหลักฐานได้', upload: 'โปรดอัปโหลดหลักฐานในเอกสารของรายการจ่ายเงินก่อน', retry: 'ลองอีกครั้ง',
    uncertain: 'หากไม่แน่ใจว่าบันทึกสำเร็จหรือไม่ ให้ส่งข้อมูลเดิมอีกครั้ง ระบบจะไม่บันทึกซ้ำ', SEND: 'โอนแล้ว', CASH: 'จ่ายเงินสดแล้ว', CONFIRM: 'ยืนยันแล้ว', FAIL: 'ไม่สำเร็จ',
  },
  'zh-TW': {
    title: '轉帳或現金', none: '尚未記錄付款。', SENT: '已轉帳，等待確認', COMPLETED: '已付款，證明齊全', FAILED: '轉帳失敗', nextStep: '下一個付款步驟',
    send: '記錄銀行轉帳', cash: '記錄現金付款', confirm: '確認收款人已收到', fail: '記錄轉帳失敗',
    sendDate: '轉帳日期', cashDate: '付款日期', confirmDate: '確認日期', reference: '銀行轉帳參考號', recipientName: '現金收款人姓名', cashNote: '付款詳情', failNote: '轉帳失敗原因', note: '備註（選填）',
    TRANSFER_SLIP: '轉帳單', SIGNED_VOUCHER: '已簽署的付款憑單', RECIPIENT_RECEIPT: '收款人收據', BANK_CONFIRMATION: '銀行對帳單或扣款確認', RECIPIENT_PROOF: '收款人收據或確認訊息', FAILURE_PROOF: '轉帳失敗證明',
    failWarning: '此操作也會取消該筆付款，金額將恢復為未付。', noAccess: '您需要文件檢視權限才能附上證明。', upload: '請先在付款文件中上傳證明。', retry: '重試',
    uncertain: '若不確定結果，請再次送出相同資料，系統不會重複記錄。', SEND: '已轉帳', CASH: '已付現金', CONFIRM: '已確認', FAIL: '失敗',
  } };

/** What to send, or null while something required is missing. The server checks everything again. */
export function proofBody(action: ProofAction, form: ProofForm, version: number): Record<string, unknown> | null {
  const note = form.note.trim(), kinds = proofFiles[action];
  if (kinds.some(kind => !form.files[kind]) || action !== 'fail' && !/^\d{4}-\d{2}-\d{2}$/.test(form.date) || (action === 'cash' || action === 'fail') && !note) return null;
  if (action === 'send' && !form.reference.trim() || action === 'cash' && !form.recipientName.trim()) return null;
  return { expectedVersion: version, ...(note ? { note } : {}), ...(action === 'fail' ? {} : { date: form.date }), ...(action === 'send' ? { reference: form.reference.trim() } : {}), ...(action === 'cash' ? { recipientName: form.recipientName.trim() } : {}),
    evidence: kinds.map(kind => ({ kind, documentId: form.files[kind] })) };
}
