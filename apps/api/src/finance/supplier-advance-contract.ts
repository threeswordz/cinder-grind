import { Prisma } from '@prisma/client';

import { chequeInvalid as invalid, chequeToday } from './payment-cheque-contract';
import { financeDate, financeNullableString, financePositiveDecimal, financeString, financeUuid } from './finance-validation';

// ACC10.1-ACC10.4 (DEC-047, 16 November 2026).
export const advanceEvidence = { WITHOUT_PO: ['QUOTATION', 'DEPOSIT_REQUEST', 'AGREEMENT'], WITH_PO: ['DEPOSIT_REQUEST'], REFUND: ['REFUND_PROOF'] } as const;
export const advanceActions = {
  CONFIRM: 'finance.advance.confirm', CANCEL: null, PAY: 'finance.advance.manage', APPLY: 'finance.advance.manage',
  REFUND_DUE: 'finance.advance.manage', REFUND: 'finance.advance.manage',
} as const;
export type AdvanceAction = keyof typeof advanceActions;
export type AdvanceEvidence = Readonly<{ kind: string; documentId: string }>;
export type AdvanceInput = Readonly<{ requestKey: string; supplierId: string; purchaseOrderId: string | null; amount: Prisma.Decimal; reason: string;
  recovery: 'FIRST_BILL' | 'INSTALMENTS'; recoveryTerms: string; evidence: readonly AdvanceEvidence[] }>;
export type AdvanceCommand = Readonly<{ requestKey: string; expectedVersion: number; note: string | null; reason: string | null; date: Date | null;
  paymentMethod: string | null; invoiceId: string | null; amount: Prisma.Decimal | null; evidence: readonly AdvanceEvidence[] }>;

function exact(input: Record<string, unknown>, allowed: readonly string[]) {
  const extra = Object.keys(input).find(key => !allowed.includes(key));
  if (extra) invalid(extra, 'Unexpected field.');
}
function money(input: Record<string, unknown>) {
  const value = financePositiveDecimal(input, 'amount');
  return value.isZero() || !value.isFinite() || value.gte('1e16') ? invalid('amount', 'Must be greater than zero.') : value;
}
function evidenceRows(value: unknown, kinds: readonly string[]): AdvanceEvidence[] {
  const fail = () => invalid('evidence', 'Attach exactly one document for each of: ' + kinds.join(', ') + '.');
  if (!Array.isArray(value) || value.length !== kinds.length) return fail();
  const rows = value.map((row: unknown) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return fail();
    const item = row as Record<string, unknown>;
    exact(item, ['kind', 'documentId']);
    return { kind: String(item.kind), documentId: financeUuid(item, 'documentId')! };
  }).sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind));
  return rows.some((row, i) => row.kind !== kinds[i]) ? fail() : rows;
}

export function advanceInput(input: Record<string, unknown>): AdvanceInput {
  exact(input, ['requestKey', 'supplierId', 'purchaseOrderId', 'amount', 'reason', 'recovery', 'recoveryTerms', 'evidence']);
  const purchaseOrderId = financeUuid(input, 'purchaseOrderId', true), recovery = input.recovery;
  if (recovery !== 'FIRST_BILL' && recovery !== 'INSTALMENTS') return invalid('recovery', 'Use FIRST_BILL or INSTALMENTS.');
  return { requestKey: financeUuid(input, 'requestKey')!, supplierId: financeUuid(input, 'supplierId')!, purchaseOrderId, amount: money(input),
    reason: financeString(input, 'reason', 5000), recovery, recoveryTerms: financeString(input, 'recoveryTerms', 5000),
    evidence: evidenceRows(input.evidence, purchaseOrderId ? advanceEvidence.WITH_PO : advanceEvidence.WITHOUT_PO) };
}

export function advanceCommand(action: AdvanceAction, input: Record<string, unknown>, today = chequeToday()): AdvanceCommand {
  const reasoned = ['CANCEL', 'REFUND_DUE'].includes(action), bill = action === 'APPLY', refund = action === 'REFUND';
  exact(input, ['requestKey', 'expectedVersion', 'note', ...(reasoned ? ['reason'] : []), ...(bill ? ['invoiceId'] : []), ...(bill || refund ? ['amount'] : []),
    ...(action === 'PAY' || refund ? ['date'] : []), ...(action === 'PAY' ? ['paymentMethod'] : []), ...(refund ? ['evidence'] : [])]);
  if (!Number.isSafeInteger(input.expectedVersion) || Number(input.expectedVersion) < 1) invalid('expectedVersion', 'Must be a positive whole number.');
  const date = action === 'PAY' || refund ? financeDate(input, 'date')! : null;
  if (refund && date!.toISOString().slice(0, 10) > today) invalid('date', 'Cannot be in the future.');
  return { requestKey: financeUuid(input, 'requestKey')!, expectedVersion: Number(input.expectedVersion), note: financeNullableString(input, 'note'),
    reason: reasoned ? financeString(input, 'reason', 5000) : null, date, paymentMethod: action === 'PAY' ? financeString(input, 'paymentMethod', 120) : null,
    invoiceId: bill ? financeUuid(input, 'invoiceId') : null, amount: refund || bill && input.amount !== undefined ? money(input) : null,
    evidence: refund ? evidenceRows(input.evidence, advanceEvidence.REFUND) : [] };
}
