import { ConflictException } from '@nestjs/common';

import { replayChain, type Chain, type ChainEvent } from './finance-event-chain';
import { exactFields as exact, stepEvidence, type StepEvidence, type StepTx } from './finance-step';
import { financeDate, financeNullableString, financeString, financeUuid } from './finance-validation';
import { chequeInvalid as invalid, chequeToday } from './payment-cheque-contract';

// ACC04.1-ACC04.2 (DEC-047, 16 November 2026) for payments made by bank transfer or cash. Cheques have their own record.
export const PAYMENT_PROOF_ENTITY = 'PAYMENT_PROOF';
export const paymentProofActions = {
  SEND: { from: ['NONE'], to: 'SENT', evidence: ['TRANSFER_SLIP'] },
  CONFIRM: { from: ['SENT'], to: 'COMPLETED', evidence: ['BANK_CONFIRMATION', 'RECIPIENT_PROOF'] },
  CASH: { from: ['NONE'], to: 'COMPLETED', evidence: ['SIGNED_VOUCHER', 'RECIPIENT_RECEIPT'] },
  FAIL: { from: ['SENT'], to: 'FAILED', evidence: ['FAILURE_PROOF'] },
} as const satisfies Record<string, { from: readonly string[]; to: string; evidence: readonly string[] }>;
export type PaymentProofAction = keyof typeof paymentProofActions;
export type PaymentProofCommand = Readonly<{ requestKey: string; expectedVersion: number; note: string | null; date: string | null; reference: string | null; recipientName: string | null; evidence: readonly StepEvidence[] }>;

export function paymentProofCommand(action: PaymentProofAction, input: Record<string, unknown>, today = chequeToday()): PaymentProofCommand {
  const cash = action === 'CASH', send = action === 'SEND', dated = action !== 'FAIL', needsNote = cash || action === 'FAIL';
  exact(input, ['requestKey', 'expectedVersion', 'note', 'evidence', ...(dated ? ['date'] : []), ...(send ? ['reference'] : []), ...(cash ? ['recipientName'] : [])]);
  if (!Number.isSafeInteger(input.expectedVersion) || Number(input.expectedVersion) < 0) invalid('expectedVersion', 'Must be a whole number.');
  const date = dated ? financeDate(input, 'date')!.toISOString().slice(0, 10) : null;
  if (date && date > today) invalid('date', 'Cannot be in the future.');
  return { requestKey: financeUuid(input, 'requestKey')!, expectedVersion: Number(input.expectedVersion), note: needsNote ? financeString(input, 'note', 5000) : financeNullableString(input, 'note'), date,
    reference: send ? financeString(input, 'reference', 200) : null, recipientName: cash ? financeString(input, 'recipientName', 200) : null, evidence: stepEvidence(input.evidence, paymentProofActions[action].evidence) };
}

export function replayPaymentProof(events: readonly ChainEvent[]): Chain {
  return replayChain(events, paymentProofActions, () => { throw new ConflictException({ code: 'PAYMENT_PROOF_HISTORY_INVALID', detail: 'The saved payment evidence history is not valid.' }); });
}
export const paymentProofEvents = (tx: StepTx, companyId: string, paymentId: string) => tx.auditLog.findMany({ where: { companyId, entityType: PAYMENT_PROOF_ENTITY, entityId: paymentId },
  select: { id: true, action: true, actorUserId: true, occurredAt: true, newValues: true } });

/** Call after locking the payment row. Money already sent can only come back through a confirmed failed transfer. */
export async function assertPaymentNotSent(tx: StepTx, companyId: string, paymentId: string) {
  const { state } = replayPaymentProof(await paymentProofEvents(tx, companyId, paymentId));
  if (state === 'SENT') throw new ConflictException({ code: 'PAYMENT_ALREADY_SENT', detail: 'This payment was sent by bank transfer. If the transfer failed, record the failed transfer with its evidence.' });
  if (state === 'COMPLETED') throw new ConflictException({ code: 'PAYMENT_ALREADY_PAID', detail: 'This payment is recorded as paid, with evidence.' });
}
