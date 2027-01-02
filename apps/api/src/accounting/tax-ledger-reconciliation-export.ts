import type { AccountantColumn, AccountantSheet } from '../finance/accountant-workbook';
import type { Issue } from './tax-ledger-reconciliation';
import type { TaxLedgerReport } from './tax-ledger-reconciliation.service';

const issueText: Readonly<Record<Issue, string>> = {
  NO_TAX_RECORD: 'ยังไม่ได้บันทึกภาษี / No tax record', NOT_POSTED: 'ยังไม่ลงบัญชี / Not in the ledger', POSTED_WITHOUT_VAT: 'ลงบัญชีโดยไม่มีบรรทัดภาษี / Posted without a VAT line',
  VAT_POSTED_RECORDED_AS_NONE: 'บันทึกว่าไม่มีภาษีแต่ลงภาษีแล้ว / Recorded as no VAT, but VAT was posted', TAX_DIFFERS: 'ภาษีไม่ตรงกัน / VAT differs', BASE_DIFFERS: 'ฐานภาษีไม่ตรงกัน / Amount before VAT differs',
  DOCUMENT_DIFFERS: 'เลขที่หรือวันที่ใบกำกับไม่ตรงกัน / Invoice number or date differs', PAPER_CHANGED: 'เอกสารแนบหายหรือเปลี่ยน / Attached paper missing or changed', DUPLICATE_DOCUMENT: 'เลขที่เอกสารซ้ำ / Document number recorded more than once',
  SOURCE_NOT_APPROVED: 'รายการไม่ได้รับอนุมัติแล้ว / Source no longer approved',
  PAYMENT_NOT_POSTED: 'ยังไม่ลงบัญชีรับจ่าย / Payment not in the ledger', NO_CERTIFICATE: 'ไม่มีหนังสือรับรอง / No certificate', WHT_NOT_POSTED: 'ภาษีที่ถูกหักยังไม่ลงบัญชี / Withheld tax not in the ledger', WHT_POSTED_DIFFERS: 'ภาษีที่ถูกหักในบัญชีไม่ตรง / Withheld tax in the ledger differs',
};
const limitationText: Readonly<Record<string, string>> = {
  NOT_A_FILING: 'เป็นการเปรียบเทียบ ไม่ใช่แบบยื่นภาษี / A comparison, not a tax return. The external accountant checks and files.',
  WITHHOLDING_NOT_IN_LEDGER: 'ภาษีหัก ณ ที่จ่ายของรายการรับจ่ายไม่มีรายการบัญชี / Tax withheld on payments has no ledger entry here; only certificate and payment are checked.',
  PAPER_TEXT_NOT_READ: 'ระบบตรวจว่าไฟล์ไม่เปลี่ยน ไม่ได้อ่านข้อความ / The system checks that a file is unchanged, not what it says.',
};

export function reconciliationSheets(report: TaxLedgerReport, company: string): AccountantSheet[] {
  const text = (th: string, en: string) => ({ th, en, kind: 'text' as const }), money = (th: string, en: string) => ({ th, en, kind: 'money' as const });
  const sheet = (key: string, th: string, en: string, columns: readonly AccountantColumn[], rows: AccountantSheet['rows']): AccountantSheet => ({ key, th, en, columns, rows });
  const issues = (codes: readonly Issue[]) => codes.map(code => issueText[code]).join('; ');
  const document = [text('เลขที่', 'Number'), text('คู่ค้า', 'Name'), text('โครงการ', 'Project'), { th: 'วันที่', en: 'Date', kind: 'date' as const }, money('จำนวนเงิน', 'Amount')];
  const head = (row: { number: string; party: string; projectCode: string; date: string; amount: string }) => [row.number, row.party, row.projectCode, row.date, row.amount];
  const vat = (key: string, th: string, en: string, section: TaxLedgerReport['vat'][number]) => sheet(key, th, en, [...document, text('เดือนรายงาน', 'Report month'), text('เลขที่ใบกำกับ', 'Tax invoice'), money('ภาษีที่บันทึก', 'Recorded VAT'), text('วันที่ลงบัญชี', 'Posted on'), money('ภาษีในบัญชี', 'Ledger VAT'), text('สิ่งที่ต้องตรวจ', 'To check')],
    section.rows.map(row => [...head(row), row.record?.reportMonth ?? null, row.record?.documentNumber ?? null, row.record?.applies ? row.record.tax : null, row.posted?.postingDate ?? null, row.posted?.tax ?? null, issues(row.issues)]));
  const bridge = [['ภาษีตามทะเบียน / Register', 'register'], ['ภาษีในบัญชี / Ledger', 'ledger'], ['ผลต่าง / Difference', 'difference'], ['ยังไม่ลงบัญชี / Recorded, not posted', 'notPosted'], ['ลงบัญชีเดือนอื่น / Posted in another month', 'postedInAnotherMonth'],
    ['รายงานเดือนอื่น / Posted here, reported in another month', 'recordedInAnotherMonth'], ['ลงบัญชีแต่ไม่ได้บันทึก / Posted, not recorded', 'notRecorded'], ['จำนวนไม่ตรง / Different amounts', 'amountDifference']] as const;
  const certificateRows = (part: string, rows: TaxLedgerReport['withholding']['paid']['rows']) => rows.map(row => [part, ...head(row), row.record?.documentNumber ?? null, row.record?.applies ? row.record.tax : null, issues(row.issues)]);
  return [
    sheet('about', 'ข้อมูล', 'About', [text('หัวข้อ', 'Item'), text('รายละเอียด', 'Detail')], [['บริษัท / Company', company], ['เดือน / Month', report.month], ['สกุลเงิน / Currency', report.currency], ['รายการที่ต้องตรวจ / Documents to check', String(report.issues)], ['SHA-256', report.digest],
      ...report.limitations.map(code => ['ข้อจำกัด / Limitation', limitationText[code]!])]),
    sheet('bridge', 'กระทบยอด', 'VAT bridge', [text('รายการ', 'Line'), money('ภาษีซื้อ', 'Purchase VAT'), money('ภาษีขาย', 'Sales VAT')], bridge.map(([label, key]) => [label, report.vat[0]!.bridge[key], report.vat[1]!.bridge[key]])),
    vat('input', 'ภาษีซื้อ', 'Purchase VAT', report.vat[0]!), vat('output', 'ภาษีขาย', 'Sales VAT', report.vat[1]!),
    sheet('accounts', 'บัญชีภาษี', 'VAT accounts', [text('รหัสบัญชี', 'Code'), text('ชื่อบัญชี', 'Account'), text('รายการ', 'Line'), money('เดบิต', 'Debit'), money('เครดิต', 'Credit')], report.accounts.flatMap(account => [
      [account.code, account.name, 'จากใบแจ้งหนี้ / From invoice VAT', account.invoiceDebit, account.invoiceCredit],
      ...account.other.map(line => [account.code, account.name, line.date + ' ' + line.sourceType + ' ' + line.journalId, line.side === 'DEBIT' ? line.amount : null, line.side === 'CREDIT' ? line.amount : null]),
      [account.code, account.name, 'รวม / Total', account.debit, account.credit]])),
    sheet('withholding', 'หัก ณ ที่จ่าย', 'Withholding', [text('ด้าน', 'Side'), ...document, text('หนังสือรับรอง', 'Certificate'), money('ภาษี', 'Tax'), text('สิ่งที่ต้องตรวจ', 'To check')],
      [...certificateRows('เราหัก / We withheld', report.withholding.paid.rows), ...certificateRows('ถูกหัก / Withheld from us', report.withholding.received.rows)]),
    sheet('income', 'รายได้อื่น', 'Other income', [...document, money('ภาษีที่ถูกหัก', 'Tax withheld'), money('ในบัญชี', 'In the ledger'), text('สิ่งที่ต้องตรวจ', 'To check')], report.otherIncome.rows.map(row => [...head(row), row.withheld, row.posted, issues(row.issues)])),
  ];
}
