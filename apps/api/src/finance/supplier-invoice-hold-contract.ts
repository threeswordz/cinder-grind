import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { exactFields as exact, stepEvidence, type StepEvidence, type StepTx, type StoredEvidence } from './finance-step';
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
export type InvoiceHoldEvent = Readonly<{ id: string; action: string; actorUserId: string | null; occurredAt: Date; newValues: Prisma.JsonValue }>;
export type InvoiceHoldStep = Readonly<{ id: string; version: number; action: InvoiceHoldAction; state: Exclude<InvoiceHoldState, 'NONE'>; actorUserId: string; occurredAt: Date;
  note: string | null; differences: string[]; evidence: StoredEvidence[]; requestKey: string; bodyDigest: string }>;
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
  const text = (value: unknown) => typeof value === 'string';
  const rows = events.map(event => ({ event, saved: (event.newValues && typeof event.newValues === 'object' && !Array.isArray(event.newValues) ? event.newValues : broken()) as Record<string, unknown> }))
    .sort((a, b) => Number(a.saved.version) - Number(b.saved.version));
  let state: InvoiceHoldState = 'NONE', previous: string | null = null;
  const steps: InvoiceHoldStep[] = [];
  for (const { event, saved } of rows) {
    const action = event.action as InvoiceHoldAction;
    if (!Object.hasOwn(invoiceHoldActions, action)) return broken();
    const rule: { from: readonly string[]; to: string } = invoiceHoldActions[action];
    if (!rule.from.includes(state) || saved.version !== steps.length + 1 || saved.state !== rule.to || saved.previousEventId !== previous || !event.actorUserId ||
        !text(saved.requestKey) || !text(saved.bodyDigest) || saved.note !== null && !text(saved.note) || !Array.isArray(saved.differences) || !Array.isArray(saved.evidence)) return broken();
    const step: InvoiceHoldStep = { id: event.id, version: steps.length + 1, action, state: rule.to as InvoiceHoldStep['state'], actorUserId: event.actorUserId, occurredAt: event.occurredAt, note: saved.note as string | null,
      differences: saved.differences as string[], evidence: saved.evidence as StoredEvidence[], requestKey: saved.requestKey as string, bodyDigest: saved.bodyDigest as string };
    if (action === 'RELEASE' && steps.at(-1)!.actorUserId === step.actorUserId) return broken();
    steps.push(step);
    state = step.state; previous = event.id;
  }
  return { state, version: steps.length, steps };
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
