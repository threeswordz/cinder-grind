import { Prisma } from '@prisma/client';

import { chequeInvalid as invalid } from './payment-cheque-contract';
import { financeDate, financeNullableString, financePositiveDecimal, financeString, financeUuid } from './finance-validation';

// ACC12 (16 November 2026): prepared on the 1st of the next month, then checked by someone else.
export const bankActions = {
  SAVE: { permission: 'finance.bank_reconciliation.prepare', from: 'DRAFT', to: 'DRAFT' },
  SUBMIT: { permission: 'finance.bank_reconciliation.prepare', from: 'DRAFT', to: 'SUBMITTED' },
  CANCEL: { permission: 'finance.bank_reconciliation.prepare', from: 'DRAFT', to: 'CANCELLED' },
  CHECK: { permission: 'finance.bank_reconciliation.check', from: 'SUBMITTED', to: 'CHECKED' },
  RETURN: { permission: 'finance.bank_reconciliation.check', from: 'SUBMITTED', to: 'DRAFT' },
} as const;
export type BankAction = keyof typeof bankActions;
export type BankLine = Readonly<{ occurredOn: Date; direction: 'INBOUND' | 'OUTBOUND'; amount: Prisma.Decimal; reference: string | null; description: string | null;
  explanation: string | null; paymentIds: readonly string[] }>;
export type BankStart = Readonly<{ requestKey: string; bankName: string; accountNumber: string; month: Date; openingBalance: Prisma.Decimal; closingBalance: Prisma.Decimal }>;
export type BankCommand = Readonly<{ requestKey: string; expectedVersion: number; reason: string | null;
  statement: Readonly<{ openingBalance: Prisma.Decimal; closingBalance: Prisma.Decimal; lines: readonly BankLine[] }> | null }>;

export const monthEnd = (month: Date) => new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0));
export const nextMonth = (month: Date, by = 1) => new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + by, 1));

function exact(input: Record<string, unknown>, allowed: readonly string[]) {
  const extra = Object.keys(input).find(key => !allowed.includes(key));
  if (extra) invalid(extra, 'Unexpected field.');
}
// An overdrawn account has a negative balance.
function balance(input: Record<string, unknown>, field: string) {
  const value = input[field];
  return typeof value === 'string' && /^-?\d{1,15}(\.\d{1,2})?$/.test(value) ? new Prisma.Decimal(value) : invalid(field, 'Enter a balance with at most two decimals.');
}
function lineInput(value: unknown, month: { from: string; to: string } | null): BankLine {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('lines', 'Every statement line must be an object.');
  const row = value as Record<string, unknown>;
  exact(row, ['date', 'direction', 'amount', 'reference', 'description', 'explanation', 'paymentIds']);
  if (row.direction !== 'INBOUND' && row.direction !== 'OUTBOUND') return invalid('direction', 'Use INBOUND or OUTBOUND.');
  const occurredOn = financeDate(row, 'date')!, day = occurredOn.toISOString().slice(0, 10), amount = financePositiveDecimal(row, 'amount'), ids = row.paymentIds ?? [];
  if (month && (day < month.from || day > month.to)) invalid('date', 'A statement line is outside this month: ' + day + '.');
  if (amount.isZero() || !amount.isFinite() || amount.gte('1e15')) invalid('amount', 'Must be greater than zero.');
  if (!Array.isArray(ids) || ids.length > 100) return invalid('paymentIds', 'Match at most 100 payments to one line.');
  const paymentIds = ids.map(id => financeUuid({ paymentIds: id }, 'paymentIds')!).sort(), explanation = financeNullableString(row, 'explanation');
  if (explanation && paymentIds.length) invalid('explanation', 'Match a line to payments or explain it, not both.');
  return { occurredOn, direction: row.direction, amount, reference: financeNullableString(row, 'reference', 200), description: financeNullableString(row, 'description'), explanation, paymentIds };
}

export function bankStart(input: Record<string, unknown>): BankStart {
  exact(input, ['requestKey', 'bankName', 'accountNumber', 'month', 'openingBalance', 'closingBalance']);
  if (typeof input.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) return invalid('month', 'Use YYYY-MM.');
  const accountNumber = financeString(input, 'accountNumber', 40).replace(/[\s-]/g, '');
  if (!/^\d{6,20}$/.test(accountNumber)) invalid('accountNumber', 'Enter 6 to 20 digits.');
  return { requestKey: financeUuid(input, 'requestKey')!, bankName: financeString(input, 'bankName', 120), accountNumber, month: new Date(input.month + '-01'),
    openingBalance: balance(input, 'openingBalance'), closingBalance: balance(input, 'closingBalance') };
}

export function bankCommand(action: BankAction, input: Record<string, unknown>, month: { from: string; to: string } | null = null): BankCommand {
  const save = action === 'SAVE', reasoned = action === 'RETURN' || action === 'CANCEL';
  exact(input, ['requestKey', 'expectedVersion', ...(save ? ['openingBalance', 'closingBalance', 'lines'] : []), ...(reasoned ? ['reason'] : [])]);
  if (!Number.isSafeInteger(input.expectedVersion) || Number(input.expectedVersion) < 1) invalid('expectedVersion', 'Must be a positive whole number.');
  if (save && (!Array.isArray(input.lines) || input.lines.length > 1000)) invalid('lines', 'Enter at most 1,000 statement lines.');
  const lines = save ? (input.lines as unknown[]).map(row => lineInput(row, month)) : [], ids = lines.flatMap(line => line.paymentIds);
  if (new Set(ids).size !== ids.length) invalid('paymentIds', 'A payment can be matched only once.');
  return { requestKey: financeUuid(input, 'requestKey')!, expectedVersion: Number(input.expectedVersion), reason: reasoned ? financeString(input, 'reason', 5000) : null,
    statement: save ? { openingBalance: balance(input, 'openingBalance'), closingBalance: balance(input, 'closingBalance'), lines } : null };
}

export type LatePayment = Readonly<{ paymentId: string; lineNumber: number; note: string }>;
export function latePayment(input: Record<string, unknown>): LatePayment {
  exact(input, ['paymentId', 'lineNumber', 'note', 'requestKey']);
  if (!Number.isSafeInteger(input.lineNumber) || Number(input.lineNumber) < 1) invalid('lineNumber', 'Must be a positive whole number.');
  return { paymentId: financeUuid(input, 'paymentId')!, lineNumber: Number(input.lineNumber), note: financeString(input, 'note', 2000) };
}

/** Problems that stop a month from being sent for checking. */
export function bankProblems(row: Readonly<{ openingBalance: Prisma.Decimal; closingBalance: Prisma.Decimal; lines: ReadonlyArray<Readonly<{ lineNumber: number; direction: string; amount: Prisma.Decimal;
  explanation: string | null; matches: ReadonlyArray<Readonly<{ payment: Readonly<{ state: string; amount: Prisma.Decimal }> }>> }>> }>) {
  const zero = new Prisma.Decimal(0), net = row.lines.reduce((sum, line) => line.direction === 'INBOUND' ? sum.plus(line.amount) : sum.minus(line.amount), zero);
  const difference = row.openingBalance.plus(net).minus(row.closingBalance);
  const lines = row.lines.filter(line => line.matches.some(m => m.payment.state !== 'APPROVED') ||
    !line.explanation && !line.matches.reduce((sum, m) => sum.plus(m.payment.amount), zero).equals(line.amount)).map(line => line.lineNumber);
  return { difference, unresolvedLines: lines };
}
