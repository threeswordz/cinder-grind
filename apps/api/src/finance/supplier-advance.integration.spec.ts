import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';
import { Prisma } from '@prisma/client';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';
import { FinanceService } from './finance.service';
import { PaymentService } from './payment.service';

test('ACC10 supplier deposits are confirmed, paid, deducted and refunded without changing AP sums', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService);
    const finance = app.get(FinanceService), payments = app.get(PaymentService), tag = randomUUID().slice(0, 8).toUpperCase();
    const company = await db.company.create({ data: { companyCode: 'ADV' + tag, companyName: 'Synthetic deposit company' } });
    // Other tests may share this database, so compare rather than expect none. The release contract proves the upgrade grants nothing.
    const othersHolding = () => db.rolePermission.count({ where: { permission: { permissionCode: { startsWith: 'finance.advance.' } }, role: { companyId: { not: company.id } } } }), heldBefore = await othersHolding();
    const project = async (code: string) => {
      const customer = await db.customer.create({ data: { companyId: company.id, customerCode: code, customerName: 'Synthetic customer' } });
      return db.project.create({ data: { companyId: company.id, customerId: customer.id, projectCode: code, projectName: 'Synthetic project',
        contractValue: '1000.00', plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2026-12-31') } });
    };
    const a = await project('A' + tag), b = await project('B' + tag);
    const actor = async (label: string, codes: string[], projectId: string) => {
      const employee = await db.employee.create({ data: { companyId: company.id, employeeCode: label, employeeName: label } });
      const user = await db.user.create({ data: { companyId: company.id, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId: company.id, roleCode: 'SYN_' + label, roleName: label } });
      const permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      assert.equal(permissions.length, codes.length);
      await db.rolePermission.createMany({ data: permissions.map(p => ({ roleId: role.id, permissionId: p.id })) });
      await db.userRole.create({ data: { companyId: company.id, userId: user.id, roleId: role.id } });
      await db.projectMember.create({ data: { projectId, employeeId: employee.id, projectRole: label } });
      const issued = await sessions.create(user), auth = await sessions.resolve(issued.sessionToken);
      assert.ok(auth);
      return { user, role, auth, issued };
    };
    const pay = 'finance.payment.', view = [pay + 'view', 'finance.advance.view'];
    const porn = await actor('PREPARER', ['documents.document.view', ...view, 'finance.advance.manage', pay + 'cancel', pay + 'create', pay + 'edit', pay + 'submit',
      'finance.supplier_invoice.view', 'finance.supplier_invoice.create', 'finance.supplier_invoice.submit', 'finance.ap.view'], a.id);
    const ben = await actor('SIGNER', ['documents.document.view', ...view, 'finance.advance.request', 'finance.advance.confirm'], a.id);
    const nancy = await actor('APPROVER', [pay + 'view', pay + 'approve', pay + 'reject', pay + 'cancel', 'finance.supplier_invoice.view', 'finance.supplier_invoice.approve', 'finance.ap.view'], a.id);
    const outsider = await actor('OUTSIDER', [...view, 'finance.advance.manage', 'finance.advance.request'], b.id);
    const jai = await actor('BUYER', ['documents.document.view', 'finance.advance.view', 'finance.advance.request'], a.id);
    type Actor = typeof ben;
    const call = async (path: string, who: Actor | null, body?: unknown, status = body === undefined ? 200 : 201, headers = {}) => {
      const response = await fetch(base + '/finance/' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json',
        ...(who ? { cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken } : {}), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json() as any;
      assert.equal(response.status, status, path + ' ' + JSON.stringify(result).slice(0, 400));
      return result.data ?? result;
    };
    const workflow = async (entityType: string) => {
      const row = await db.approvalWorkflow.create({ data: { companyId: company.id, workflowCode: 'SYN_' + entityType, workflowName: entityType, entityType } });
      const step = await db.approvalStep.create({ data: { approvalWorkflowId: row.id, stepNo: 1, stepName: 'Synthetic', requiredApprovals: 1 } });
      await db.approvalStepRole.create({ data: { approvalStepId: step.id, roleId: nancy.role.id } });
      return row.workflowCode;
    };
    const invoiceFlow = await workflow('SUPPLIER_INVOICE'), paymentFlow = await workflow('PAYMENT');
    const supplier = await db.supplier.create({ data: { companyId: company.id, supplierCode: 'S' + tag, supplierName: 'Synthetic Payee' } });
    const bill = async (amount: string) => {
      const row = await finance.createInvoice({ auth: porn.auth }, a.id, { supplierId: supplier.id, supplierReference: randomUUID(), invoiceDate: new Date('2026-01-02'),
        createKey: randomUUID(), lines: [{ description: 'Synthetic', amount: new Prisma.Decimal(amount) }] });
      await finance.submit({ auth: porn.auth }, row.id, invoiceFlow, randomUUID());
      await finance.approve({ auth: nancy.auth }, row.id, randomUUID(), 'Synthetic');
      return row.id;
    };
    const owed = async (id: string) => (await finance.accountsPayable(porn.auth, a.id)).find(r => r.id === id)!.outstandingAmount.toFixed(2);
    const type = await db.documentType.create({ data: { companyId: company.id, documentTypeCode: 'D' + tag, documentTypeName: 'Synthetic evidence' } });
    const file = async (projectId = a.id) => (await db.document.create({ data: { companyId: company.id, documentTypeId: type.id, fileName: 'evidence.pdf', storageProvider: 'LOCAL',
      storageKey: randomUUID(), mimeType: 'application/pdf', fileSizeBytes: 1, uploadedByUserId: porn.user.id, checksum: 'a'.repeat(64),
      links: { create: { entityType: 'PROJECT', entityId: projectId, linkedByUserId: porn.user.id } } } })).id;
    const proof = async (...kinds: string[]) => Promise.all(kinds.map(async kind => ({ kind, documentId: await file() })));
    const all = ['QUOTATION', 'DEPOSIT_REQUEST', 'AGREEMENT'];
    const ask = async (amount: string, extra = {}) => ({ requestKey: randomUUID(), supplierId: supplier.id, amount, reason: 'Synthetic steel order', recovery: 'FIRST_BILL',
      recoveryTerms: 'Deduct from the first bill', evidence: await proof(...all), ...extra });
    type Deposit = { id: string; version: number; [key: string]: any };
    const step = (row: Deposit, action: string, who: Actor, extra = {}, status?: number): Promise<Deposit> =>
      call('advances/' + row.id + '/' + action, who, { requestKey: randomUUID(), expectedVersion: row.version, ...extra }, status);
    const requested = async (amount: string, extra = {}): Promise<Deposit> => call('projects/' + a.id + '/advances', jai, await ask(amount, extra));
    const plan = { date: '2026-01-05', paymentMethod: 'Bank transfer' };
    const paid = async (row: Deposit) => {
      const ready = await step(await step(row, 'confirm', ben), 'pay', porn, plan);
      await payments.submit({ auth: porn.auth }, ready.payment.id, paymentFlow, randomUUID());
      await payments.approve({ auth: nancy.auth }, ready.payment.id, randomUUID(), 'Synthetic');
      return ready;
    };
    const current = async (row: Deposit): Promise<Deposit> => (await call('projects/' + a.id + '/advances', porn)).advances.find((x: Deposit) => x.id === row.id);

    const refused = (code: string) => (error: any) => error.getResponse?.().code === code;

    // Request and confirmation.
    const first = await ask('20.00'), path = 'projects/' + a.id + '/advances';
    await call(path, null, first, 401);
    await call(path, porn, first, 403);
    await call(path, outsider, first, 403);
    await call(path, jai, { ...first, evidence: await proof('DEPOSIT_REQUEST') }, 422);
    await call(path, jai, { ...first, evidence: await Promise.all(all.map(async kind => ({ kind, documentId: await file(b.id) }))) }, 422);
    await call(path, jai, { ...first, purchaseOrderId: randomUUID(), evidence: await proof('DEPOSIT_REQUEST') }, 422);
    const mixed = await ask('20.00');
    await assert.rejects(db.documentLink.create({ data: { documentId: mixed.evidence[0]!.documentId, entityType: 'HR_PRIVATE', entityId: randomUUID(), linkedByUserId: jai.user.id } }), /Unsupported Document Link entity type/);
    await db.documentLink.create({ data: { documentId: mixed.evidence[0]!.documentId, entityType: 'SUPPLIER_INVOICE', entityId: await bill('1.00'), linkedByUserId: jai.user.id } });
    await call(path, jai, mixed, 422);
    let one = await call(path, jai, first) as Deposit;
    assert.equal((await call(path, jai, first)).id, one.id);
    await call(path, jai, { ...first, amount: '21.00' }, 409);
    await step(one, 'pay', porn, plan, 409);
    await step(one, 'confirm', jai, {}, 403);
    const own = await call(path, ben, await ask('5.00')) as Deposit;
    assert.equal((await step(own, 'confirm', ben, {}, 403)).code, 'SUPPLIER_ADVANCE_SELF_CONFIRM');
    assert.equal((await step(own, 'cancel', ben, { reason: 'Not needed' })).state, 'CANCELLED');

    // The deposit is an ordinary Payment with a fixed amount and no manual bill links.
    one = await step(await step(one, 'confirm', ben), 'pay', porn, plan);
    assert.deepEqual([one.payment.state, one.paid, Number(one.remainingAmount)], ['DRAFT', false, 0]);
    await step(one, 'pay', porn, plan, 409);
    await step(one, 'cancel', jai, { reason: 'x' }, 409);
    const b1 = await bill('30.00');
    await assert.rejects(payments.addAllocation({ auth: porn.auth }, one.payment.id, { targetType: 'SUPPLIER_INVOICE', targetId: b1, amount: new Prisma.Decimal('1.00'), actionKey: randomUUID() }), refused('PAYMENT_IS_ADVANCE'));
    await assert.rejects(payments.update({ auth: porn.auth }, one.payment.id, { amount: new Prisma.Decimal('19.00') }), refused('PAYMENT_IS_ADVANCE'));
    await assert.rejects(db.payment.update({ where: { id: one.payment.id }, data: { amount: '19.00' } }), /SUPPLIER_ADVANCE_PAYMENT_INVALID/);
    await step(one, 'apply', porn, { invoiceId: b1 }, 409);
    await payments.submit({ auth: porn.auth }, one.payment.id, paymentFlow, randomUUID());
    await payments.approve({ auth: nancy.auth }, one.payment.id, randomUUID(), 'Synthetic');
    assert.deepEqual([Number((await current(one)).remainingAmount), await owed(b1)], [20, '30.00']);

    // Paying the bill is blocked until the first-bill deposit is deducted; AP then shows only the rest.
    const settle = (invoiceId: string, amount: string) => payments.createAllocated({ auth: porn.auth }, a.id, { direction: 'OUTBOUND', supplierId: supplier.id, paymentDate: new Date('2026-01-06'),
      amount: new Prisma.Decimal(amount), paymentMethod: 'Cash', createKey: randomUUID() }, { targetType: 'SUPPLIER_INVOICE', targetId: invoiceId });
    const early = await settle(b1, '5.00');
    await assert.rejects(payments.submit({ auth: porn.auth }, early.id, paymentFlow, randomUUID()), refused('PAYMENT_DEPOSIT_NOT_DEDUCTED'));
    await step(one, 'apply', porn, { invoiceId: b1, amount: '1.00' }, 422);
    await step(one, 'apply', jai, { invoiceId: b1 }, 403);
    const apply = { requestKey: randomUUID(), expectedVersion: one.version, invoiceId: b1 };
    one = await call('advances/' + one.id + '/apply', porn, apply);
    assert.equal((await call('advances/' + one.id + '/apply', porn, apply)).version, one.version);
    assert.deepEqual([Number(one.deductedAmount), Number(one.remainingAmount), await owed(b1)], [20, 0, '10.00']);
    await payments.submit({ auth: porn.auth }, early.id, paymentFlow, randomUUID());
    await step(one, 'refund-due', porn, { reason: 'x' }, 409);

    // Instalments follow the agreement; a refund closes what is left.
    let two = await paid(await requested('100.00', { recovery: 'INSTALMENTS', recoveryTerms: '40 per bill' }));
    const b2 = await bill('50.00'), b3 = await bill('60.00');
    await step(two, 'apply', porn, { invoiceId: b2 }, 422);
    await step(two, 'apply', porn, { invoiceId: b2, amount: '50.01' }, 409);
    two = await step(two, 'apply', porn, { invoiceId: b2, amount: '40.00' });
    await step(two, 'apply', porn, { invoiceId: b2, amount: '1.00' }, 409);
    // An instalment deposit never blocks ordinary payment of a bill.
    await payments.submit({ auth: porn.auth }, (await settle(b2, '10.00')).id, paymentFlow, randomUUID());
    const rivals = await Promise.all(['40.00', '40.00'].map((amount, i) => fetch(base + '/finance/advances/' + two.id + '/apply', { method: 'POST', headers: { 'content-type': 'application/json',
      cookie: 'erp_session=' + porn.issued.sessionToken, 'x-csrf-token': porn.issued.csrfToken }, body: JSON.stringify({ requestKey: randomUUID(), expectedVersion: two.version, invoiceId: b3, amount, note: String(i) }) })));
    assert.equal(rivals.filter(r => r.status === 201).length, 1);
    two = await current(two);
    two = await step(two, 'refund-due', porn, { reason: 'Order reduced' });
    const refund = async (amount: string, date = '2026-01-20') => ({ amount, date, evidence: await proof('REFUND_PROOF') });
    await step(two, 'refund', porn, await refund('20.01'), 409);
    await step(two, 'refund', porn, await refund('5.00', '2026-01-04'), 422);
    two = await step(two, 'refund', porn, await refund('15.00'));
    assert.deepEqual([Number(two.deductedAmount), Number(two.refundedAmount), Number(two.remainingAmount)], [80, 15, 5]);
    await assert.rejects(payments.cancel({ auth: nancy.auth }, two.payment.id, randomUUID(), 'Synthetic'));

    // A failed deposit payment restores the bills it settled and can be paid again.
    await payments.cancel({ auth: nancy.auth }, one.payment.id, randomUUID(), 'Transfer failed');
    assert.equal(await owed(b1), '30.00');
    one = await step(await current(one), 'pay', porn, plan);
    assert.deepEqual([one.payment.state, one.payment.supplierAllocations.length], ['DRAFT', 0]);

    // Direct writes cannot bypass the balance, the history or the event record.
    const b4 = await bill('60.00'), raw = (allocatedAmount: string) => db.supplierPaymentAllocation.create({ data: { paymentId: two.payment.id, supplierInvoiceId: b4, allocatedAmount } });
    // Ordinary approved payments still refuse any later bill link.
    const ordinary = await settle(b4, '10.00');
    await payments.submit({ auth: porn.auth }, ordinary.id, paymentFlow, randomUUID());
    await payments.approve({ auth: nancy.auth }, ordinary.id, randomUUID(), 'Synthetic');
    await assert.rejects(db.supplierPaymentAllocation.create({ data: { paymentId: ordinary.id, supplierInvoiceId: b3, allocatedAmount: '1.00' } }), /PAYMENT_ALLOCATION_HISTORY_IMMUTABLE/);
    await assert.rejects(raw('5.01'), /SUPPLIER_ADVANCE_BALANCE_EXCEEDED/);
    await assert.rejects(raw('5.00'), /SUPPLIER_ADVANCE_INCOMPLETE/);
    await assert.rejects(db.supplierPaymentAllocation.deleteMany({ where: { paymentId: two.payment.id } }), /PAYMENT_ALLOCATION_HISTORY_IMMUTABLE/);
    await assert.rejects(db.supplierAdvance.update({ where: { id: two.id }, data: { version: two.version + 1, refundedAmount: '16.00' } }), /SUPPLIER_ADVANCE_INCOMPLETE/);
    await assert.rejects(db.supplierAdvance.update({ where: { id: two.id }, data: { version: two.version + 1, amount: '1.00' } }), /SUPPLIER_ADVANCE_TRANSITION_INVALID/);
    await assert.rejects(db.supplierAdvanceEvent.deleteMany({ where: { advanceId: two.id } }), /SUPPLIER_ADVANCE_HISTORY_IMMUTABLE/);
    // A deposit paid after a bill payment was sent for approval still has to be deducted first.
    const b5 = await bill('100.00'), full = await settle(b5, '100.00');
    await payments.submit({ auth: porn.auth }, full.id, paymentFlow, randomUUID());
    let late = await paid(await requested('20.00'));
    await assert.rejects(payments.approve({ auth: nancy.auth }, full.id, randomUUID(), 'Synthetic'), refused('PAYMENT_DEPOSIT_NOT_DEDUCTED'));
    assert.equal((await db.payment.findUniqueOrThrow({ where: { id: full.id } })).state, 'SUBMITTED');
    await payments.reject({ auth: nancy.auth }, full.id, randomUUID(), 'Deduct the deposit first');
    late = await step(await current(late), 'apply', porn, { invoiceId: b5 });
    const rest = await settle(b5, '80.00');
    await payments.submit({ auth: porn.auth }, rest.id, paymentFlow, randomUUID());
    await payments.approve({ auth: nancy.auth }, rest.id, randomUUID(), 'Synthetic');
    assert.deepEqual([Number(late.deductedAmount), await owed(b5)], [20, '0.00']);

    await call('projects/' + a.id + '/advances', outsider, undefined, 403);
    assert.equal((await call('projects/' + a.id + '/advances', jai)).bills.length, 0);
    assert.equal(await othersHolding(), heldBefore);
    console.log('SUPPLIER_ADVANCE_NATIVE_PASS');
  } finally { await app.close(); }
});
