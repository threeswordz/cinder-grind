export const typeLabel: Readonly<Record<string, string>> = { ASSET: 'Asset', LIABILITY: 'Liability', EQUITY: 'Equity', REVENUE: 'Revenue', EXPENSE: 'Expense' };
export const kindLabel: Readonly<Record<string, string>> = { ACCOUNTS: 'Accounts', PERIODS: 'Accounting periods', OPENING: 'Opening balances', CLOSE: 'Close period' };
export const blockLabel: Readonly<Record<string, string>> = { PERIOD_NOT_OVER: 'The period has not ended yet.', EARLIER_PERIOD_OPEN: 'An earlier period is still open.', MOVEMENTS_NOT_POSTED: 'Some finance movements are not in the accounts yet.',
  PAYMENTS_NOT_POSTED: 'Some approved payments or receipts are not in the accounts yet.', INVOICES_NOT_POSTED: 'Some approved invoices are not in the accounts yet.', DRAFTS_NOT_POSTED: 'Some draft entries were never posted.', NOT_BALANCED: 'Debit and credit do not balance.' };
export const noteLabel: Readonly<Record<string, string>> = { NO_OPENING_BALANCE: 'No opening balances were recorded.', NO_BANK_MONTH_CHECKED: 'No bank statement of this period has been checked.', BANK_MONTH_UNCHECKED: 'A bank statement of this period is not checked yet.' };

type Actor = { id: string; permissions: readonly string[] };
const can = (actor: Actor, name: string) => ['accounting.entry.view', 'projects.access_all', 'accounting.books.' + name].every(code => actor.permissions.includes(code));
export const canPrepareBooks = (actor: Actor) => can(actor, 'prepare');
/** Display only. The server and the database refuse a self-approval again. */
export const canDecideBooks = (actor: Actor, row: { state: string; preparedBy: { id: string } }) => row.state === 'PREPARED' && can(actor, 'approve') && row.preparedBy.id !== actor.id;

const satang = (text: string) => { const match = /^(-?)(\d{1,16})(?:\.(\d{1,2}))?$/.exec(text); return match ? BigInt(match[1]! + match[2]! + (match[3] ?? '').padEnd(2, '0')) : null; };
/** Exact amount with separators. A credit balance is negative and shown in brackets. */
export function money(amount: string): string {
  const value = satang(amount); if (value === null) return 'Amount unavailable';
  const text = (value < 0n ? -value : value).toString().padStart(3, '0'), whole = text.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ',') + '.' + text.slice(-2);
  return value < 0n ? '(' + whole + ')' : whole;
}

export type NewAccount = { code: string; name: string; accountType: string };
export type OpeningLine = { accountId: string; side: 'DEBIT' | 'CREDIT'; amount: string };
export type Read<T> = { rows: T[]; problems: string[] };
const cells = (text: string) => text.split(/\r?\n/).map((line, i) => ({ at: 'Line ' + (i + 1) + ': ', line })).filter(row => row.line.trim()).map(row => ({ at: row.at, parts: row.line.split(row.line.includes('\t') ? '\t' : ';').map(part => part.trim()) }));
/** Rows copied from a spreadsheet: code, name, type. Nothing is corrected silently; every problem names its line. */
export function readAccounts(text: string, existing: readonly string[]): Read<NewAccount> {
  const rows: NewAccount[] = [], problems: string[] = [], seen = new Set(existing);
  for (const { at, parts } of cells(text)) {
    const [code = '', name = '', kind = ''] = parts, accountType = kind.toUpperCase();
    if (parts.length !== 3 || !code || !name) problems.push(at + 'needs a code, a name and a type.');
    else if (!Object.hasOwn(typeLabel, accountType)) problems.push(at + '“' + kind + '” is not Asset, Liability, Equity, Revenue or Expense.');
    else if (seen.has(code)) problems.push(at + 'code ' + code + ' is already used.');
    else { seen.add(code); rows.push({ code, name, accountType }); }
  }
  return { rows, problems };
}
/** Rows copied from a spreadsheet: code, debit, credit. Totals are exact; a difference is reported, never adjusted. */
export function readOpening(text: string, accounts: ReadonlyArray<{ id: string; code: string; isActive: boolean }>): Read<OpeningLine> & { debit: string; credit: string } {
  const rows: OpeningLine[] = [], problems: string[] = [], sums = { DEBIT: 0n, CREDIT: 0n }, seen = new Set<string>();
  for (const { at, parts } of cells(text)) {
    const [code = '', debit = '', credit = ''] = parts, account = accounts.find(row => row.code === code && row.isActive), side = debit ? 'DEBIT' as const : 'CREDIT' as const, given = debit || credit;
    const value = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(given) ? satang(given.replaceAll(',', '')) : satang(given);
    if (parts.length < 2 || parts.length > 3 || !code) problems.push(at + 'needs a code, a debit and a credit.');
    else if (!account) problems.push(at + 'account ' + code + ' is not in use.');
    else if (seen.has(code)) problems.push(at + 'account ' + code + ' appears twice.');
    else if ((debit !== '') === (credit !== '')) problems.push(at + 'fill in either the debit or the credit.');
    else if (value === null || value <= 0n) problems.push(at + '“' + given + '” is not a positive amount.');
    else { const cents = value.toString().padStart(3, '0'); seen.add(code); sums[side] += value; rows.push({ accountId: account.id, side, amount: cents.slice(0, -2) + '.' + cents.slice(-2) }); }
  }
  const text2 = (value: bigint) => { const cents = value.toString().padStart(3, '0'); return cents.slice(0, -2) + '.' + cents.slice(-2); };
  if (!problems.length && rows.length && sums.DEBIT !== sums.CREDIT) problems.push('Debit ' + money(text2(sums.DEBIT)) + ' and credit ' + money(text2(sums.CREDIT)) + ' must be equal.');
  return { rows, problems, debit: text2(sums.DEBIT), credit: text2(sums.CREDIT) };
}
/** Whole calendar months from a chosen month, for example 2026-01. */
export function calendarMonths(first: string, count: number): Array<{ startDate: string; endDate: string }> {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(first); if (!match || !Number.isInteger(count) || count < 1 || count > 24) return [];
  return Array.from({ length: count }, (_, i) => { const day = (offset: number, date: number) => new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 + i + offset, date)).toISOString().slice(0, 10); return { startDate: day(0, 1), endDate: day(1, 0) }; });
}
/** The month after the last period, or '' when the last one does not end on a month end. */
export function monthAfter(periods: ReadonlyArray<{ endDate: string }>): string {
  const last = periods.map(row => row.endDate.slice(0, 10)).sort().at(-1); if (!last) return '';
  const next = new Date(Date.parse(last) + 86_400_000).toISOString(); return next.slice(8, 10) === '01' ? next.slice(0, 7) : '';
}

/** Text for a spreadsheet cell that can never run as a formula, or null when there is no usable text. */
const csvText = (value: string): string | null => typeof value !== 'string' || !value.trim() || value.includes('\0') ? null
  : /^[\s\u0000-\u001f\u007f-\u009f]*[=+\-@＝＋－＠]/u.test(value) || /^[\t\r\n]/.test(value) ? "'" + value : value;
const csvFile = (lines: readonly string[][]) => '\uFEFF' + lines.map(line => line.map(value => '"' + value.replaceAll('"', '""') + '"').join(',')).join('\r\n') + '\r\n';

type ExportReview = {
  period: { id: string; startDate: string; endDate: string; closedAt: string | null };
  balance: { rows: Array<{ accountId: string; code: string; name: string; accountType: string; isActive: boolean; opening: string; debit: string; credit: string; closing: string }>; totalDebit: string; totalCredit: string; balanced: boolean };
  blocks: string[]; notes: string[]; review: string;
};

/** A printable operational report, not a posting, statutory return or accountant import format.
 * Numeric fields stay exact decimal strings; text fields cannot become spreadsheet formulas.
 */
export function trialBalanceCsv(view: ExportReview, periodId: string, review: string): string {
  const invalid = (): never => { throw new Error('The trial balance contains inconsistent or unsupported evidence. Reload the period.'); };
  if (!view?.period || !periodId || view.period.id !== periodId || !/^[0-9a-f]{64}$/.test(review) || view.review !== review) {
    throw new Error('The trial balance changed. Reload and check the period before exporting.');
  }
  const exact = (amount: string): bigint => {
    if (typeof amount !== 'string' || !/^-?(?:0|[1-9]\d{0,39})\.\d{2}$/.test(amount) || amount === '-0.00') return invalid();
    return BigInt(amount.replace('.', ''));
  };
  const decimal = (amount: bigint) => {
    const digits = (amount < 0n ? -amount : amount).toString().padStart(3, '0');
    return (amount < 0n ? '-' : '') + digits.slice(0, -2) + '.' + digits.slice(-2);
  };
  const day = (value: string): string => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.000)?Z)?$/.test(value)) return invalid();
    const date = new Date(value);
    if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value.slice(0, 10)) return invalid();
    return value.slice(0, 10);
  };
  const from = day(view.period.startDate), to = day(view.period.endDate);
  if (from > to || (view.period.closedAt !== null && (typeof view.period.closedAt !== 'string' || !Number.isFinite(Date.parse(view.period.closedAt))))) return invalid();
  if (!Array.isArray(view.balance?.rows) || !Array.isArray(view.blocks) || !Array.isArray(view.notes)
      || view.blocks.some(code => !Object.hasOwn(blockLabel, code)) || view.notes.some(code => !Object.hasOwn(noteLabel, code))) return invalid();
  const text = (value: string): string => csvText(value) ?? invalid();
  const metadata = [text(periodId), from, to, view.period.closedAt === null ? 'OPEN' : 'CLOSED', 'THB', review];
  const headings = ['Row', 'Period ID', 'Start', 'End', 'Status', 'Currency', 'Review SHA-256', 'Account ID', 'Code', 'Name', 'Type', 'Account status', 'Opening', 'Debit', 'Credit', 'Closing', 'Balance check', 'Close blocks', 'Close notes'];
  const lines: string[][] = [headings], ids = new Set<string>(), codes = new Set<string>();
  let opening = 0n, debit = 0n, credit = 0n, closing = 0n;
  for (const row of view.balance.rows) {
    if (!row || ids.has(row.accountId) || codes.has(row.code) || typeof row.isActive !== 'boolean' || !Object.hasOwn(typeLabel, row.accountType)) return invalid();
    ids.add(row.accountId); codes.add(row.code);
    const o = exact(row.opening), d = exact(row.debit), c = exact(row.credit), end = exact(row.closing);
    if (d < 0n || c < 0n || o + d - c !== end) return invalid();
    opening += o; debit += d; credit += c; closing += end;
    lines.push(['ACCOUNT', ...metadata, text(row.accountId), text(row.code), text(row.name), row.accountType, row.isActive ? 'ACTIVE' : 'INACTIVE',
      row.opening, row.debit, row.credit, row.closing, '', '', '']);
  }
  const balanced = opening === 0n && debit === credit;
  if (debit !== exact(view.balance.totalDebit) || credit !== exact(view.balance.totalCredit) || balanced !== view.balance.balanced
      || view.blocks.includes('NOT_BALANCED') !== !balanced) return invalid();
  lines.push(['TOTAL', ...metadata, '', '', '', '', '', decimal(opening), decimal(debit), decimal(credit), decimal(closing),
    balanced ? 'BALANCED' : 'UNBALANCED', view.blocks.join(';'), view.notes.join(';')]);
  return csvFile(lines);
}

export const limitationLabel: Readonly<Record<string, string>> = {
  NOT_OFFICIAL: 'These are not official financial statements. The external accountant prepares those.',
  PERIOD_OPEN: 'The period is open, so these figures can still change.',
  RESULT_NOT_TRANSFERRED: 'Revenue and expense balances are not transferred to equity. They are shown separately.',
  NO_DEPRECIATION: 'This system makes no depreciation or payroll accrual entries.',
  SALARIES_WHEN_PAID: 'Salaries appear when they are paid.',
};
export type ReportLine = { accountId: string; code: string; name: string; isActive: boolean; debit: string; credit: string; amount: string };
export type Statements = {
  companyId: string; currency: string; official: boolean; review: string; blocks: string[]; notes: string[]; limitations: string[];
  period: { id: string; startDate: string; endDate: string; closedAt: string | null };
  profitAndLoss: { revenue: ReportLine[]; revenueTotal: string; expense: ReportLine[]; expenseTotal: string; result: string };
  position: { assets: ReportLine[]; assetTotal: string; liabilities: ReportLine[]; liabilityTotal: string; equity: ReportLine[]; equityTotal: string;
    broughtForward: string; periodResult: string; notTransferred: string; otherSideTotal: string; difference: string; tied: boolean };
  sources: Array<{ sourceType: string; journals: number; debit: string; credit: string }>;
};

/** Refuses figures for another Company or period, or whose totals do not follow from their lines. */
export function checkStatements(view: Statements, companyId: string, periodId: string): Statements {
  const refuse = (): never => { throw new Error('These figures do not belong together. Reload the period.'); };
  const exact = (amount: string) => typeof amount === 'string' && /^-?(?:0|[1-9]\d{0,39})\.\d{2}$/.test(amount) && amount !== '-0.00' ? BigInt(amount.replace('.', '')) : refuse();
  if (!view?.period || !companyId || view.companyId !== companyId || !periodId || view.period.id !== periodId || view.currency !== 'THB' || view.official !== false || !/^[0-9a-f]{64}$/.test(view.review)) return refuse();
  if (![view.blocks, view.notes, view.limitations].every(Array.isArray) || view.blocks.some(code => !Object.hasOwn(blockLabel, code)) || view.notes.some(code => !Object.hasOwn(noteLabel, code))
      || view.limitations.some(code => !Object.hasOwn(limitationLabel, code)) || !view.limitations.includes('NOT_OFFICIAL')) return refuse();
  const sum = (lines: ReportLine[], total: string) => Array.isArray(lines) && lines.reduce((all, line) => all + exact(line.amount), 0n) === exact(total) ? exact(total) : refuse();
  const pl = view.profitAndLoss, at = view.position;
  const result = sum(pl.revenue, pl.revenueTotal) - sum(pl.expense, pl.expenseTotal), assets = sum(at.assets, at.assetTotal);
  const other = sum(at.liabilities, at.liabilityTotal) + sum(at.equity, at.equityTotal) + exact(at.notTransferred);
  if (result !== exact(pl.result) || result !== exact(at.periodResult) || exact(at.broughtForward) + result !== exact(at.notTransferred)
      || other !== exact(at.otherSideTotal) || assets - other !== exact(at.difference) || at.tied !== (assets === other)) return refuse();
  return view;
}

/** The statements exactly as read, for the accountant. A changed or foreign reading is refused. */
export function statementsCsv(view: Statements, companyId: string, periodId: string, review: string): string {
  if (view?.review !== review) throw new Error('The figures changed. Reload and check the period before exporting.');
  checkStatements(view, companyId, periodId);
  const text = (value: string): string => csvText(value) ?? (() => { throw new Error('These figures do not belong together. Reload the period.'); })();
  const metadata = [text(companyId), text(periodId), view.period.startDate.slice(0, 10), view.period.endDate.slice(0, 10), view.period.closedAt === null ? 'OPEN' : 'CLOSED', 'THB', review];
  const lines: string[][] = [['Row', 'Company ID', 'Period ID', 'Start', 'End', 'Status', 'Currency', 'Review SHA-256', 'Section', 'Code', 'Name', 'Account status', 'Debit', 'Credit', 'Amount']];
  const add = (row: string, section: string, amount: string, name = '') => lines.push([row, ...metadata, section, '', name, '', '', '', amount]);
  const part = (section: string, rows: ReportLine[], total: string) => {
    for (const line of rows) lines.push(['ACCOUNT', ...metadata, section, text(line.code), text(line.name), line.isActive ? 'ACTIVE' : 'INACTIVE', line.debit, line.credit, line.amount]);
    add('TOTAL', section, total);
  };
  const pl = view.profitAndLoss, at = view.position;
  part('REVENUE', pl.revenue, pl.revenueTotal); part('EXPENSE', pl.expense, pl.expenseTotal); add('RESULT', 'PROFIT_AND_LOSS', pl.result, 'Revenue less expense, this period');
  part('ASSETS', at.assets, at.assetTotal); part('LIABILITIES', at.liabilities, at.liabilityTotal); part('EQUITY', at.equity, at.equityTotal);
  add('NOT_TRANSFERRED', 'BALANCES', at.broughtForward, 'Revenue less expense, brought forward'); add('NOT_TRANSFERRED', 'BALANCES', at.periodResult, 'Revenue less expense, this period');
  add('OTHER_SIDE', 'BALANCES', at.otherSideTotal, 'Liabilities, equity and not transferred'); add('DIFFERENCE', 'BALANCES', at.difference, 'Difference from assets');
  for (const code of view.blocks) add('INCOMPLETE', 'STATUS', '', blockLabel[code]!);
  for (const code of view.notes) add('FOR_ACCOUNTANT', 'STATUS', '', noteLabel[code]!);
  for (const code of view.limitations) add('LIMITATION', 'STATUS', '', limitationLabel[code]!);
  return csvFile(lines);
}
