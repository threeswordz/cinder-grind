import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { Prisma } from '@prisma/client';

import { comparison, invoiceHoldCommand, replayInvoiceHold, type ComparedLine, type InvoiceHoldEvent } from './supplier-invoice-hold-contract';

const D = (value: string) => new Prisma.Decimal(value), code = (expected: string) => (error: any) => error.getResponse?.().code === expected;
const chain = (...actions: Array<[string, string, string]>): InvoiceHoldEvent[] => actions.map(([action, state, actorUserId], i) => ({ id: 'e' + (i + 1), action, actorUserId, occurredAt: new Date(i),
  newValues: { version: i + 1, state, previousEventId: i ? 'e' + i : null, note: 'x', differences: [], evidence: [], requestKey: 'k' + i, bodyDigest: 'd' } }));
const full = () => chain(['HOLD', 'HELD', 'porn'], ['CORRECT', 'CORRECTED', 'jai'], ['RETURN', 'HELD', 'porn'], ['CORRECT', 'CORRECTED', 'jai'], ['RELEASE', 'RELEASED', 'porn'], ['HOLD', 'HELD', 'porn']);

test('hold history replays in any row order and refuses gaps, forks and self-release', () => {
  assert.deepEqual([replayInvoiceHold([]).state, replayInvoiceHold(full().reverse()).state, replayInvoiceHold(full().slice(0, 5)).state], ['NONE', 'HELD', 'RELEASED']);
  const bad = [full().slice(1), full().filter((_, i) => i !== 2), [...full(), { ...full()[5]!, id: 'fork' }], chain(['HOLD', 'HELD', 'a'], ['RELEASE', 'RELEASED', 'b']), chain(['HOLD', 'RELEASED', 'a']),
    chain(['HOLD', 'HELD', 'a'], ['CORRECT', 'CORRECTED', 'b'], ['RELEASE', 'RELEASED', 'b']), chain(['DELETE', 'RELEASED', 'a']), [{ ...full()[0]!, newValues: null }], [{ ...full()[0]!, actorUserId: null }]];
  for (const events of bad) assert.throws(() => replayInvoiceHold(events), code('INVOICE_HOLD_HISTORY_INVALID'));
});

test('hold commands need a difference, all four evidence groups and a reviewed invoice', () => {
  const base = { requestKey: randomUUID(), expectedVersion: 0, note: 'Price differs' }, file = (kind: string) => ({ kind, documentId: randomUUID() }), kinds = ['CORRECTED_INVOICE', 'PURCHASE_ORDER', 'GOODS_RECEIPT', 'CONFIRMATION'];
  assert.deepEqual(invoiceHoldCommand('HOLD', { ...base, differences: ['PRICE', 'QUANTITY'] }).differences, ['QUANTITY', 'PRICE']);
  for (const differences of [undefined, [], ['OTHER'], ['PRICE', 'PRICE'], 'PRICE']) assert.throws(() => invoiceHoldCommand('HOLD', { ...base, differences }));
  assert.equal(invoiceHoldCommand('CORRECT', { ...base, evidence: kinds.map(file) }).evidence.length, 4);
  for (const missing of kinds) assert.throws(() => invoiceHoldCommand('CORRECT', { ...base, evidence: kinds.filter(kind => kind !== missing).map(file) }));
  assert.throws(() => invoiceHoldCommand('RETURN', { ...base, note: ' ' })); assert.throws(() => invoiceHoldCommand('RELEASE', base)); assert.throws(() => invoiceHoldCommand('RELEASE', { ...base, reviewPin: 'a'.repeat(64), tolerance: '5' }));
  assert.equal(invoiceHoldCommand('RELEASE', { ...base, note: undefined, reviewPin: 'a'.repeat(64) }).note, null);
});

test('comparison prices what was received at the order price and never mixes units', () => {
  const line = (uom: string): ComparedLine => ({ lineNo: 1, description: 'Steel', amount: D('1050.00'), purchaseOrderLine: { quantity: D('10'), unitPrice: D('100.005'), amount: D('1000.05'), uomCodeSnapshot: 'BAR', purchaseOrder: { poNumber: 'PO-1' } },
    goodsReceiptItem: { quantity: D('9.5'), uomCodeSnapshot: uom, purchaseOrderLine: { unitPrice: D('100.005'), uomCodeSnapshot: 'BAR' }, goodsReceipt: { receiptNumber: 'GR-1' } } });
  assert.deepEqual([comparison([line('BAR')])[0]!.receipt!.amountAtOrderPrice, comparison([line('BAR')])[0]!.receipt!.difference], ['950.05', '99.95']);
  assert.deepEqual([comparison([line('KG')])[0]!.receipt!.amountAtOrderPrice, comparison([line('KG')])[0]!.receipt!.difference], [null, null]);
  const plain = comparison([{ ...line('BAR'), purchaseOrderLine: null, goodsReceiptItem: null }])[0]!;
  assert.deepEqual([plain.order, plain.receipt], [null, null]);
});
