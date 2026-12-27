import { Prisma } from '@prisma/client';

import { exactFields as exact, stepEvidence, stepVersion, type StepEvidence } from './finance-step';
import { financeDate, financeNullableString, financePositiveDecimal, financeString, financeUuid } from './finance-validation';
import { chequeInvalid as invalid, chequeToday } from './payment-cheque-contract';

// ACC15.1 (Owner, 16 November 2026): scrap or surplus sales, rentals, sales of old assets and other services.
// Nothing here knows a tax rate, an account or a person. Tax the payer kept back is copied from their paper.
export const incomeKinds = ['SCRAP', 'RENTAL', 'ASSET', 'SERVICE'] as const;
export type IncomeKind = (typeof incomeKinds)[number];
export const incomeMethods = {
  TRANSFER: { required: ['TRANSFER_SLIP'], optional: ['COMPANY_RECEIPT', 'WHT_CERTIFICATE'] },
  CHEQUE: { required: ['CHEQUE_COPY', 'CHEQUE_CLEARANCE'], optional: ['COMPANY_RECEIPT', 'WHT_CERTIFICATE'] },
  CASH: { required: ['COMPANY_RECEIPT'], optional: ['WHT_CERTIFICATE'] },
} as const;
export type IncomeMethod = keyof typeof incomeMethods;
export const incomeActions = {
  APPROVE: { from: 'SUBMITTED', to: 'APPROVED', right: 'approve' }, REJECT: { from: 'SUBMITTED', to: 'REJECTED', right: 'approve' }, CANCEL: { from: 'SUBMITTED|APPROVED', to: 'CANCELLED', right: 'prepare' },
  RECEIVE: { from: 'APPROVED', to: 'RECEIVED', right: 'receive' }, PAPERS: { from: 'RECEIVED', to: 'RECEIVED', right: 'receive' }, RETURN: { from: 'RECEIVED', to: 'APPROVED', right: 'receive' },
} as const satisfies Record<string, { from: string; to: string; right: string }>;
export type IncomeAction = keyof typeof incomeActions;
export type IncomeInput = Readonly<{ requestKey: string; kind: IncomeKind; payerName: string; payerTaxId: string | null; payerAddress: string | null; description: string; amount: Prisma.Decimal; agreedOn: Date; dueOn: Date | null;
  rentalFrom: Date | null; rentalThrough: Date | null; evidence: readonly StepEvidence[] }>;
export type IncomeReceipt = Readonly<{ method: IncomeMethod; date: Date; reference: string | null; withheld: Prisma.Decimal }>;
export type IncomeCommand = Readonly<{ requestKey: string; expectedVersion: number; note: string | null; reason: string | null; receipt: IncomeReceipt | null; evidence: readonly StepEvidence[] }>;

const past = (input: Record<string, unknown>, field: string, today: string) => {
  const date = financeDate(input, field)!;
  return date.toISOString().slice(0, 10) > today ? invalid(field, 'Cannot be in the future.') : date;
};
export function incomeInput(input: Record<string, unknown>, today = chequeToday()): IncomeInput {
  const kind = incomeKinds.find(item => item === input.kind) ?? invalid('kind', 'Choose a listed kind of income.'), rental = kind === 'RENTAL';
  exact(input, ['requestKey', 'kind', 'payerName', 'payerTaxId', 'payerAddress', 'description', 'amount', 'agreedOn', 'dueOn', 'evidence', ...(rental ? ['rentalFrom', 'rentalThrough'] : [])]);
  const amount = financePositiveDecimal(input, 'amount');
  if (amount.isZero() || !amount.isFinite() || amount.gte('1e16')) invalid('amount', 'Must be greater than zero.');
  const rentalFrom = rental ? financeDate(input, 'rentalFrom') : null, rentalThrough = rental ? financeDate(input, 'rentalThrough') : null;
  if (rentalFrom && rentalThrough! < rentalFrom) invalid('rentalThrough', 'Cannot be before the first day of the rental.');
  return { requestKey: financeUuid(input, 'requestKey')!, kind, payerName: financeString(input, 'payerName', 200), payerTaxId: financeNullableString(input, 'payerTaxId', 20), payerAddress: financeNullableString(input, 'payerAddress', 500),
    description: financeString(input, 'description', 5000), amount, agreedOn: past(input, 'agreedOn', today), dueOn: financeDate(input, 'dueOn', true), rentalFrom, rentalThrough, evidence: stepEvidence(input.evidence, ['AGREEMENT']) };
}
export function incomeCommand(action: IncomeAction, input: Record<string, unknown>, today = chequeToday()): IncomeCommand {
  const reasoned = ['REJECT', 'CANCEL', 'RETURN'].includes(action), receive = action === 'RECEIVE';
  exact(input, ['requestKey', 'expectedVersion', 'note', ...(reasoned ? ['reason'] : []), ...(receive ? ['method', 'date', 'reference', 'withheld'] : []), ...(receive || action === 'PAPERS' || action === 'RETURN' ? ['evidence'] : [])]);
  const receipt = receive ? receiptFacts(input, today) : null, papers = receipt && incomeMethods[receipt.method];
  const evidence = papers ? stepEvidence(input.evidence, papers.required, papers.optional) : action === 'RETURN' ? stepEvidence(input.evidence, ['RETURN_PROOF']) : action === 'PAPERS' ? stepEvidence(input.evidence, [], ['COMPANY_RECEIPT', 'WHT_CERTIFICATE']) : [];
  if (action === 'PAPERS' && !evidence.length) invalid('evidence', 'Attach at least one document.');
  return { requestKey: financeUuid(input, 'requestKey')!, expectedVersion: stepVersion(input), note: financeNullableString(input, 'note'), reason: reasoned ? financeString(input, 'reason', 5000) : null, receipt, evidence };
}
function receiptFacts(input: Record<string, unknown>, today: string): IncomeReceipt {
  const method = (Object.keys(incomeMethods) as IncomeMethod[]).find(item => item === input.method) ?? invalid('method', 'Use TRANSFER, CHEQUE or CASH.');
  // Always stated, so "nothing was withheld" is somebody's answer and never a guess.
  if (typeof input.withheld !== 'string' || !/^\d{1,16}(\.\d{1,2})?$/.test(input.withheld)) return invalid('withheld', 'Enter the tax the payer withheld, or 0.');
  return { method, date: past(input, 'date', today), reference: method === 'CASH' ? financeNullableString(input, 'reference', 200) : financeString(input, 'reference', 200), withheld: new Prisma.Decimal(input.withheld) };
}
/** The one paper that proves this money. It can prove no other live receipt. */
export const proofKind = (method: IncomeMethod) => incomeMethods[method].required[0];
