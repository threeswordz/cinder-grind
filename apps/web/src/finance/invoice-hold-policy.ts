import type { Locale } from '../role-ui/role-workspace-i18n';

export type HoldAction = 'correct' | 'return' | 'release';
export type HoldDifference = 'QUANTITY' | 'PRICE';
export type HoldLine = { lineNo: number; description: string; amount: string; order: { number: string; quantity: string; unitPrice: string; uom: string; amount: string } | null;
  receipt: { number: string; quantity: string; uom: string; amountAtOrderPrice: string | null; difference: string | null } | null };
export const correctionKinds = ['CORRECTED_INVOICE', 'PURCHASE_ORDER', 'GOODS_RECEIPT', 'CONFIRMATION'] as const;
export type HoldForm = { note: string; files: Readonly<Record<string, string>>; differences: readonly HoldDifference[] };
export const emptyHoldForm: HoldForm = { note: '', files: {}, differences: [] };

const en = {
  title: 'Supplier invoice holds', intro: 'Put an invoice on hold when its quantity or price does not match the order or the receipt. It cannot be approved or paid until Accounting has rechecked the correction.',
  place: 'Put an invoice on hold', invoice: 'Supplier invoice', difference: 'What does not match', QUANTITY: 'Quantity', PRICE: 'Price', reason: 'What is wrong', hold: 'Put on hold', cancel: 'Cancel',
  none: 'No invoice is on hold for this project.', truncated: 'Only part of the list is shown. Open holds come first.', nextStep: 'Next step',
  HELD: 'On hold, waiting for Purchasing', CORRECTED: 'Corrected, waiting for Accounting', RELEASED: 'Released',
  correct: 'Record the correction', return: 'Return to Purchasing', release: 'Release the invoice', correctNote: 'What was corrected', returnNote: 'What is still wrong', releaseNote: 'Note (optional)',
  releaseWarning: 'Check the figures above and all correction documents. After release the invoice can be approved and paid for the amount shown.',
  approvedWarning: 'This invoice is already approved, so its amount in ERP cannot be changed. Do not release it if the corrected invoice has a different amount.',
  line: 'Line', order: 'Order', receipt: 'Receipt', expected: 'Received quantity at the order price', gap: 'Invoice is different by', noSource: 'This line is not linked to an order or receipt. Compare it with the documents.', noFigure: 'The units differ, so no figure is worked out.',
  ORIGINAL_INVOICE: 'Invoice as received (optional)', CORRECTED_INVOICE: 'Corrected supplier invoice', PURCHASE_ORDER: 'Matching purchase order', GOODS_RECEIPT: 'Matching goods receipt', CONFIRMATION: 'Confirmation of the price or quantity',
  HOLD: 'On hold', CORRECT: 'Correction recorded', RETURN: 'Returned to Purchasing', RELEASE: 'Released by Accounting',
};
export type HoldWords = typeof en;
export const holdWords: Record<Locale, HoldWords> = { en,
  th: {
    title: 'ระงับใบแจ้งหนี้ผู้ขาย', intro: 'ระงับใบแจ้งหนี้เมื่อจำนวนหรือราคาไม่ตรงกับใบสั่งซื้อหรือใบรับของ จะอนุมัติหรือจ่ายเงินไม่ได้จนกว่าฝ่ายบัญชีจะตรวจสอบการแก้ไขแล้ว',
    place: 'ระงับใบแจ้งหนี้', invoice: 'ใบแจ้งหนี้ผู้ขาย', difference: 'รายการที่ไม่ตรงกัน', QUANTITY: 'จำนวน', PRICE: 'ราคา', reason: 'ปัญหาที่พบ', hold: 'ระงับ', cancel: 'ยกเลิก',
    none: 'ไม่มีใบแจ้งหนี้ที่ถูกระงับในโครงการนี้', truncated: 'แสดงเพียงบางส่วน โดยแสดงรายการที่ยังระงับอยู่ก่อน', nextStep: 'ขั้นตอนถัดไป',
    HELD: 'ถูกระงับ รอฝ่ายจัดซื้อ', CORRECTED: 'แก้ไขแล้ว รอฝ่ายบัญชี', RELEASED: 'ปลดระงับแล้ว',
    correct: 'บันทึกการแก้ไข', return: 'ส่งกลับฝ่ายจัดซื้อ', release: 'ปลดระงับใบแจ้งหนี้', correctNote: 'สิ่งที่แก้ไข', returnNote: 'สิ่งที่ยังไม่ถูกต้อง', releaseNote: 'หมายเหตุ (ไม่บังคับ)',
    releaseWarning: 'โปรดตรวจสอบตัวเลขด้านบนและเอกสารการแก้ไขทั้งหมด เมื่อปลดระงับแล้ว ใบแจ้งหนี้จะอนุมัติและจ่ายเงินได้ตามยอดที่แสดง',
    approvedWarning: 'ใบแจ้งหนี้นี้อนุมัติแล้ว จึงแก้ไขยอดใน ERP ไม่ได้ ห้ามปลดระงับหากใบแจ้งหนี้ฉบับแก้ไขมียอดต่างออกไป',
    line: 'รายการ', order: 'ใบสั่งซื้อ', receipt: 'ใบรับของ', expected: 'จำนวนที่รับตามราคาสั่งซื้อ', gap: 'ใบแจ้งหนี้ต่างไป', noSource: 'รายการนี้ไม่ได้เชื่อมกับใบสั่งซื้อหรือใบรับของ โปรดเทียบกับเอกสาร', noFigure: 'หน่วยไม่ตรงกัน จึงไม่คำนวณตัวเลข',
    ORIGINAL_INVOICE: 'ใบแจ้งหนี้ฉบับที่ได้รับ (ไม่บังคับ)', CORRECTED_INVOICE: 'ใบแจ้งหนี้ฉบับแก้ไขจากผู้ขาย', PURCHASE_ORDER: 'ใบสั่งซื้อที่ตรงกัน', GOODS_RECEIPT: 'ใบรับของที่ตรงกัน', CONFIRMATION: 'หลักฐานยืนยันราคาหรือจำนวน',
    HOLD: 'ระงับ', CORRECT: 'บันทึกการแก้ไขแล้ว', RETURN: 'ส่งกลับฝ่ายจัดซื้อ', RELEASE: 'ฝ่ายบัญชีปลดระงับ',
  },
  'zh-TW': {
    title: '供應商發票暫停', intro: '發票的數量或價格與採購單或收貨單不符時，請暫停該發票。會計重新核對更正內容之前，無法核准或付款。',
    place: '暫停發票', invoice: '供應商發票', difference: '不符項目', QUANTITY: '數量', PRICE: '價格', reason: '問題說明', hold: '暫停', cancel: '取消',
    none: '此專案沒有暫停中的發票。', truncated: '僅顯示部分清單，未解除的項目優先顯示。', nextStep: '下一步',
    HELD: '暫停中，等待採購處理', CORRECTED: '已更正，等待會計核對', RELEASED: '已解除',
    correct: '記錄更正', return: '退回採購', release: '解除暫停', correctNote: '更正內容', returnNote: '仍有問題之處', releaseNote: '備註（選填）',
    releaseWarning: '請核對以上數字及所有更正文件。解除後，發票即可依顯示金額核准及付款。',
    approvedWarning: '此發票已核准，ERP 中的金額無法變更。若更正後的發票金額不同，請勿解除。',
    line: '項目', order: '採購單', receipt: '收貨單', expected: '收貨數量按採購單價計算', gap: '發票差額', noSource: '此項目未連結採購單或收貨單，請與文件核對。', noFigure: '單位不同，因此不計算金額。',
    ORIGINAL_INVOICE: '收到的原始發票（選填）', CORRECTED_INVOICE: '更正後的供應商發票', PURCHASE_ORDER: '相符的採購單', GOODS_RECEIPT: '相符的收貨單', CONFIRMATION: '價格或數量確認證明',
    HOLD: '暫停', CORRECT: '已記錄更正', RETURN: '已退回採購', RELEASE: '會計已解除',
  } };

/** What to send, or null while something required is missing. The server checks everything again. */
export function holdBody(form: HoldForm, version: number): Record<string, unknown> | null {
  if (!form.note.trim() || !form.differences.length) return null;
  return { expectedVersion: version, note: form.note.trim(), differences: (['QUANTITY', 'PRICE'] as const).filter(row => form.differences.includes(row)),
    evidence: form.files.ORIGINAL_INVOICE ? [{ kind: 'ORIGINAL_INVOICE', documentId: form.files.ORIGINAL_INVOICE }] : [] };
}
export function holdStepBody(action: HoldAction, form: HoldForm, version: number, reviewPin: string): Record<string, unknown> | null {
  const note = form.note.trim(), base = { expectedVersion: version, ...(note ? { note } : {}) };
  if (action === 'release') return { ...base, reviewPin };
  if (!note) return null;
  if (action === 'return') return base;
  return correctionKinds.every(kind => form.files[kind]) ? { ...base, evidence: correctionKinds.map(kind => ({ kind, documentId: form.files[kind] })) } : null;
}
