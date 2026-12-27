import type { AccountantSheet } from '../finance/accountant-workbook';
import { satangText } from './ledger-contract';

// ACC-08: period figures for the external accountant, regrouped from the trial balance of the same snapshot.
// These are not official statements. The accountant prepares those (owner decision of 16 November 2026).
export type TrialRow = Readonly<{ accountId: string; code: string; name: string; accountType: string; isActive: boolean; opening: string; debit: string; credit: string; closing: string }>;
export type Trial = Readonly<{ rows: readonly TrialRow[]; totalDebit: string; totalCredit: string; balanced: boolean }>;
export type SourceTotal = Readonly<{ sourceType: string; journals: number; debit: bigint; credit: bigint }>;
export type ReportLine = Readonly<{ accountId: string; code: string; name: string; isActive: boolean; debit: string; credit: string; amount: string }>;
export type Limitation = 'NOT_OFFICIAL' | 'PERIOD_OPEN' | 'RESULT_NOT_TRANSFERRED' | 'NO_DEPRECIATION' | 'SALARIES_WHEN_PAID';

const inconsistent = (): never => { throw new Error('LEDGER_REPORT_INCONSISTENT'); };
const satang = (text: string) => /^-?\d+\.\d{2}$/.test(text) ? BigInt(text.replace('.', '')) : inconsistent();
const total = <T>(rows: readonly T[], pick: (row: T) => bigint) => rows.reduce((sum, row) => sum + pick(row), 0n);

/** Debit is positive in the trial balance. `sign` turns a section so that its normal side reads as positive. */
function section(rows: readonly TrialRow[], type: string, sign: 1n | -1n, pick: (row: TrialRow) => bigint) {
  const lines: ReportLine[] = rows.filter(row => row.accountType === type).map(row => ({ accountId: row.accountId, code: row.code, name: row.name, isActive: row.isActive,
    debit: row.debit, credit: row.credit, amount: satangText(sign * pick(row)) }));
  return { lines, total: total(lines, line => satang(line.amount)) };
}

export function ledgerStatements(trial: Trial, sources: readonly SourceTotal[], closed: boolean) {
  const known = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'];
  if (trial.rows.some(row => !known.includes(row.accountType)) || new Set(trial.rows.map(row => row.accountId)).size !== trial.rows.length) inconsistent();
  // The same entries counted by where they came from must give the same totals as counted by account.
  if (total(sources, row => row.debit) !== satang(trial.totalDebit) || total(sources, row => row.credit) !== satang(trial.totalCredit)) inconsistent();
  if (trial.rows.some(row => satang(row.opening) + satang(row.debit) - satang(row.credit) !== satang(row.closing))) inconsistent();

  const movement = (row: TrialRow) => satang(row.debit) - satang(row.credit), closing = (row: TrialRow) => satang(row.closing);
  const revenue = section(trial.rows, 'REVENUE', -1n, movement), expense = section(trial.rows, 'EXPENSE', 1n, movement), result = revenue.total - expense.total;
  const assets = section(trial.rows, 'ASSET', 1n, closing), liabilities = section(trial.rows, 'LIABILITY', -1n, closing), equity = section(trial.rows, 'EQUITY', -1n, closing);
  // Nothing moves revenue or expense balances into equity here, so they are shown apart and called only what they are.
  const profitRows = trial.rows.filter(row => row.accountType === 'REVENUE' || row.accountType === 'EXPENSE');
  const broughtForward = -total(profitRows, row => satang(row.opening)), notTransferred = -total(profitRows, closing);
  if (broughtForward + result !== notTransferred) inconsistent();
  const otherSide = liabilities.total + equity.total + notTransferred, tied = assets.total === otherSide;
  if (tied !== (total(trial.rows, closing) === 0n)) inconsistent();

  const limitations: Limitation[] = ['NOT_OFFICIAL', ...(closed ? [] : ['PERIOD_OPEN' as const]), 'RESULT_NOT_TRANSFERRED', 'NO_DEPRECIATION', 'SALARIES_WHEN_PAID'];
  return {
    profitAndLoss: { revenue: revenue.lines, revenueTotal: satangText(revenue.total), expense: expense.lines, expenseTotal: satangText(expense.total), result: satangText(result) },
    position: { assets: assets.lines, assetTotal: satangText(assets.total), liabilities: liabilities.lines, liabilityTotal: satangText(liabilities.total), equity: equity.lines, equityTotal: satangText(equity.total),
      broughtForward: satangText(broughtForward), periodResult: satangText(result), notTransferred: satangText(notTransferred), otherSideTotal: satangText(otherSide), difference: satangText(assets.total - otherSide), tied },
    sources: sources.map(row => ({ sourceType: row.sourceType, journals: row.journals, debit: satangText(row.debit), credit: satangText(row.credit) })),
    limitations,
  };
}
export type Statements = ReturnType<typeof ledgerStatements>;

export type JournalRow = Readonly<{ date: string; journalId: string; sourceType: string; sourceKey: string; reverses: string | null; line: number; code: string; name: string; project: string | null; side: string; amount: bigint }>;
export const JOURNAL_LINE_LIMIT = 20_000;

const limitationText: Readonly<Record<Limitation, string>> = {
  NOT_OFFICIAL: 'ไม่ใช่งบการเงินทางการ ผู้สอบบัญชีภายนอกเป็นผู้จัดทำ / Not official statements; the external accountant prepares them.',
  PERIOD_OPEN: 'งวดยังไม่ปิด ตัวเลขยังเปลี่ยนได้ / The period is open and figures can change.',
  RESULT_NOT_TRANSFERRED: 'ยังไม่ได้โอนยอดรายได้และค่าใช้จ่ายเข้าส่วนของเจ้าของ / Revenue and expense balances are not transferred to equity.',
  NO_DEPRECIATION: 'ระบบไม่บันทึกค่าเสื่อมราคาหรือเงินเดือนค้างจ่าย / This system makes no depreciation or payroll accrual entries.',
  SALARIES_WHEN_PAID: 'เงินเดือนบันทึกเมื่อจ่าย / Salaries appear when they are paid.',
};
export type WorkbookInput = Statements & Readonly<{ company: string; from: string; to: string; closed: boolean; review: string; blocks: readonly string[]; notes: readonly string[]; trial: Trial; journal: readonly JournalRow[] }>;

/** Excel was chosen for the accountant. Numbers there keep 15 digits, so a longer amount is refused, never rounded. */
export function statementSheets(input: WorkbookInput): AccountantSheet[] {
  const fits = (value: string) => { if (value.replace(/[-.]/g, '').length > 15) throw new Error('LEDGER_REPORT_AMOUNT_TOO_LARGE'); return value; };
  const text = (th: string, en: string) => ({ th, en, kind: 'text' as const }), money = (th: string, en: string) => ({ th, en, kind: 'money' as const });
  const account = [text('รหัสบัญชี', 'Code'), text('ชื่อบัญชี', 'Account')];
  const sheet = (key: string, th: string, en: string, columns: AccountantSheet['columns'], rows: AccountantSheet['rows']): AccountantSheet => ({ key, th, en, columns, rows });
  const movementRows = (part: string, lines: readonly ReportLine[], sum: string) => [...lines.map(line => [part, line.code, line.name + (line.isActive ? '' : ' (not in use)'), fits(line.debit), fits(line.credit), fits(line.amount)]), [part, '', 'รวม / Total', null, null, fits(sum)]];
  const balanceRows = (part: string, lines: readonly ReportLine[], sum: string) => [...lines.map(line => [part, line.code, line.name + (line.isActive ? '' : ' (not in use)'), fits(line.amount)]), [part, '', 'รวม / Total', fits(sum)]];
  const pl = input.profitAndLoss, at = input.position;
  return [
    sheet('about', 'ข้อมูล', 'About', [text('หัวข้อ', 'Item'), text('รายละเอียด', 'Detail')], [
      ['บริษัท / Company', input.company], ['ตั้งแต่ / From', input.from], ['ถึง / To', input.to], ['สถานะ / Status', input.closed ? 'ปิดแล้ว / CLOSED' : 'ยังไม่ปิด / OPEN'], ['สกุลเงิน / Currency', 'THB'], ['Review SHA-256', input.review],
      ...input.blocks.map(code => ['ข้อมูลไม่ครบ / Incomplete', code]), ...input.notes.map(code => ['ให้นักบัญชีพิจารณา / For the accountant', code]), ...input.limitations.map(code => ['ข้อจำกัด / Limitation', limitationText[code]])]),
    sheet('trial', 'งบทดลอง', 'Trial balance', [...account, money('ยกมา', 'Opening'), money('เดบิต', 'Debit'), money('เครดิต', 'Credit'), money('ยกไป', 'Closing')], [
      ...input.trial.rows.map(row => [row.code, row.name + (row.isActive ? '' : ' (not in use)'), fits(row.opening), fits(row.debit), fits(row.credit), fits(row.closing)]),
      ['', 'รวม / Total', null, fits(input.trial.totalDebit), fits(input.trial.totalCredit), null]]),
    sheet('result', 'รายได้ค่าใช้จ่าย', 'Profit loss', [text('หมวด', 'Section'), ...account, money('เดบิต', 'Debit'), money('เครดิต', 'Credit'), money('จำนวน', 'Amount')], [
      ...movementRows('รายได้ / Revenue', pl.revenue, pl.revenueTotal), ...movementRows('ค่าใช้จ่าย / Expense', pl.expense, pl.expenseTotal), ['', '', 'ผลของงวด / Result of the period', null, null, fits(pl.result)]]),
    sheet('position', 'ยอดคงเหลือ', 'Balances', [text('หมวด', 'Section'), ...account, money('จำนวน', 'Amount')], [
      ...balanceRows('สินทรัพย์ / Assets', at.assets, at.assetTotal), ...balanceRows('หนี้สิน / Liabilities', at.liabilities, at.liabilityTotal), ...balanceRows('ส่วนของเจ้าของ / Equity', at.equity, at.equityTotal),
      ['ยังไม่โอน / Not transferred', '', 'รายได้หักค่าใช้จ่าย ยกมา / Revenue less expense, brought forward', fits(at.broughtForward)], ['ยังไม่โอน / Not transferred', '', 'รายได้หักค่าใช้จ่าย งวดนี้ / Revenue less expense, this period', fits(at.periodResult)],
      ['', '', 'หนี้สิน ส่วนของเจ้าของ และยอดยังไม่โอน / Liabilities, equity and not transferred', fits(at.otherSideTotal)], ['', '', 'ผลต่าง / Difference from assets', fits(at.difference)]]),
    sheet('sources', 'แหล่งที่มา', 'Sources', [text('แหล่งที่มา', 'Source'), text('จำนวนรายการ', 'Journals'), money('เดบิต', 'Debit'), money('เครดิต', 'Credit')], input.sources.map(row => [row.sourceType, String(row.journals), fits(row.debit), fits(row.credit)])),
    sheet('journal', 'สมุดรายวัน', 'Journal', [{ th: 'วันที่', en: 'Date', kind: 'date' }, text('เลขที่รายการ', 'Journal'), text('บรรทัด', 'Line'), ...account, text('โครงการ', 'Project'), money('เดบิต', 'Debit'), money('เครดิต', 'Credit'), text('แหล่งที่มา', 'Source'), text('อ้างอิง', 'Source key'), text('กลับรายการ', 'Reverses')],
      input.journal.map(row => [row.date, row.journalId, String(row.line), row.code, row.name, row.project, row.side === 'DEBIT' ? fits(satangText(row.amount)) : null, row.side === 'CREDIT' ? fits(satangText(row.amount)) : null, row.sourceType, row.sourceKey, row.reverses])),
  ];
}
