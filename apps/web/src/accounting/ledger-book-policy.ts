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
