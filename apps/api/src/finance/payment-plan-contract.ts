import { Prisma } from '@prisma/client';

import { exactFields as exact, stepEvidence, stepVersion, type StepEvidence } from './finance-step';
import { financeDate, financeNullableString, financePositiveDecimal, financeString, financeUuid } from './finance-validation';
import { chequeInvalid as invalid } from './payment-cheque-contract';

// ACC11.2 (DEC-047): prepare, confirm, record, approve; then each instalment is an ordinary Payment.
export const paymentPlanActions = { CONFIRM: 'confirm', RECORD: 'manage', APPROVE: 'approve', CANCEL: null, PAY: 'manage' } as const;
export type PaymentPlanAction = keyof typeof paymentPlanActions;
export type InstalmentInput = Readonly<{ amount: Prisma.Decimal; dueDate: Date }>;
export type PaymentPlanInput = Readonly<{ requestKey: string; supplierInvoiceId: string | null; certificationId: string | null; conditions: string; instalments: readonly InstalmentInput[]; evidence: readonly StepEvidence[] }>;
export type PaymentPlanCommand = Readonly<{ requestKey: string; expectedVersion: number; note: string | null; reason: string | null; instalmentId: string | null; date: Date | null; paymentMethod: string | null }>;

export function paymentPlanInput(input: Record<string, unknown>): PaymentPlanInput {
  exact(input, ['requestKey', 'supplierInvoiceId', 'certificationId', 'conditions', 'instalments', 'evidence']);
  if (!Array.isArray(input.instalments) || input.instalments.length < 2 || input.instalments.length > 60) return invalid('instalments', 'Enter 2 to 60 instalments.');
  const instalments = input.instalments.map((row: unknown) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return invalid('instalments', 'Each instalment needs an amount and a due date.');
    const item = row as Record<string, unknown>;
    exact(item, ['amount', 'dueDate']);
    const amount = financePositiveDecimal(item, 'amount');
    if (amount.isZero() || !amount.isFinite() || amount.gte('1e16')) invalid('amount', 'Must be greater than zero.');
    return { amount, dueDate: financeDate(item, 'dueDate')! };
  });
  if (instalments.some((row, i) => i > 0 && row.dueDate <= instalments[i - 1]!.dueDate)) invalid('instalments', 'Each due date must be later than the one before.');
  const supplierInvoiceId = financeUuid(input, 'supplierInvoiceId', true), certificationId = financeUuid(input, 'certificationId', true);
  if ((supplierInvoiceId === null) === (certificationId === null)) invalid('supplierInvoiceId', 'Choose one supplier bill or one subcontractor certificate.');
  return { requestKey: financeUuid(input, 'requestKey')!, supplierInvoiceId, certificationId, conditions: financeString(input, 'conditions', 5000), instalments,
    evidence: stepEvidence(input.evidence, ['CONTRACT', 'CREDITOR_CONFIRMATION']) };
}
export function paymentPlanCommand(action: PaymentPlanAction, input: Record<string, unknown>): PaymentPlanCommand {
  const pay = action === 'PAY', cancel = action === 'CANCEL';
  exact(input, ['requestKey', 'expectedVersion', 'note', ...(cancel ? ['reason'] : []), ...(pay ? ['instalmentId', 'date', 'paymentMethod'] : [])]);
  return { requestKey: financeUuid(input, 'requestKey')!, expectedVersion: stepVersion(input), note: financeNullableString(input, 'note'), reason: cancel ? financeString(input, 'reason', 5000) : null,
    instalmentId: pay ? financeUuid(input, 'instalmentId') : null, date: pay ? financeDate(input, 'date')! : null, paymentMethod: pay ? financeString(input, 'paymentMethod', 120) : null };
}
