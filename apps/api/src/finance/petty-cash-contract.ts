import { Prisma } from '@prisma/client';

import { chequeInvalid as invalid, chequeToday } from './payment-cheque-contract';
import { financeDate, financeNullableString, financePositiveDecimal, financeString, financeUuid } from './finance-validation';

// NANCY-06, PM-CASH-01, SS15, ACC07 (DEC-047) and the Owner's 26 December 2026 top-up rule.
export const pettyCashActions = {
  REVIEW: { from: ['SUBMITTED'], to: 'REVIEWED', permission: 'finance.petty_cash.review' },
  APPROVE: { from: ['SUBMITTED', 'REVIEWED'], to: 'APPROVED', permission: 'finance.petty_cash.approve' },
  REJECT: { from: ['SUBMITTED', 'REVIEWED'], to: 'REJECTED', permission: null },
  CANCEL: { from: ['SUBMITTED', 'REVIEWED', 'APPROVED'], to: 'CANCELLED', permission: null },
  PAY: { from: ['APPROVED'], to: 'PAID', permission: 'finance.petty_cash.request' },
  // Returned cash has one step: the main fund's holder confirms it. The service enforces that route.
  RECEIVE: { from: ['APPROVED', 'SUBMITTED'], to: 'RECEIVED', permission: 'finance.petty_cash.request' },
} as const satisfies Record<string, { from: readonly string[]; to: string; permission: string | null }>;
export type PettyCashAction = keyof typeof pettyCashActions;
export type FundKind = 'MAIN' | 'FIELD' | 'SITE';
export type RequestKind = 'LIMIT' | 'EXPENSE' | 'TOP_UP' | 'RETURN';
export type HandoverInput = Readonly<{ requestKey: string; expectedVersion: number; custodianUserId: string; reason: string }>;
export type PettyCashEvidence = Readonly<{ kind: string; documentId: string }>;
export type FundInput = Readonly<{ requestKey: string; kind: FundKind; projectId: string | null; custodianUserId: string }>;
export type RequestInput = Readonly<{ requestKey: string; kind: RequestKind; amount: Prisma.Decimal; description: string;
  projectId: string | null; evidence: readonly PettyCashEvidence[] }>;
export type CommandInput = Readonly<{ requestKey: string; expectedVersion: number; note: string | null; reason: string | null; date: Date | null;
  amount: Prisma.Decimal | null; recipientName: string | null; receiptMissingReason: string | null; evidence: readonly PettyCashEvidence[] }>;

function exact(input: Record<string, unknown>, allowed: readonly string[]) {
  const extra = Object.keys(input).find(key => !allowed.includes(key));
  if (extra) invalid(extra, 'Unexpected field.');
}
function evidenceRows(value: unknown, kinds: readonly string[], limit: number): PettyCashEvidence[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) return invalid('evidence', 'Attach at most ' + limit + ' documents.');
  return value.map((row: unknown) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return invalid('evidence', 'Each item needs a kind and a document.');
    const item = row as Record<string, unknown>;
    exact(item, ['kind', 'documentId']);
    if (!kinds.includes(String(item.kind))) invalid('evidence', 'Use: ' + kinds.join(', ') + '.');
    return { kind: String(item.kind), documentId: financeUuid(item, 'documentId')! };
  }).sort((a, b) => a.kind.localeCompare(b.kind) || a.documentId.localeCompare(b.documentId));
}
function choice<T extends string>(input: Record<string, unknown>, field: string, values: readonly T[]): T {
  return values.includes(input[field] as T) ? input[field] as T : invalid(field, 'Use: ' + values.join(', ') + '.');
}
function money(input: Record<string, unknown>) {
  const value = financePositiveDecimal(input, 'amount');
  // isPositive() accepts zero, so refuse it here.
  return value.isZero() || !value.isFinite() || value.gte('1e16') ? invalid('amount', 'Must be greater than zero.') : value;
}

export function fundInput(input: Record<string, unknown>): FundInput {
  exact(input, ['requestKey', 'kind', 'projectId', 'custodianUserId']);
  const kind = choice<FundKind>(input, 'kind', ['MAIN', 'FIELD', 'SITE']), projectId = financeUuid(input, 'projectId', true);
  if ((kind === 'SITE') !== (projectId !== null)) invalid('projectId', 'Only a site fund belongs to a project, and it needs one.');
  return { requestKey: financeUuid(input, 'requestKey')!, kind, projectId, custodianUserId: financeUuid(input, 'custodianUserId')! };
}

export function handoverInput(input: Record<string, unknown>): HandoverInput {
  exact(input, ['requestKey', 'expectedVersion', 'custodianUserId', 'reason']);
  if (!Number.isSafeInteger(input.expectedVersion) || Number(input.expectedVersion) < 1) invalid('expectedVersion', 'Must be a positive whole number.');
  return { requestKey: financeUuid(input, 'requestKey')!, expectedVersion: Number(input.expectedVersion), custodianUserId: financeUuid(input, 'custodianUserId')!, reason: financeString(input, 'reason', 5000) };
}

export function requestInput(input: Record<string, unknown>): RequestInput {
  const kind = choice<RequestKind>(input, 'kind', ['LIMIT', 'EXPENSE', 'TOP_UP', 'RETURN']), expense = kind === 'EXPENSE';
  exact(input, ['requestKey', 'kind', 'amount', 'description', ...(expense ? ['projectId', 'evidence'] : [])]);
  return { requestKey: financeUuid(input, 'requestKey')!, kind, amount: money(input), description: financeString(input, 'description', 5000),
    // Only the main fund accepts a claim without a project; the service checks which fund it is.
    projectId: expense ? financeUuid(input, 'projectId', true) : null, evidence: evidenceRows(input.evidence, ['SUPPORTING'], 10) };
}

export function commandInput(action: PettyCashAction, input: Record<string, unknown>, today = chequeToday()): CommandInput {
  const closing = action === 'REJECT' || action === 'CANCEL', pay = action === 'PAY', dated = pay || action === 'RECEIVE';
  exact(input, ['requestKey', 'expectedVersion', 'note', ...(closing ? ['reason'] : []), ...(dated ? ['date'] : []),
    ...(pay ? ['amount', 'recipientName', 'receiptMissingReason', 'evidence'] : [])]);
  if (!Number.isSafeInteger(input.expectedVersion) || Number(input.expectedVersion) < 1) invalid('expectedVersion', 'Must be a positive whole number.');
  const evidence = pay ? evidenceRows(input.evidence, ['SIGNED_VOUCHER', 'RECIPIENT_RECEIPT', 'EXPENSE_CERTIFICATE'], 2) : [];
  const receiptMissingReason = pay ? financeNullableString(input, 'receiptMissingReason') : null;
  if (pay) {
    const expected = [receiptMissingReason ? 'EXPENSE_CERTIFICATE' : 'RECIPIENT_RECEIPT', 'SIGNED_VOUCHER'];
    if (evidence.map(row => row.kind).join() !== expected.join()) {
      invalid('evidence', 'Attach the signed voucher and the recipient receipt. Without a receipt, attach an expense certificate and give the reason.');
    }
  }
  const date = dated ? financeDate(input, 'date')! : null;
  if (date && date.toISOString().slice(0, 10) > today) invalid('date', 'Cannot be in the future.');
  return { requestKey: financeUuid(input, 'requestKey')!, expectedVersion: Number(input.expectedVersion), note: financeNullableString(input, 'note'),
    reason: closing ? financeString(input, 'reason', 5000) : null, date, amount: pay ? money(input) : null,
    recipientName: pay ? financeString(input, 'recipientName', 200) : null, receiptMissingReason, evidence };
}
