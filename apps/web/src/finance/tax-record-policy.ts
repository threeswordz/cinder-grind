import type { Locale } from '../role-ui/role-workspace-i18n';

export type TaxKind = 'input-vat' | 'output-vat' | 'wht-paid' | 'wht-received';
export type TaxAction = 'record' | 'correct' | 'remove';
export type TaxLine = { incomeType: string; base: string; tax: string };
export type TaxDetails = { applies: false } | { applies: true; documentNumber: string; documentDate: string; reportMonth: string; base: string; tax: string; untaxed: string | null; form: string | null; lines: TaxLine[] };
export const isVat = (kind: TaxKind) => kind === 'input-vat' || kind === 'output-vat';
export const taxTarget = { 'input-vat': 'SUPPLIER_INVOICE', 'output-vat': 'CLIENT_INVOICE', 'wht-paid': 'PAYMENT', 'wht-received': 'PAYMENT' } as const;
export const taxFile = { 'input-vat': { kind: 'TAX_INVOICE', required: true }, 'output-vat': { kind: 'TAX_INVOICE', required: true }, 'wht-paid': { kind: 'SIGNED_CERTIFICATE', required: false }, 'wht-received': { kind: 'WHT_CERTIFICATE', required: true } } as const;
/** The report is read in parts, because each part has its own permission. */
export const taxReportParts = (permissions: readonly string[]) => ([['input-vat', 'finance.supplier_invoice.view'], ['output-vat', 'finance.client_invoice.view'], ['withholding', 'finance.payment.view']] as const).filter(([, code]) => permissions.includes(code)).map(([part]) => part);
export const forms = ['PND3', 'PND53', 'PND54'] as const;
export type TaxForm = { applies: boolean; documentNumber: string; documentDate: string; reportMonth: string; base: string; tax: string; untaxed: string; form: string; lines: TaxLine[]; documentId: string; note: string };
export const emptyLine: TaxLine = { incomeType: '', base: '', tax: '' };
export const emptyTaxForm: TaxForm = { applies: true, documentNumber: '', documentDate: '', reportMonth: '', base: '', tax: '', untaxed: '0.00', form: '', lines: [emptyLine], documentId: '', note: '' };

const satang = (value: string) => { const match = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(value.trim()); return match ? BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0')) : null; };
export const amountText = (value: bigint) => (value / 100n) + '.' + String(value % 100n).padStart(2, '0');
/** Copies a saved record into the form, so a correction starts from what was kept. */
export function formOf(details: TaxDetails | null, documentId = ''): TaxForm {
  if (!details) return emptyTaxForm;
  if (!details.applies) return { ...emptyTaxForm, applies: false };
  return { ...emptyTaxForm, ...details, untaxed: details.untaxed ?? '0.00', form: details.form ?? '', lines: details.lines.length ? details.lines : [emptyLine], documentId };
}
/** What still stops the paper from matching its invoice, or null. */
export function vatDifference(form: TaxForm, total: string): string | null {
  const parts = [form.base, form.tax, form.untaxed].map(satang), whole = satang(total);
  if (whole === null || parts.some(part => part === null)) return null;
  const gap = whole - parts.reduce<bigint>((sum, part) => sum + part!, 0n);
  return gap === 0n ? null : (gap < 0n ? '-' : '') + amountText(gap < 0n ? -gap : gap);
}
export const lineTotals = (lines: readonly TaxLine[]) => ({ base: amountText(lines.reduce((sum, line) => sum + (satang(line.base) ?? 0n), 0n)), tax: amountText(lines.reduce((sum, line) => sum + (satang(line.tax) ?? 0n), 0n)) });

/** What to send, or null while something is missing. The server checks everything again. */
export function taxBody(kind: TaxKind, action: TaxAction, form: TaxForm, version: number, total: string): Record<string, unknown> | null {
  const note = form.note.trim(), head = { expectedVersion: version, ...(note ? { note } : {}) };
  if ((action !== 'record' || !form.applies) && !note) return null;
  if (action === 'remove') return head;
  if (!form.applies) return { ...head, applies: false };
  const positive = (value: string) => (satang(value) ?? 0n) > 0n, file = taxFile[kind];
  if (!form.documentNumber.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(form.documentDate) || !/^\d{4}-\d{2}$/.test(form.reportMonth) || file.required && !form.documentId) return null;
  const common = { ...head, applies: true, documentNumber: form.documentNumber.trim(), documentDate: form.documentDate, reportMonth: form.reportMonth, evidence: form.documentId ? [{ kind: file.kind, documentId: form.documentId }] : [] };
  if (isVat(kind)) return !positive(form.base) || !positive(form.tax) || satang(form.untaxed) === null || vatDifference(form, total) !== null ? null : { ...common, base: form.base.trim(), tax: form.tax.trim(), untaxed: form.untaxed.trim() };
  if (!form.lines.length || form.lines.some(line => !line.incomeType.trim() || !positive(line.base) || !positive(line.tax)) || kind === 'wht-paid' && !forms.some(item => item === form.form)) return null;
  return { ...common, lines: form.lines.map(line => ({ incomeType: line.incomeType.trim(), base: line.base.trim(), tax: line.tax.trim() })), ...(kind === 'wht-paid' ? { form: form.form } : {}) };
}

const en = {
  title: 'Tax Reports', intro: 'Tax invoices and withholding tax certificates, by month, for the accountant to check and file. Figures are copied from the papers. The ERP does not calculate tax.', month: 'Month', partial: 'You see only your own projects. These totals are not the whole company.',
  'input-vat': 'Purchase VAT (input tax)', 'output-vat': 'Sales VAT (output tax)', 'wht-paid': 'Tax we withheld from others', 'wht-received': 'Tax customers withheld from us',
  papers: 'papers', base: 'Amount before tax', tax: 'Tax', untaxed: 'Amount without VAT', none: 'No papers for this month.', missing: 'Dated this month, not decided yet', more: 'Only the first 500 are shown.', repeated: 'Same number used twice', cancelled: 'Payment cancelled, not counted', corrected: 'Corrected',
  open: 'Open', back: 'Back to the report', source: 'Invoice or payment', history: 'History', record: 'Save tax record', correct: 'Save correction', remove: 'Take this record out', change: 'What to do', fix: 'Correct it',
  yes: 'It has this tax', no: 'It has no such tax', number: 'Number on the paper', date: 'Date on the paper', reportMonth: 'Report in month', gap: 'Still to explain', form: 'Tax return form', incomeType: 'Kind of income', addLine: 'Add a kind of income', dropLine: 'Remove this line', note: 'Reason', optionalNote: 'Note (optional)',
  TAX_INVOICE: 'Tax invoice', SIGNED_CERTIFICATE: 'Signed certificate (optional)', WHT_CERTIFICATE: 'Certificate from the customer', noFile: 'No document chosen', upload: 'Upload', fileType: 'Document type', noAccess: 'You need document access to attach the paper.', print: 'Certificate to print', printNow: 'Print or save as PDF',
  noIdentity: 'The company tax number and address are not set, so they are left blank. An administrator can add them.', check: 'Ask the accountant to approve this layout before giving it to a supplier.', retry: 'Retry', uncertain: 'If the outcome is uncertain, send the same details again; it will not be recorded twice.',
  RECORD: 'Recorded', CORRECT: 'Corrected on', REMOVE: 'Taken out',
};
export type TaxWords = typeof en;
export const taxWords: Record<Locale, TaxWords> = { en,
  th: {
    title: 'รายงานภาษี', intro: 'ใบกำกับภาษีและหนังสือรับรองหักภาษี ณ ที่จ่าย แยกตามเดือน เพื่อให้ผู้ทำบัญชีตรวจและยื่นภาษี ตัวเลขคัดลอกจากเอกสาร ระบบไม่ได้คำนวณภาษี', month: 'เดือน', partial: 'คุณเห็นเฉพาะโครงการของตนเอง ยอดรวมนี้ไม่ใช่ยอดทั้งบริษัท',
    'input-vat': 'ภาษีซื้อ', 'output-vat': 'ภาษีขาย', 'wht-paid': 'ภาษีที่เราหัก ณ ที่จ่าย', 'wht-received': 'ภาษีที่ลูกค้าหักจากเรา',
    papers: 'ฉบับ', base: 'มูลค่าก่อนภาษี', tax: 'ภาษี', untaxed: 'มูลค่าที่ไม่มีภาษีมูลค่าเพิ่ม', none: 'ไม่มีเอกสารของเดือนนี้', missing: 'รายการของเดือนนี้ที่ยังไม่ได้ระบุ', more: 'แสดงเฉพาะ 500 รายการแรก', repeated: 'เลขที่ซ้ำกัน', cancelled: 'รายการจ่ายถูกยกเลิก ไม่นับยอด', corrected: 'แก้ไขแล้ว',
    open: 'เปิด', back: 'กลับไปที่รายงาน', source: 'ใบแจ้งหนี้หรือรายการจ่ายเงิน', history: 'ประวัติ', record: 'บันทึกภาษี', correct: 'บันทึกการแก้ไข', remove: 'นำรายการนี้ออก', change: 'สิ่งที่ต้องการทำ', fix: 'แก้ไข',
    yes: 'มีภาษีนี้', no: 'ไม่มีภาษีนี้', number: 'เลขที่ในเอกสาร', date: 'วันที่ในเอกสาร', reportMonth: 'ยื่นในเดือน', gap: 'ยอดที่ยังไม่ตรง', form: 'แบบยื่นภาษี', incomeType: 'ประเภทเงินได้', addLine: 'เพิ่มประเภทเงินได้', dropLine: 'ลบบรรทัดนี้', note: 'เหตุผล', optionalNote: 'หมายเหตุ (ไม่บังคับ)',
    TAX_INVOICE: 'ใบกำกับภาษี', SIGNED_CERTIFICATE: 'หนังสือรับรองที่ลงนามแล้ว (ไม่บังคับ)', WHT_CERTIFICATE: 'หนังสือรับรองจากลูกค้า', noFile: 'ยังไม่ได้เลือกเอกสาร', upload: 'อัปโหลด', fileType: 'ประเภทเอกสาร', noAccess: 'ต้องมีสิทธิ์ดูเอกสารจึงจะแนบเอกสารได้', print: 'หนังสือรับรองสำหรับพิมพ์', printNow: 'พิมพ์หรือบันทึกเป็น PDF',
    noIdentity: 'ยังไม่ได้ตั้งเลขผู้เสียภาษีและที่อยู่ของบริษัท จึงเว้นว่างไว้ ผู้ดูแลระบบเพิ่มได้', check: 'ให้ผู้ทำบัญชีอนุมัติรูปแบบนี้ก่อนส่งให้ผู้ขาย', retry: 'ลองอีกครั้ง', uncertain: 'หากไม่แน่ใจว่าบันทึกสำเร็จหรือไม่ ให้ส่งข้อมูลเดิมอีกครั้ง ระบบจะไม่บันทึกซ้ำ',
    RECORD: 'บันทึกแล้ว', CORRECT: 'แก้ไขเมื่อ', REMOVE: 'นำออกแล้ว',
  },
  'zh-TW': {
    title: '稅務報表', intro: '按月列出稅務發票與扣繳憑證，供會計師核對與申報。數字抄自文件，系統不計算稅額。', month: '月份', partial: '您只能看到自己的專案，此合計不代表全公司。',
    'input-vat': '進項稅額', 'output-vat': '銷項稅額', 'wht-paid': '我方代扣稅款', 'wht-received': '客戶代扣我方稅款',
    papers: '份', base: '未稅金額', tax: '稅額', untaxed: '免稅金額', none: '本月沒有文件。', missing: '本月尚未確認的項目', more: '只顯示前 500 筆。', repeated: '號碼重複', cancelled: '付款已取消，不計入', corrected: '已更正',
    open: '開啟', back: '返回報表', source: '發票或付款', history: '歷史紀錄', record: '儲存稅務紀錄', correct: '儲存更正', remove: '移除此紀錄', change: '要做什麼', fix: '更正',
    yes: '有此稅項', no: '沒有此稅項', number: '文件號碼', date: '文件日期', reportMonth: '申報月份', gap: '尚未相符的金額', form: '申報表格', incomeType: '所得類別', addLine: '新增所得類別', dropLine: '刪除此行', note: '原因', optionalNote: '備註（選填）',
    TAX_INVOICE: '稅務發票', SIGNED_CERTIFICATE: '已簽署的憑證（選填）', WHT_CERTIFICATE: '客戶提供的憑證', noFile: '尚未選擇文件', upload: '上傳', fileType: '文件類型', noAccess: '您需要文件檢視權限才能附上文件。', print: '可列印的憑證', printNow: '列印或存成 PDF',
    noIdentity: '尚未設定公司稅號與地址，因此留白。管理員可以新增。', check: '交給供應商前，請先由會計師核准此格式。', retry: '重試', uncertain: '若不確定結果，請再次送出相同資料，系統不會重複記錄。',
    RECORD: '已記錄', CORRECT: '更正於', REMOVE: '已移除',
  } };
