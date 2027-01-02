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

test('ACC11.2 agreed instalments are confirmed, recorded, approved and paid as ordinary payments', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService);
    const finance = app.get(FinanceService), payments = app.get(PaymentService), tag = randomUUID().slice(0, 8).toUpperCase();
    const company = await db.company.create({ data: { companyCode: 'PLN' + tag, companyName: 'Synthetic plan company' } });
    // Other tests may share this database, so compare rather than expect none. The release contract proves the upgrade grants nothing.
    const othersHolding = () => db.rolePermission.count({ where: { permission: { permissionCode: { startsWith: 'finance.payment_plan.' } }, role: { companyId: { not: company.id } } } }), heldBefore = await othersHolding();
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
    const pay = 'finance.payment.', plan = 'finance.payment_plan.', bills = 'finance.supplier_invoice.';
    const porn = await actor('PREPARER', ['documents.document.view', pay + 'view', pay + 'create', pay + 'edit', pay + 'submit', pay + 'cancel', plan + 'view', plan + 'manage', bills + 'view', bills + 'create', bills + 'submit', 'finance.ap.view'], a.id);
    const ben = await actor('SIGNER', [plan + 'view', plan + 'confirm', plan + 'manage'], a.id), nancy = await actor('APPROVER', [pay + 'view', pay + 'approve', pay + 'reject', pay + 'cancel', plan + 'view', plan + 'approve', bills + 'view', bills + 'approve', 'finance.ap.view'], a.id);
    const outsider = await actor('OUTSIDER', [plan + 'view', plan + 'manage'], b.id);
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
      storageKey: randomUUID(), mimeType: 'application/pdf', fileSizeBytes: 1, uploadedByUserId: porn.user.id, checksum: randomUUID().replaceAll('-', '').repeat(2),
      links: { create: { entityType: 'PROJECT', entityId: projectId, linkedByUserId: porn.user.id } } } })).id;
    const proof = async (...kinds: string[]) => Promise.all(kinds.map(async kind => ({ kind, documentId: await file() })));
    type Plan = { id: string; version: number; [key: string]: any };
    const path = 'projects/' + a.id + '/payment-plans', refused = (code: string) => (error: any) => error.getResponse?.().code === code;
    const parts = (...amounts: string[]) => amounts.map((amount, i) => ({ amount, dueDate: '2026-0' + (i + 2) + '-15' }));
    const form = async (supplierInvoiceId: string, instalments: unknown, extra = {}) => ({ requestKey: randomUUID(), supplierInvoiceId, conditions: 'Synthetic terms', instalments, evidence: await proof('CONTRACT', 'CREDITOR_CONFIRMATION'), ...extra });
    const step = (row: Plan, action: string, who: Actor, extra = {}, status?: number): Promise<Plan> => call('payment-plans/' + row.id + '/' + action, who, { requestKey: randomUUID(), expectedVersion: row.version, ...extra }, status);
    const settle = (invoiceId: string, amount: string, date = '2026-01-06') => payments.createAllocated({ auth: porn.auth }, a.id, { direction: 'OUTBOUND', supplierId: supplier.id, paymentDate: new Date(date),
      amount: new Prisma.Decimal(amount), paymentMethod: 'Cash', createKey: randomUUID() }, { targetType: 'SUPPLIER_INVOICE', targetId: invoiceId });

    const unlink = async (paymentId: string) => { for (const row of await db.supplierPaymentAllocation.findMany({ where: { paymentId } })) await payments.removeAllocation({ auth: porn.auth }, paymentId, 'SUPPLIER_INVOICE', row.id, randomUUID()); };

    // The plan covers exactly what is owed, with its evidence.
    const b1 = await bill('90.00'), first = await form(b1, parts('30.00', '60.00'));
    await call(path, null, first, 401); await call(path, nancy, first, 403); await call(path, outsider, first, 403);
    await call(path, porn, { ...first, evidence: await proof('CONTRACT') }, 422); await call(path, porn, { ...first, instalments: parts('90.00') }, 422);
    await call(path, porn, { ...first, instalments: [...parts('30.00'), ...parts('60.00')] }, 422);
    assert.equal((await call(path, porn, { ...first, instalments: parts('30.00', '59.99') }, 409)).code, 'PAYMENT_PLAN_TOTAL_MISMATCH');
    const open = await settle(b1, '5.00');
    assert.equal((await call(path, porn, first, 409)).code, 'PAYMENT_PLAN_PAYMENT_PENDING');
    await payments.submit({ auth: porn.auth }, open.id, paymentFlow, randomUUID()); await payments.approve({ auth: nancy.auth }, open.id, randomUUID(), 'Synthetic');
    await call(path, porn, first, 409);
    const second = await form(b1, parts('30.00', '55.00'));
    assert.equal((await call(path, porn)).bills.length, 1);
    const mixed = await form(b1, parts('30.00', '55.00'));
    await assert.rejects(db.documentLink.create({ data: { documentId: mixed.evidence[0]!.documentId, entityType: 'XP_PO_DISPATCH_EVIDENCE', entityId: randomUUID(), linkedByUserId: porn.user.id } }), /XP_ROOT_DOCUMENT_OWNERSHIP_INVALID|XP_PO_ATTACHMENT_INVALID/);
    const deniedDocView = await db.permission.findUniqueOrThrow({ where: { permissionCode: 'documents.document.view' } });
    await db.rolePermission.deleteMany({ where: { roleId: porn.role.id, permissionId: deniedDocView.id } });
    await call(path, porn, mixed, 422);
    await db.rolePermission.create({ data: { roleId: porn.role.id, permissionId: deniedDocView.id } });
    let one = await call(path, porn, second) as Plan;
    assert.equal((await call(path, porn, second)).id, one.id);
    assert.equal((await call(path, porn, await form(b1, parts('30.00', '55.00')), 409)).code, 'PAYMENT_PLAN_EXISTS');
    assert.equal((await call(path, porn)).bills.length, 0);

    // Four steps, in order, by different people.
    const money = (n: number) => ({ instalmentId: one.instalments[n].id, date: '2026-02-15', paymentMethod: 'Bank transfer' });
    await step(one, 'approve', nancy, {}, 409); await step(one, 'confirm', porn, {}, 403); await step(one, 'pay', porn, money(0), 409);
    one = await step(one, 'confirm', ben);
    assert.equal((await step(one, 'record', ben, {}, 403)).code, 'PAYMENT_PLAN_SELF_DECISION');
    one = await step(one, 'record', porn);
    await step(one, 'approve', ben, {}, 403);
    const changed = await settle(b1, '1.00');
    assert.equal((await step(one, 'approve', nancy, {}, 409)).code, 'PAYMENT_PLAN_PAYMENT_PENDING');
    await unlink(changed.id);
    one = await step(one, 'approve', nancy);

    // Outside payments stop; the instalment is one fixed ordinary payment.
    const outside = await settle(b1, '1.00');
    await assert.rejects(payments.submit({ auth: porn.auth }, outside.id, paymentFlow, randomUUID()), refused('PAYMENT_PLAN_APPLIES'));
    await unlink(outside.id);
    const body = { requestKey: randomUUID(), expectedVersion: one.version, ...money(0) }, version = one.version;
    one = await call('payment-plans/' + one.id + '/pay', porn, body);
    assert.equal((await call('payment-plans/' + one.id + '/pay', porn, body)).version, version + 1);
    const paid = one.instalments[0].payment;
    assert.deepEqual([paid.state, (await db.payment.findUniqueOrThrow({ where: { id: paid.id } })).amount.toFixed(2)], ['DRAFT', '30.00']);
    await step(one, 'pay', porn, money(0), 409); await step(one, 'cancel', nancy, { reason: 'x' }, 409);
    await assert.rejects(payments.update({ auth: porn.auth }, paid.id, { amount: new Prisma.Decimal('1.00') }), refused('PAYMENT_IS_INSTALMENT'));
    await assert.rejects(db.payment.update({ where: { id: paid.id }, data: { amount: '31.00' } }), /PAYMENT_PLAN_PAYMENT_INVALID/);
    await payments.submit({ auth: porn.auth }, paid.id, paymentFlow, randomUUID()); await payments.approve({ auth: nancy.auth }, paid.id, randomUUID(), 'Synthetic');
    assert.equal(await owed(b1), '55.00');

    // A failed payment can be prepared again; two people cannot pay one instalment twice.
    await payments.cancel({ auth: nancy.auth }, paid.id, randomUUID(), 'Transfer failed');
    assert.equal(await owed(b1), '85.00');
    const rivals = await Promise.all([1, 2].map(() => fetch(base + '/finance/payment-plans/' + one.id + '/pay', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + porn.issued.sessionToken, 'x-csrf-token': porn.issued.csrfToken },
      body: JSON.stringify({ requestKey: randomUUID(), expectedVersion: one.version, ...money(0) }) })));
    assert.deepEqual(rivals.map(x => x.status).sort(), [201, 409]);
    one = (await call(path, porn)).plans[0];
    await assert.rejects(unlink(one.instalments[0].payment.id), refused('PAYMENT_IS_INSTALMENT'));
    await payments.submit({ auth: porn.auth }, one.instalments[0].payment.id, paymentFlow, randomUUID()); await payments.reject({ auth: nancy.auth }, one.instalments[0].payment.id, randomUUID(), 'Synthetic');

    // Direct writes cannot change terms, skip events or pay around the plan.
    const write = (data: any) => db.paymentPlan.update({ where: { id: one.id }, data: { version: one.version + 1, ...data } });
    await assert.rejects(write({ amount: '1.00' }), /PAYMENT_PLAN_TRANSITION_INVALID/); await assert.rejects(write({}), /PAYMENT_PLAN_INCOMPLETE/);
    await assert.rejects(db.paymentPlanInstalment.update({ where: { id: one.instalments[1].id }, data: { amount: '31.00' } }), /PAYMENT_PLAN_PAYMENT_INVALID/);
    await assert.rejects(db.paymentPlanInstalment.create({ data: { companyId: company.id, projectId: a.id, planId: one.id, number: 3, amount: '1.00', dueDate: new Date('2026-09-15') } }), /PAYMENT_PLAN_INVALID/);
    await assert.rejects(db.paymentPlanEvent.deleteMany({ where: { planId: one.id } }), /FINANCE_HISTORY_IMMUTABLE/);
    const sneaky = await settle(b1, '1.00', '2026-02-16');
    // Even with the service check bypassed, the database refuses the submission.
    const check = payments['assertPlanFollowed'];
    payments['assertPlanFollowed'] = async () => {};
    await assert.rejects(payments.submit({ auth: porn.auth }, sneaky.id, paymentFlow, randomUUID()), /PAYMENT_PLAN_APPLIES/);
    payments['assertPlanFollowed'] = check;

    // Closing the plan returns the bill to ordinary payment.
    one = await step(one, 'cancel', nancy, { reason: 'New terms agreed' });
    await payments.submit({ auth: porn.auth }, sneaky.id, paymentFlow, randomUUID());
    await call(path, outsider, undefined, 403);
    assert.equal(await othersHolding(), heldBefore);
    // ACC09: without a company calendar no date is invented; with one, off-date payments need the approver's reason.
    const calendarOf = (who: Actor, status?: number) => call('payment-calendar', who, undefined, status);
    await call('payment-calendar', null, undefined, 401); await calendarOf(ben, 403);
    const blank = await calendarOf(porn);
    assert.deepEqual([blank.dates, blank.calendarName, blank.items.every((x: any) => x.kind === 'INSTALMENT' || x.payOn === null)], [null, null, true]);
    const due = async (date: string) => { const id = await bill('8.00'), row = await settle(id, '8.00', date); await payments.submit({ auth: porn.auth }, row.id, paymentFlow, randomUUID()); return { bill: id, payment: row.id }; };
    const noReason = (id: string) => payments.approve({ auth: nancy.auth }, id, randomUUID());
    const early = await due('2026-06-15');
    await assert.rejects(noReason(early.payment), refused('PAYMENT_URGENT_REASON'));
    await db.workingCalendar.create({ data: { companyId: company.id, calendarName: 'Office', timezoneName: 'Asia/Bangkok', isDefault: true, weekdays: { create: [1, 2, 3, 4, 5, 6, 7].map(weekdayNo => ({ weekdayNo, isWorking: weekdayNo < 6 })) } } });
    assert.equal((await noReason(early.payment)).state, 'APPROVED');
    const off = await due('2026-06-16'), monthEnd = await due('2026-06-30');
    await assert.rejects(noReason(off.payment), refused('PAYMENT_URGENT_REASON'));
    assert.equal((await db.payment.findUniqueOrThrow({ where: { id: off.payment } })).state, 'SUBMITTED');
    const waiting = await calendarOf(porn), offRow = waiting.items.find((x: any) => x.id === off.bill), today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    assert.deepEqual([waiting.dates.length, offRow.amount, offRow.openPayments.length, offRow.readyOn, offRow.payOn], [6, '8.00', 1, today, waiting.dates.find((d: any) => d.documentsBy >= today).payOn]);
    assert.equal((await payments.approve({ auth: nancy.auth }, off.payment, randomUUID(), 'Supplier stops delivery')).state, 'APPROVED');
    assert.equal((await noReason(monthEnd.payment)).state, 'APPROVED');
    const after = await calendarOf(porn);
    assert.equal(after.items.some((x: any) => [early.bill, off.bill, monthEnd.bill].includes(x.id)), false);
    console.log('PAYMENT_PLAN_NATIVE_PASS');
  } finally { await app.close(); }
});
