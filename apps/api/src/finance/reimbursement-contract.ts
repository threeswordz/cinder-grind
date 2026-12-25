import { Prisma } from '@prisma/client';

import { exactFields as exact, stepEvidence, stepVersion, type StepEvidence } from './finance-step';
import { financeDate, financeNullableString, financePositiveDecimal, financeString, financeUuid } from './finance-validation';
import { chequeInvalid as invalid, chequeToday } from './payment-cheque-contract';

// ACC05.1 (DEC-047, 16 November 2026).
export const reimbursementActions = {
  REVIEW: { from: ['SUBMITTED'], to: 'REVIEWED' }, APPROVE: { from: ['SUBMITTED', 'REVIEWED'], to: 'APPROVED' }, REJECT: { from: ['SUBMITTED', 'REVIEWED'], to: 'REJECTED' },
  CANCEL: { from: ['SUBMITTED', 'REVIEWED', 'APPROVED'], to: 'CANCELLED' }, PAY: { from: ['APPROVED'], to: 'PAID' }, RECEIVE: { from: ['PAID'], to: 'RECEIVED' }, FAIL: { from: ['PAID'], to: 'APPROVED' },
} as const satisfies Record<string, { from: readonly string[]; to: string }>;
export type ReimbursementAction = keyof typeof reimbursementActions;
export type ReimbursementInput = Readonly<{ requestKey: string; amount: Prisma.Decimal; spentOn: Date; description: string; advanceReason: string; evidence: readonly StepEvidence[] }>;
export type ReimbursementCommand = Readonly<{ requestKey: string; expectedVersion: number; note: string | null; reason: string | null; method: 'TRANSFER' | 'CASH' | null; date: Date | null;
  reference: string | null; evidence: readonly StepEvidence[] }>;

const past = (input: Record<string, unknown>, field: string, today: string) => {
  const date = financeDate(input, field)!;
  return date.toISOString().slice(0, 10) > today ? invalid(field, 'Cannot be in the future.') : date;
};
export function reimbursementInput(input: Record<string, unknown>, today = chequeToday()): ReimbursementInput {
  exact(input, ['requestKey', 'amount', 'spentOn', 'description', 'advanceReason', 'evidence']);
  const amount = financePositiveDecimal(input, 'amount');
  if (amount.isZero() || !amount.isFinite() || amount.gte('1e16')) invalid('amount', 'Must be greater than zero.');
  return { requestKey: financeUuid(input, 'requestKey')!, amount, spentOn: past(input, 'spentOn', today), description: financeString(input, 'description', 5000),
    advanceReason: financeString(input, 'advanceReason', 5000), evidence: stepEvidence(input.evidence, ['RECEIPT', 'PAYMENT_PROOF'], ['PRIOR_APPROVAL']) };
}
export function reimbursementCommand(action: ReimbursementAction, input: Record<string, unknown>, today = chequeToday()): ReimbursementCommand {
  const reasoned = ['REJECT', 'CANCEL', 'FAIL'].includes(action), pay = action === 'PAY';
  exact(input, ['requestKey', 'expectedVersion', 'note', ...(reasoned ? ['reason'] : []), ...(pay ? ['method', 'date', 'reference'] : []), ...(pay || action === 'FAIL' ? ['evidence'] : [])]);
  if (pay && input.method !== 'TRANSFER' && input.method !== 'CASH') invalid('method', 'Use TRANSFER or CASH.');
  const method = pay ? input.method as 'TRANSFER' | 'CASH' : null;
  return { requestKey: financeUuid(input, 'requestKey')!, expectedVersion: stepVersion(input), note: financeNullableString(input, 'note'), reason: reasoned ? financeString(input, 'reason', 5000) : null, method,
    date: pay ? past(input, 'date', today) : null, reference: method === 'TRANSFER' ? financeString(input, 'reference', 200) : pay ? financeNullableString(input, 'reference') : null,
    evidence: method === 'TRANSFER' ? stepEvidence(input.evidence, ['TRANSFER_SLIP']) : method === 'CASH' ? stepEvidence(input.evidence, ['SIGNED_VOUCHER', 'RECIPIENT_RECEIPT'])
      : action === 'FAIL' ? stepEvidence(input.evidence, ['FAILURE_PROOF']) : [] };
}
