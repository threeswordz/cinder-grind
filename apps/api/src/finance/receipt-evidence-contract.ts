import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { replayChain, type Chain, type ChainEvent } from './finance-event-chain';
import { exactFields as exact, stepEvidence, type StepEvidence, type StoredEvidence } from './finance-step';
import { financeDate, financeObject, financeString, financeUuid } from './finance-validation';
import { chequeInvalid as invalid, chequeToday } from './payment-cheque-contract';

// ACC16.5 (DEC-047, 16 November 2026): what Accounting keeps for money received from a customer.
// The withholding certificate stays in the tax record and the matching to invoices stays on the receipt; both are read, never copied.
export const RECEIPT_ENTITY = 'RECEIPT_EVIDENCE';
export const receiptActions = { SAVE: { from: ['NONE', 'OPEN'], to: 'OPEN' }, COMPLETE: { from: ['NONE', 'OPEN'], to: 'COMPLETE' }, REOPEN: { from: ['COMPLETE'], to: 'OPEN' } } as const;
export type ReceiptAction = keyof typeof receiptActions;
const methods = ['TRANSFER', 'CHEQUE', 'OTHER'] as const, deductionKinds = ['RETENTION', 'OTHER'] as const;
export const receiptPapers = ['PAYMENT_EVIDENCE', 'CHEQUE_COPY', 'CHEQUE_CLEARANCE', 'COMPANY_RECEIPT', 'DEDUCTION_DETAILS'] as const;
export type ReceiptMissing = 'METHOD' | typeof receiptPapers[number] | 'DEDUCTION_DECISION' | 'TAX_DECISION' | 'WHT_CERTIFICATE' | 'ALLOCATION';
export type Deduction = Readonly<{ kind: typeof deductionKinds[number]; amount: string; reason: string }>;
/** deductions: null means nobody has said yet, and an empty list means nothing was deducted. */
export type ReceiptDetails = Readonly<{ method: typeof methods[number] | null; receiptNumber: string | null; receiptDate: string | null; chequeNumber: string | null; chequeClearedOn: string | null; deductions: readonly Deduction[] | null }>;
export type ReceiptCommand = Readonly<{ requestKey: string; expectedVersion: number; note: string | null; details: ReceiptDetails | null; evidence: readonly StepEvidence[] }>;

export function receiptCommand(action: ReceiptAction, input: Record<string, unknown>, today = chequeToday()): ReceiptCommand {
  const reopen = action === 'REOPEN';
  exact(input, ['requestKey', 'expectedVersion', ...(reopen ? ['note'] : ['method', 'receiptNumber', 'receiptDate', 'chequeNumber', 'chequeClearedOn', 'deductions', 'evidence'])]);
  if (!Number.isSafeInteger(input.expectedVersion) || Number(input.expectedVersion) < 0) invalid('expectedVersion', 'Must be a whole number.');
  const head = { requestKey: financeUuid(input, 'requestKey')!, expectedVersion: Number(input.expectedVersion) };
  if (reopen) return { ...head, note: financeString(input, 'note', 5000), details: null, evidence: [] };
  const text = (field: string) => input[field] == null ? null : financeString(input, field, 100);
  const past = (field: string) => { if (input[field] == null) return null; const value = financeDate(input, field)!.toISOString().slice(0, 10); return value > today ? invalid(field, 'Cannot be in the future.') : value; };
  const method = input.method == null ? null : methods.find(item => item === input.method) ?? invalid('method', 'Choose TRANSFER, CHEQUE or OTHER.');
  const details: ReceiptDetails = { method, receiptNumber: text('receiptNumber'), receiptDate: past('receiptDate'), chequeNumber: text('chequeNumber'), chequeClearedOn: past('chequeClearedOn'), deductions: deductionsOf(input.deductions) };
  const evidence = stepEvidence(input.evidence, [], receiptPapers), has = (kind: string) => evidence.some(row => row.kind === kind);
  if (method !== 'CHEQUE' && (details.chequeNumber || details.chequeClearedOn || has('CHEQUE_COPY') || has('CHEQUE_CLEARANCE'))) invalid('method', 'Cheque details belong only to a receipt paid by cheque.');
  if (!details.deductions?.length && has('DEDUCTION_DETAILS')) invalid('deductions', 'Enter what was deducted.');
  return { ...head, note: null, details, evidence };
}
function deductionsOf(value: unknown): Deduction[] | null {
  if (value == null) return null;
  if (!Array.isArray(value) || value.length > 10) return invalid('deductions', 'Enter at most 10 deductions.');
  return value.map((raw: unknown) => {
    const row = financeObject(raw);
    exact(row, ['kind', 'amount', 'reason']);
    if (typeof row.amount !== 'string' || !/^\d{1,13}(\.\d{1,2})?$/.test(row.amount) || Number(row.amount) <= 0) invalid('amount', 'Must be more than zero, with at most 2 decimal places.');
    return { kind: deductionKinds.find(item => item === row.kind) ?? invalid('kind', 'Choose RETENTION or OTHER.'), amount: new Prisma.Decimal(row.amount as string).toFixed(2), reason: financeString(row, 'reason', 500) };
  });
}

/** certificateOnFile is false when the certificate the tax record relies on is no longer there. */
export type ReceiptFacts = Readonly<{ taxDecided: boolean; certificateOnFile: boolean; allocated: boolean }>;
/** What is still missing now. A cheque copy is the payment evidence when the customer paid by cheque. */
export function receiptMissing(details: ReceiptDetails | null, evidence: readonly { kind: string }[], facts: ReceiptFacts): ReceiptMissing[] {
  const has = (kind: string) => evidence.some(row => row.kind === kind), cheque = details?.method === 'CHEQUE', need: Array<[ReceiptMissing, boolean]> = [
    ['METHOD', !details?.method], ['PAYMENT_EVIDENCE', !cheque && !has('PAYMENT_EVIDENCE')], ['CHEQUE_COPY', cheque && !(has('CHEQUE_COPY') && details.chequeNumber)], ['CHEQUE_CLEARANCE', cheque && !(has('CHEQUE_CLEARANCE') && details.chequeClearedOn)],
    ['COMPANY_RECEIPT', !(has('COMPANY_RECEIPT') && details?.receiptNumber && details.receiptDate)], ['DEDUCTION_DECISION', !details?.deductions], ['DEDUCTION_DETAILS', Boolean(details?.deductions?.length) && !has('DEDUCTION_DETAILS')],
    ['TAX_DECISION', !facts.taxDecided], ['WHT_CERTIFICATE', !facts.certificateOnFile], ['ALLOCATION', !facts.allocated]];
  return need.filter(([, missing]) => missing).map(([key]) => key);
}

export type ReceiptRecord = Readonly<{ state: string; version: number; details: ReceiptDetails | null; evidence: readonly StoredEvidence[]; chain: Chain }>;
export function replayReceipt(events: readonly ChainEvent[]): ReceiptRecord {
  const broken = (): never => { throw new ConflictException({ code: 'RECEIPT_HISTORY_INVALID', detail: 'The saved history of this receipt is not valid.' }); };
  const chain = replayChain(events, receiptActions, broken);
  let details: ReceiptDetails | null = null, evidence: readonly StoredEvidence[] = [];
  // Reopening keeps what was already collected.
  for (const step of chain.steps) if (step.action === 'REOPEN') { if (step.saved.details !== null) broken(); } else { details = savedDetails(step.saved.details) ?? broken(); evidence = step.evidence; }
  return { state: chain.state, version: chain.version, details, evidence, chain };
}
function savedDetails(value: unknown): ReceiptDetails | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>, text = (item: unknown) => item === null || typeof item === 'string', list = row.deductions;
  return text(row.method) && text(row.receiptNumber) && text(row.receiptDate) && text(row.chequeNumber) && text(row.chequeClearedOn) &&
    (list === null || Array.isArray(list) && list.every((item: Deduction | null) => item && typeof item.kind === 'string' && typeof item.reason === 'string' && /^\d+\.\d{2}$/.test(item.amount))) ? row as unknown as ReceiptDetails : null;
}
