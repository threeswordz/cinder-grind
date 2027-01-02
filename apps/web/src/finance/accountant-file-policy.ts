import type { Locale } from '../role-ui/role-workspace-i18n';

export type AccountantColumn = { th: string; en: string; kind: 'text' | 'date' | 'money' };
export type AccountantSheet = { key: string; th: string; en: string; columns: AccountantColumn[]; rows: Array<Array<string | null>> };
export type AccountantFile = { month: string; company: string; currency: string; digest: string; monthEnded: boolean; changed: boolean; sheets: AccountantSheet[]; gaps: Array<{ key: string; count: number }>; omitted: string[];
  papers: { count: number; bytes: number; parts: number[] }; history: Array<{ id: string; action: string; part: number | null; at: string; by: string }> };
/** The same rights the server asks for. The file covers the whole company. */
export const accountantRights = ['finance.supplier_invoice.view', 'finance.client_invoice.view', 'finance.payment.view', 'finance.bank_reconciliation.view', 'documents.document.view', 'projects.access_all'] as const;
export const mayMakeAccountantFile = (permissions: readonly string[]) => accountantRights.every(code => permissions.includes(code));
/** The month before today, because a month is normally sent after it ends. */
export const lastMonth = (today = new Date()) => { const day = new Date(today.getFullYear(), today.getMonth() - 1, 1); return day.getFullYear() + '-' + String(day.getMonth() + 1).padStart(2, '0'); };
/** Total of the last money column, added in satang. Bank and petty cash lists mix money in and out, so they have none. */
export function sheetTotal(sheet: AccountantSheet): string | null {
  const vat = sheet.key.endsWith('-vat'), money = sheet.columns.flatMap((column, i) => column.kind === 'money' ? [i] : []), index = money.at(vat ? -2 : -1);
  if (index === undefined || sheet.key === 'bank' || sheet.key === 'petty-cash') return null;
  const total = sheet.rows.reduce((sum, row) => { const value = row[index]; if (!value) return sum; const [whole, part = ''] = value.replace('-', '').split('.'), satang = BigInt(whole!) * 100n + BigInt(part.padEnd(2, '0')); return value.startsWith('-') ? sum - satang : sum + satang; }, 0n), size = total < 0n ? -total : total;
  return (total < 0n ? '-' : '') + size / 100n + '.' + String(size % 100n).padStart(2, '0');
}
export const amount = (value: string) => { const [whole, part = ''] = value.split('.'); return whole!.replace(/\B(?=(\d{3})+$)/g, ',') + '.' + part.padEnd(2, '0'); };
export const megabytes = (bytes: number) => (bytes / 1_048_576).toFixed(1) + ' MB';

const en = {
  title: 'Accountant File', intro: 'One file per month for the external accountant: an Excel workbook, printable reports and the original papers. It covers the whole company. It holds no payslips or employee files.', month: 'Month', retry: 'Retry',
  running: 'This month has not ended yet, so the file is not final.', changed: 'Something has changed since the workbook was last downloaded. Send the accountant a new file.', check: 'To check before sending', omitted: 'Not included, because you have no access',
  lists: 'Lists', rows: 'rows', print: 'Print', printNow: 'Print or save as PDF', back: 'Back', downloads: 'Download', workbook: 'Excel workbook', papers: 'Original papers', part: 'Part', files: 'files', noPapers: 'No papers are attached to these records.', history: 'Downloads of this month',
  DOWNLOAD_WORKBOOK: 'Excel workbook', DOWNLOAD_PAPERS: 'Original papers',
  'waiting-purchases': 'Purchase invoices not approved yet', 'waiting-sales': 'Sales invoices not approved yet', 'waiting-payments': 'Payments or receipts not approved yet',
  'undecided-input-vat': 'Purchase invoices with no VAT decision', 'undecided-output-vat': 'Sales invoices with no VAT decision', 'undecided-wht-paid': 'Payments with no withholding tax decision', 'undecided-wht-received': 'Receipts with no withholding tax decision',
  'repeated-input-vat': 'Repeated purchase tax invoice numbers', 'repeated-output-vat': 'Repeated sales tax invoice numbers', 'repeated-wht-paid': 'Repeated certificate numbers (tax we withheld)', 'repeated-wht-received': 'Repeated certificate numbers (tax withheld from us)',
  'receipt-evidence': 'Customer receipts with papers missing', 'bank-missing': 'No bank statement for this month', 'bank-unchecked': 'Bank statements not checked yet', 'no-paper': 'Records with no paper attached', 'hidden-paper': 'Papers you may not open, so they are left out', 'tax-paper': 'Tax records whose chosen paper is missing or has changed', 'petty-cash': 'Petty cash', reimbursements: 'Employee reimbursements', 'other-income': 'Other income', borrowing: 'Company borrowing', 'other-income-certificate': 'Other income with tax withheld and no certificate',
};
export type AccountantWords = typeof en;
export const accountantWords: Record<Locale, AccountantWords> = { en,
  th: {
    title: 'แฟ้มสำหรับผู้ทำบัญชี', intro: 'แฟ้มรายเดือนสำหรับสำนักงานบัญชี มีไฟล์ Excel รายงานสำหรับพิมพ์ และเอกสารต้นฉบับ ครอบคลุมทั้งบริษัท ไม่มีสลิปเงินเดือนหรือแฟ้มพนักงาน', month: 'เดือน', retry: 'ลองอีกครั้ง',
    running: 'เดือนนี้ยังไม่สิ้นสุด แฟ้มนี้จึงยังไม่ใช่ฉบับสุดท้าย', changed: 'มีการเปลี่ยนแปลงหลังจากดาวน์โหลดครั้งล่าสุด ให้ส่งแฟ้มใหม่ให้ผู้ทำบัญชี', check: 'ต้องตรวจสอบก่อนส่ง', omitted: 'ไม่รวม เพราะคุณไม่มีสิทธิ์',
    lists: 'รายการ', rows: 'แถว', print: 'พิมพ์', printNow: 'พิมพ์หรือบันทึกเป็น PDF', back: 'กลับ', downloads: 'ดาวน์โหลด', workbook: 'ไฟล์ Excel', papers: 'เอกสารต้นฉบับ', part: 'ชุดที่', files: 'ไฟล์', noPapers: 'ไม่มีเอกสารแนบกับรายการเหล่านี้', history: 'การดาวน์โหลดของเดือนนี้',
    DOWNLOAD_WORKBOOK: 'ไฟล์ Excel', DOWNLOAD_PAPERS: 'เอกสารต้นฉบับ',
    'waiting-purchases': 'ใบแจ้งหนี้ซื้อที่ยังไม่อนุมัติ', 'waiting-sales': 'ใบแจ้งหนี้ขายที่ยังไม่อนุมัติ', 'waiting-payments': 'รายการรับจ่ายที่ยังไม่อนุมัติ',
    'undecided-input-vat': 'ใบแจ้งหนี้ซื้อที่ยังไม่ระบุภาษีมูลค่าเพิ่ม', 'undecided-output-vat': 'ใบแจ้งหนี้ขายที่ยังไม่ระบุภาษีมูลค่าเพิ่ม', 'undecided-wht-paid': 'รายการจ่ายที่ยังไม่ระบุภาษีหัก ณ ที่จ่าย', 'undecided-wht-received': 'รายการรับที่ยังไม่ระบุภาษีหัก ณ ที่จ่าย',
    'repeated-input-vat': 'เลขที่ใบกำกับภาษีซื้อซ้ำ', 'repeated-output-vat': 'เลขที่ใบกำกับภาษีขายซ้ำ', 'repeated-wht-paid': 'เลขที่หนังสือรับรองซ้ำ (ภาษีที่เราหัก)', 'repeated-wht-received': 'เลขที่หนังสือรับรองซ้ำ (ภาษีที่เราถูกหัก)',
    'receipt-evidence': 'รายการรับเงินที่หลักฐานยังไม่ครบ', 'bank-missing': 'ไม่มีรายการเดินบัญชีของเดือนนี้', 'bank-unchecked': 'รายการเดินบัญชีที่ยังไม่ได้ตรวจ', 'no-paper': 'รายการที่ไม่มีเอกสารแนบ', 'hidden-paper': 'เอกสารที่คุณไม่มีสิทธิ์เปิด จึงไม่รวมไว้', 'tax-paper': 'รายการภาษีที่เอกสารซึ่งเลือกไว้หายหรือเปลี่ยนไป', 'petty-cash': 'เงินสดย่อย', reimbursements: 'การเบิกคืนของพนักงาน', 'other-income': 'รายได้อื่น', borrowing: 'เงินกู้ยืมของบริษัท', 'other-income-certificate': 'รายได้อื่นที่ถูกหักภาษีแต่ยังไม่มีหนังสือรับรอง',
  },
  'zh-TW': {
    title: '會計師檔案', intro: '每月提供給外部會計師的檔案：Excel 活頁簿、可列印報表與原始文件。涵蓋全公司，不含薪資單或員工檔案。', month: '月份', retry: '重試',
    running: '本月尚未結束，此檔案不是最終版本。', changed: '上次下載後資料已有變更，請重新提供檔案給會計師。', check: '送出前請確認', omitted: '因您沒有權限而未包含',
    lists: '清單', rows: '列', print: '列印', printNow: '列印或存成 PDF', back: '返回', downloads: '下載', workbook: 'Excel 活頁簿', papers: '原始文件', part: '第幾份', files: '個檔案', noPapers: '這些紀錄沒有附件。', history: '本月下載紀錄',
    DOWNLOAD_WORKBOOK: 'Excel 活頁簿', DOWNLOAD_PAPERS: '原始文件',
    'waiting-purchases': '尚未核准的進貨發票', 'waiting-sales': '尚未核准的銷售發票', 'waiting-payments': '尚未核准的收付款',
    'undecided-input-vat': '尚未確認加值稅的進貨發票', 'undecided-output-vat': '尚未確認加值稅的銷售發票', 'undecided-wht-paid': '尚未確認扣繳稅的付款', 'undecided-wht-received': '尚未確認扣繳稅的收款',
    'repeated-input-vat': '重複的進項稅務發票號碼', 'repeated-output-vat': '重複的銷項稅務發票號碼', 'repeated-wht-paid': '重複的憑證號碼（我方代扣）', 'repeated-wht-received': '重複的憑證號碼（客戶代扣）',
    'receipt-evidence': '證明不齊的客戶收款', 'bank-missing': '本月沒有銀行對帳單', 'bank-unchecked': '尚未覆核的銀行對帳單', 'no-paper': '沒有附件的紀錄', 'hidden-paper': '您無權開啟而未包含的文件', 'tax-paper': '所選憑證遺失或已變更的稅務紀錄', 'petty-cash': '零用金', reimbursements: '員工代墊款', 'other-income': '其他收入', borrowing: '公司借款', 'other-income-certificate': '有扣繳稅款但缺憑單的其他收入',
  } };
