import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { replayChain, type ChainEvent, type ChainStep } from './finance-event-chain';
import { exactFields as exact, stepEvidence, type StepEvidence, type StepTx } from './finance-step';
import { financeNullableString, financeString, financeUuid } from './finance-validation';
import { chequeInvalid as invalid } from './payment-cheque-contract';

// ACC03 / ACC03.3 (DEC-047, 16 November 2026). No tolerance was approved, so none is applied.
export const INVOICE_HOLD_ENTITY = 'SUPPLIER_INVOICE_HOLD';
export const invoiceHoldActions = {
  HOLD: { from: ['NONE', 'RELEASED'], to: 'HELD' }, CORRECT: { from: ['HELD'], to: 'CORRECTED' },
  RETURN: { from: ['CORRECTED'], to: 'HELD' }, RELEASE: { from: ['CORRECTED'], to: 'RELEASED' },
} as const satisfies Record<string, { from: readonly string[]; to: string }>;
export type InvoiceHoldAction = keyof typeof invoiceHoldActions;
export type InvoiceHoldState = 'NONE' | 'HELD' | 'CORRECTED' | 'RELEASED';
export const holdDifferences = ['QUANTITY', 'PRICE'] as const;
export const correctionEvidence = ['CORRECTED_INVOICE', 'PURCHASE_ORDER', 'GOODS_RECEIPT', 'CONFIRMATION'] as const;

export type InvoiceHoldCommand = Readonly<{ requestKey: string; expectedVersion: number; note: string | null; differences: readonly string[]; reviewPin: string | null; evidence: readonly StepEvidence[] }>;
export type InvoiceHoldEvent = ChainEvent;
export type InvoiceHoldStep = ChainStep & Readonly<{ action: InvoiceHoldAction; state: Exclude<InvoiceHoldState, 'NONE'>; differences: string[] }>;
export type InvoiceHold = Readonly<{ state: InvoiceHoldState; version: number; steps: InvoiceHoldStep[] }>;

export function invoiceHoldCommand(action: InvoiceHoldAction, input: Record<string, unknown>): InvoiceHoldCommand {
  exact(input, ['requestKey', 'expectedVersion', 'note', ...(action === 'HOLD' ? ['differences', 'evidence'] : []), ...(action === 'CORRECT' ? ['evidence'] : []), ...(action === 'RELEASE' ? ['reviewPin'] : [])]);
  const version = input.expectedVersion;
  if (!Number.isSafeInteger(version) || Number(version) < 0) invalid('expectedVersion', 'Must be a whole number.');
  const chosen = input.differences;
  if (action === 'HOLD' && (!Array.isArray(chosen) || !chosen.length || new Set(chosen).size !== chosen.length || chosen.some(row => !(holdDifferences as readonly unknown[]).includes(row)))) invalid('differences', 'Choose QUANTITY, PRICE or both.');
  if (action === 'RELEASE' && (typeof input.reviewPin !== 'string' || !/^[a-f0-9]{64}$/.test(input.reviewPin))) invalid('reviewPin', 'Review the invoice again.');
  return { requestKey: financeUuid(input, 'requestKey')!, expectedVersion: Number(version),
    note: action === 'RELEASE' ? financeNullableString(input, 'note') : financeString(input, 'note', 5000),
    differences: action === 'HOLD' ? holdDifferences.filter(row => (chosen as unknown[]).includes(row)) : [], reviewPin: action === 'RELEASE' ? input.reviewPin as string : null,
    evidence: action === 'HOLD' ? stepEvidence(input.evidence ?? [], [], ['ORIGINAL_INVOICE']) : action === 'CORRECT' ? stepEvidence(input.evidence, correctionEvidence) : [] };
}

/** Rebuilds the hold from its saved events. A gap, fork or impossible step is refused, never repaired. */
export function replayInvoiceHold(events: readonly InvoiceHoldEvent[]): InvoiceHold {
  const broken = (): never => { throw new ConflictException({ code: 'INVOICE_HOLD_HISTORY_INVALID', detail: 'The saved hold history of this invoice is not valid.' }); };
  const chain = replayChain(events, invoiceHoldActions, broken);
  if (chain.steps.some((step, i) => !Array.isArray(step.saved.differences) || step.action === 'RELEASE' && chain.steps[i - 1]!.actorUserId === step.actorUserId)) return broken();
  return { ...chain, state: chain.state as InvoiceHoldState, steps: chain.steps.map(step => ({ ...step, action: step.action as InvoiceHoldAction, state: step.state as InvoiceHoldStep['state'], differences: step.saved.differences as string[] })) };
}
export const invoiceHoldEvents = (tx: StepTx, companyId: string, invoiceIds: readonly string[]) => tx.auditLog.findMany({
  where: { companyId, entityType: INVOICE_HOLD_ENTITY, entityId: { in: [...invoiceIds] } },
  select: { id: true, entityId: true, action: true, actorUserId: true, occurredAt: true, newValues: true } });

/** Call after locking the invoice row: a hold is placed and released under the same lock. */
export async function assertInvoiceNotHeld(tx: StepTx, companyId: string, invoiceId: string) {
  const { state } = replayInvoiceHold(await invoiceHoldEvents(tx, companyId, [invoiceId]));
  if (state !== 'NONE' && state !== 'RELEASED') {
    throw new UnprocessableEntityException({ code: 'SUPPLIER_INVOICE_ON_HOLD', detail: 'This supplier invoice is on hold. Accounting must recheck the correction and release it first.' });
  }
}

type Decimal = Prisma.Decimal;
export type ComparedLine = Readonly<{ lineNo: number; description: string; amount: Decimal;
  purchaseOrderLine: { quantity: Decimal; unitPrice: Decimal; amount: Decimal; uomCodeSnapshot: string; purchaseOrder: { poNumber: string } } | null;
  goodsReceiptItem: { quantity: Decimal; uomCodeSnapshot: string; purchaseOrderLine: { unitPrice: Decimal; uomCodeSnapshot: string }; goodsReceipt: { receiptNumber: string } } | null }>;
/** What the order and receipt say each line should cost. Shown for the recheck; it decides nothing. */
export function comparison(items: readonly ComparedLine[]) {
  return items.map(line => {
    const order = line.purchaseOrderLine, receipt = line.goodsReceiptItem, price = receipt?.purchaseOrderLine ?? order;
    // Different units cannot be multiplied, so no figure is given.
    const received = receipt && price && receipt.uomCodeSnapshot === price.uomCodeSnapshot ? receipt.quantity.mul(price.unitPrice).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP) : null;
    return { lineNo: line.lineNo, description: line.description, amount: line.amount.toFixed(2),
      order: order ? { number: order.purchaseOrder.poNumber, quantity: order.quantity.toString(), unitPrice: order.unitPrice.toString(), uom: order.uomCodeSnapshot, amount: order.amount.toFixed(2) } : null,
      receipt: receipt ? { number: receipt.goodsReceipt.receiptNumber, quantity: receipt.quantity.toString(), uom: receipt.uomCodeSnapshot, amountAtOrderPrice: received?.toFixed(2) ?? null, difference: received ? line.amount.minus(received).toFixed(2) : null } : null };
  });
}
