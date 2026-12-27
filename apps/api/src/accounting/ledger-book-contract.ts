import { exactFields, stepDigest } from '../finance/finance-step';
import { financeDate, financeString, financeUuid } from '../finance/finance-validation';
import { chequeInvalid as invalid } from '../finance/payment-cheque-contract';
import { satangText, thbSatang } from './ledger-contract';

// ACC-01/ACC-08, #469: the accountant's chart, periods and opening figures are entered here. Nothing is suggested or filled in.
export const accountTypes = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'] as const;
export const OPENING_SOURCE = 'OPENING_BALANCE';
export type NewAccount = Readonly<{ code: string; name: string; accountType: (typeof accountTypes)[number] }>;
export type NewPeriod = Readonly<{ startDate: string; endDate: string }>;
export type OpeningLine = Readonly<{ accountId: string; side: 'DEBIT' | 'CREDIT'; amount: string }>;
export type BookContent =
  | Readonly<{ kind: 'ACCOUNTS'; periodId: null; content: { add: NewAccount[]; stop: string[]; resume: string[] } }>
  | Readonly<{ kind: 'PERIODS'; periodId: null; content: { periods: NewPeriod[] } }>
  | Readonly<{ kind: 'OPENING'; periodId: string; content: { lines: OpeningLine[] } }>
  | Readonly<{ kind: 'CLOSE'; periodId: string; content: { review: string } }>;
export type BookInput = Readonly<{ id: string; reference: string }> & BookContent;

const dayMs = 86_400_000, day = (date: Date) => date.toISOString().slice(0, 10);
export const nextDay = (date: string) => day(new Date(Date.parse(date) + dayMs));
/** Pins what was prepared. Its parts are always listed in the same order. */
export const bookDigest = (row: BookInput) => stepDigest([row.kind, row.periodId, row.reference, ...(row.kind === 'ACCOUNTS' ? [row.content.add.map(x => [x.code, x.name, x.accountType]), row.content.stop, row.content.resume]
  : row.kind === 'PERIODS' ? row.content.periods.map(x => [x.startDate, x.endDate]) : row.kind === 'OPENING' ? row.content.lines.map(x => [x.accountId, x.side, x.amount]) : [row.content.review])]);

function list<T>(input: Record<string, unknown>, field: string, max: number, read: (row: Record<string, unknown>) => T): T[] {
  const value = input[field];
  if (!Array.isArray(value) || value.length > max) return invalid(field, 'Send a list of at most ' + max + ' items.');
  return value.map((row: unknown) => row && typeof row === 'object' && !Array.isArray(row) ? read(row as Record<string, unknown>) : invalid(field, 'Every item must be an object.'));
}
const ids = (input: Record<string, unknown>, field: string) => { const value = input[field]; return Array.isArray(value) && value.length <= 500 ? value.map((id: unknown) => financeUuid({ [field]: id }, field)!).sort() : invalid(field, 'Send a list of accounts.'); };
const once = (values: readonly string[], field: string, message: string) => { if (new Set(values).size !== values.length) invalid(field, message); };
const text = (row: Record<string, unknown>, field: string, max: number) => financeString(row, field, max).trim();

export function bookInput(input: Record<string, unknown>): BookInput {
  const parts: Record<string, readonly string[]> = { ACCOUNTS: ['add', 'stop', 'resume'], PERIODS: ['periods'], OPENING: ['periodId', 'lines'], CLOSE: ['periodId', 'review'] };
  const kind = String(input.kind), fields = Object.hasOwn(parts, kind) ? parts[kind]! : invalid('kind', 'Choose accounts, periods, opening balances or closing.');
  exactFields(input, ['id', 'kind', 'reference', ...fields]);
  const base = { id: financeUuid(input, 'id')!, reference: text(input, 'reference', 200) };
  if (kind === 'ACCOUNTS') {
    const add = list(input, 'add', 500, row => { exactFields(row, ['code', 'name', 'accountType']); return { code: text(row, 'code', 50), name: text(row, 'name', 200), accountType: accountTypes.find(type => type === row.accountType) ?? invalid('accountType', 'Choose a listed account type.') }; });
    const stop = ids(input, 'stop'), resume = ids(input, 'resume');
    if (!add.length && !stop.length && !resume.length) invalid('add', 'Nothing to change.');
    once(add.map(row => row.code), 'add', 'An account code appears twice.'); once([...stop, ...resume], 'stop', 'An account appears twice.');
    return { ...base, kind, periodId: null, content: { add, stop, resume } };
  }
  if (kind === 'PERIODS') {
    const periods = list(input, 'periods', 24, row => { exactFields(row, ['startDate', 'endDate']); return { startDate: day(financeDate(row, 'startDate')!), endDate: day(financeDate(row, 'endDate')!) }; });
    if (!periods.length) invalid('periods', 'Add at least one period.');
    if (periods.some((row, i) => row.endDate < row.startDate || (i > 0 && row.startDate !== nextDay(periods[i - 1]!.endDate)))) invalid('periods', 'Each period must end after it starts, and the next must start on the following day.');
    return { ...base, kind, periodId: null, content: { periods } };
  }
  const periodId = financeUuid(input, 'periodId')!;
  if (kind === 'CLOSE') return { ...base, kind, periodId, content: { review: typeof input.review === 'string' && /^[0-9a-f]{64}$/.test(input.review) ? input.review : invalid('review', 'Reload the page and try again.') } };
  const lines = list(input, 'lines', 500, row => {
    exactFields(row, ['accountId', 'side', 'amount']);
    let amount = ''; try { amount = satangText(thbSatang(String(row.amount))); } catch { invalid('amount', 'Use a positive THB amount with at most two decimals.'); }
    const side: OpeningLine['side'] = row.side === 'DEBIT' || row.side === 'CREDIT' ? row.side : invalid('side', 'Choose debit or credit.');
    return { accountId: financeUuid(row, 'accountId')!, side, amount };
  });
  const sum = (side: string) => lines.filter(row => row.side === side).reduce((total, row) => total + thbSatang(row.amount), 0n);
  if (lines.length < 2 || sum('DEBIT') !== sum('CREDIT')) invalid('lines', 'Total debit ' + satangText(sum('DEBIT')) + ' must equal total credit ' + satangText(sum('CREDIT')) + '.');
  once(lines.map(row => row.accountId), 'lines', 'An account appears twice.');
  return { ...base, kind: 'OPENING', periodId, content: { lines } };
}

export type CloseFacts = Readonly<{ periodOver: boolean; earlierOpen: number; movementsWaiting: number; movementsHeld: number; paymentsUnposted: number; invoicesUnposted: number; draftsUnposted: number; balanced: boolean; openingMissing: boolean; bankMonthsChecked: number; bankMonthsUnchecked: number }>;
export type CloseBlock = 'PERIOD_NOT_OVER' | 'EARLIER_PERIOD_OPEN' | 'MOVEMENTS_NOT_POSTED' | 'PAYMENTS_NOT_POSTED' | 'INVOICES_NOT_POSTED' | 'DRAFTS_NOT_POSTED' | 'NOT_BALANCED';
export type CloseNote = 'NO_OPENING_BALANCE' | 'NO_BANK_MONTH_CHECKED' | 'BANK_MONTH_UNCHECKED';
/** Anything the system knows is missing stops the close. Matters only the accountant can judge are shown, not decided. */
export function closeChecks(f: CloseFacts): { blocks: CloseBlock[]; notes: CloseNote[] } {
  const pick = <T,>(rows: ReadonlyArray<readonly [boolean, T]>) => rows.flatMap(([on, code]) => on ? [code] : []);
  return {
    blocks: pick<CloseBlock>([[!f.periodOver, 'PERIOD_NOT_OVER'], [f.earlierOpen > 0, 'EARLIER_PERIOD_OPEN'], [f.movementsWaiting + f.movementsHeld > 0, 'MOVEMENTS_NOT_POSTED'], [f.paymentsUnposted > 0, 'PAYMENTS_NOT_POSTED'],
      [f.invoicesUnposted > 0, 'INVOICES_NOT_POSTED'], [f.draftsUnposted > 0, 'DRAFTS_NOT_POSTED'], [!f.balanced, 'NOT_BALANCED']]),
    notes: pick<CloseNote>([[f.openingMissing, 'NO_OPENING_BALANCE'], [f.bankMonthsChecked === 0, 'NO_BANK_MONTH_CHECKED'], [f.bankMonthsUnchecked > 0, 'BANK_MONTH_UNCHECKED']]),
  };
}
export type BalanceRow = Readonly<{ accountId: string; code: string; name: string; accountType: string; isActive: boolean; opening: bigint; debit: bigint; credit: bigint }>;
/** One line for each account: opening and closing are debit less credit, so a credit balance is negative. */
export function trialBalanceView(rows: readonly BalanceRow[]) {
  const total = (pick: (row: BalanceRow) => bigint) => rows.reduce((sum, row) => sum + pick(row), 0n);
  const opening = total(row => row.opening), debit = total(row => row.debit), credit = total(row => row.credit);
  return { rows: rows.map(row => ({ ...row, opening: satangText(row.opening), debit: satangText(row.debit), credit: satangText(row.credit), closing: satangText(row.opening + row.debit - row.credit) })),
    totalDebit: satangText(debit), totalCredit: satangText(credit), balanced: opening === 0n && debit === credit };
}
