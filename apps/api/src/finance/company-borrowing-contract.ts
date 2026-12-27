import { Prisma } from '@prisma/client';

import { exactFields as exact, stepEvidence, stepVersion, type StepEvidence } from './finance-step';
import { financeDate, financeNullableString, financePositiveDecimal, financeString, financeUuid } from './finance-validation';
import { chequeInvalid as invalid, chequeToday } from './payment-cheque-contract';

// ACC15.1 (Owner, 16 November 2026): the Company borrows from directors, finance companies and individuals, with or
// without interest. The interest terms are the words of the agreement; nothing here calculates or schedules anything.
export const lenderKinds = ['DIRECTOR', 'LENDER', 'PERSON'] as const;
export type LenderKind = (typeof lenderKinds)[number];
export const borrowingMethods = {
  TRANSFER: { required: ['TRANSFER_SLIP'], optional: ['COMPANY_RECEIPT'] },
  CHEQUE: { required: ['CHEQUE_COPY', 'CHEQUE_CLEARANCE'], optional: ['COMPANY_RECEIPT'] },
  CASH: { required: ['COMPANY_RECEIPT'], optional: [] },
} as const;
export type BorrowingMethod = keyof typeof borrowingMethods;
/** Steps on the agreement, and steps on one receipt of money. */
export const borrowingActions = {
  APPROVE: { from: 'SUBMITTED', to: 'APPROVED', right: 'approve', receipt: false }, REJECT: { from: 'SUBMITTED', to: 'REJECTED', right: 'approve', receipt: false },
  CANCEL: { from: 'SUBMITTED|APPROVED', to: 'CANCELLED', right: 'prepare', receipt: false }, RECEIVE: { from: 'APPROVED', to: 'APPROVED', right: 'receive', receipt: false },
  CONFIRM: { from: 'RECORDED', to: 'CONFIRMED', right: 'approve', receipt: true }, REFUSE: { from: 'RECORDED', to: 'REFUSED', right: 'approve', receipt: true },
  WITHDRAW: { from: 'RECORDED', to: 'WITHDRAWN', right: 'receive', receipt: true }, RETURN: { from: 'CONFIRMED', to: 'RETURNED', right: 'receive', receipt: true },
} as const satisfies Record<string, { from: string; to: string; right: string; receipt: boolean }>;
export type BorrowingAction = keyof typeof borrowingActions;
export type BorrowingInput = Readonly<{ requestKey: string; lenderKind: LenderKind; lenderName: string; lenderTaxId: string | null; lenderAddress: string | null; agreementReference: string; agreedOn: Date; purpose: string;
  principal: Prisma.Decimal; interestTerms: string | null; evidence: readonly StepEvidence[] }>;
export type BorrowingMoney = Readonly<{ amount: Prisma.Decimal; method: BorrowingMethod; receivedOn: Date; reference: string | null }>;
export type BorrowingCommand = Readonly<{ requestKey: string; expectedVersion: number; receiptId: string | null; note: string | null; reason: string | null; money: BorrowingMoney | null; evidence: readonly StepEvidence[] }>;

const past = (input: Record<string, unknown>, field: string, today: string) => {
  const date = financeDate(input, field)!;
  return date.toISOString().slice(0, 10) > today ? invalid(field, 'Cannot be in the future.') : date;
};
const money = (input: Record<string, unknown>, field: string) => {
  const amount = financePositiveDecimal(input, field);
  return amount.isZero() || !amount.isFinite() || amount.gte('1e16') ? invalid(field, 'Must be greater than zero.') : amount;
};
export function borrowingInput(input: Record<string, unknown>, today = chequeToday()): BorrowingInput {
  exact(input, ['requestKey', 'lenderKind', 'lenderName', 'lenderTaxId', 'lenderAddress', 'agreementReference', 'agreedOn', 'purpose', 'principal', 'interestBearing', 'interestTerms', 'evidence']);
  // Always answered, so "interest-free" is never a guess.
  if (typeof input.interestBearing !== 'boolean') return invalid('interestBearing', 'Say whether the agreement has interest.');
  if (!input.interestBearing && input.interestTerms != null) invalid('interestTerms', 'An interest-free agreement has no interest terms.');
  return { requestKey: financeUuid(input, 'requestKey')!, lenderKind: lenderKinds.find(item => item === input.lenderKind) ?? invalid('lenderKind', 'Choose a listed kind of lender.'), lenderName: financeString(input, 'lenderName', 200),
    lenderTaxId: financeNullableString(input, 'lenderTaxId', 20), lenderAddress: financeNullableString(input, 'lenderAddress', 500), agreementReference: financeString(input, 'agreementReference', 100), agreedOn: past(input, 'agreedOn', today),
    purpose: financeString(input, 'purpose', 5000), principal: money(input, 'principal'), interestTerms: input.interestBearing ? financeString(input, 'interestTerms', 5000) : null, evidence: stepEvidence(input.evidence, ['AGREEMENT']) };
}
export function borrowingCommand(action: BorrowingAction, input: Record<string, unknown>, today = chequeToday()): BorrowingCommand {
  const reasoned = ['REJECT', 'CANCEL', 'REFUSE', 'WITHDRAW', 'RETURN'].includes(action), receive = action === 'RECEIVE', onReceipt = borrowingActions[action].receipt;
  exact(input, ['requestKey', 'expectedVersion', 'note', ...(onReceipt ? ['receiptId'] : []), ...(reasoned ? ['reason'] : []), ...(receive ? ['amount', 'method', 'date', 'reference'] : []), ...(receive || action === 'RETURN' ? ['evidence'] : [])]);
  const facts = receive ? moneyFacts(input, today) : null, papers = facts && borrowingMethods[facts.method];
  return { requestKey: financeUuid(input, 'requestKey')!, expectedVersion: stepVersion(input), receiptId: onReceipt ? financeUuid(input, 'receiptId')! : null, note: financeNullableString(input, 'note'), reason: reasoned ? financeString(input, 'reason', 5000) : null,
    money: facts, evidence: papers ? stepEvidence(input.evidence, papers.required, papers.optional) : action === 'RETURN' ? stepEvidence(input.evidence, ['RETURN_PROOF']) : [] };
}
function moneyFacts(input: Record<string, unknown>, today: string): BorrowingMoney {
  const method = (Object.keys(borrowingMethods) as BorrowingMethod[]).find(item => item === input.method) ?? invalid('method', 'Use TRANSFER, CHEQUE or CASH.');
  return { amount: money(input, 'amount'), method, receivedOn: past(input, 'date', today), reference: method === 'CASH' ? financeNullableString(input, 'reference', 200) : financeString(input, 'reference', 200) };
}
/** The one paper that proves this money. It can prove no other live receipt. */
export const borrowingProof = (method: BorrowingMethod) => borrowingMethods[method].required[0];
