import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { NotFoundException } from '@nestjs/common';
import { PurchaseOrderService } from '../procurement/purchase-order.service';
import { GoodsReceiptService } from '../inventory/goods-receipt.service';

const auth = { companyId: 'synthetic-company' } as never;
const access = { assertAccess: async () => {} } as never;

test('legacy PO register and detail require positive SINGLE_PROJECT selection', async () => {
  const predicates: unknown[] = [];
  const db = { purchaseOrder: {
    findMany: async (q: { where: unknown }) => { predicates.push(q.where); return []; },
    findFirst: async (q: { where: unknown }) => { predicates.push(q.where); return null; },
  } };
  const sut = new PurchaseOrderService(db as never, access, {} as never, {} as never, {} as never);
  assert.deepEqual(await sut.listOrders(auth, 'p1'), []);
  await assert.rejects(sut.getOrder(auth, 'order'), NotFoundException);
  assert.deepEqual(predicates, [
    { companyId: 'synthetic-company', projectId: 'p1', scopeKind: 'SINGLE_PROJECT' },
    { id: 'order', companyId: 'synthetic-company', scopeKind: 'SINGLE_PROJECT' },
  ]);
});

test('legacy revision history rejects a mixed or cross-Project family rather than disclosing a subset', async () => {
  for (const other of [
    { id: 'other', projectId: null, scopeKind: 'CONSOLIDATED' },
    { id: 'other', projectId: 'p2', scopeKind: 'SINGLE_PROJECT' },
  ]) {
    const db = { purchaseOrder: {
      findFirst: async (q: { where: unknown }) => {
        assert.deepEqual(q.where, { id: 'order', companyId: 'synthetic-company', scopeKind: 'SINGLE_PROJECT' });
        return { projectId: 'p1', poNumber: 'PO1' };
      },
      findMany: async () => [{ id: 'order', projectId: 'p1', scopeKind: 'SINGLE_PROJECT' }, other],
    } };
    const sut = new PurchaseOrderService(db as never, access, {} as never, {} as never, {} as never);
    await assert.rejects(sut.revisions(auth, 'order'), NotFoundException);
  }
});

test('legacy GR list and detail require both legacy PO and no protected receiving root', async () => {
  const predicates: unknown[] = [];
  const db = {
    goodsReceipt: {
      findMany: async (q: { where: unknown }) => { predicates.push(q.where); return []; },
      findFirst: async (q: { where: unknown }) => { predicates.push(q.where); return null; },
    },
    purchaseOrder: {
      findMany: async (q: { where: unknown }) => { predicates.push(q.where); return []; },
    },
  };
  const sut = new GoodsReceiptService(db as never, access, {} as never, {} as never, {} as never, {} as never);
  assert.deepEqual(await sut.list(auth, 'p1'), []);
  await assert.rejects(sut.get(auth, 'receipt'), NotFoundException);
  assert.deepEqual(await sut.eligibleOrders(auth, 'p1'), []);
  const legacy = {
    purchaseOrder: { is: { scopeKind: 'SINGLE_PROJECT' } },
    OR: [{ deliveryId: null }, { delivery: { is: { xpRootId: null } } }],
  };
  assert.deepEqual(predicates, [
    { companyId: 'synthetic-company', projectId: 'p1', ...legacy },
    { id: 'receipt', companyId: 'synthetic-company', ...legacy },
    { companyId: 'synthetic-company', projectId: 'p1', scopeKind: 'SINGLE_PROJECT',
      cancelledAt: null, approvalInstance: { approvalState: 'APPROVED' } },
  ]);
});
