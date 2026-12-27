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

test('ACC03.3 a held supplier invoice cannot be approved or paid until the correction is rechecked', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService);
    const finance = app.get(FinanceService), payments = app.get(PaymentService), tag = randomUUID().slice(0, 8).toUpperCase();
    const company = await db.company.create({ data: { companyCode: 'HLD' + tag, companyName: 'Synthetic hold company' } });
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
    const pay = 'finance.payment.', bills = 'finance.supplier_invoice.';
    const porn = await actor('ACCOUNTING', [pay + 'view', pay + 'create', pay + 'edit', pay + 'submit', bills + 'view', bills + 'create', bills + 'edit', bills + 'submit', 'finance.ap.view'], a.id);
    const jai = await actor('PURCHASING', [bills + 'view', 'procurement.po.edit'], a.id), both = await actor('BOTH', [bills + 'view', bills + 'edit', 'procurement.po.edit'], a.id);
    const nancy = await actor('APPROVER', [pay + 'view', pay + 'approve', bills + 'view', bills + 'approve', 'finance.ap.view'], a.id);
    const outsider = await actor('OUTSIDER', [bills + 'view', bills + 'edit', 'procurement.po.edit'], b.id);
    type Actor = typeof jai;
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
    const draft = async (amount: string) => (await finance.createInvoice({ auth: porn.auth }, a.id, { supplierId: supplier.id, supplierReference: randomUUID(), invoiceDate: new Date('2026-01-02'),
      createKey: randomUUID(), lines: [{ description: 'Synthetic', amount: new Prisma.Decimal(amount) }] })).id;
    const submit = (id: string) => finance.submit({ auth: porn.auth }, id, invoiceFlow, randomUUID()), approve = (id: string) => finance.approve({ auth: nancy.auth }, id, randomUUID(), 'Synthetic');
    const bill = async (amount: string) => { const id = await draft(amount); await submit(id); await approve(id); return id; };
    const type = await db.documentType.create({ data: { companyId: company.id, documentTypeCode: 'D' + tag, documentTypeName: 'Synthetic evidence' } });
    const file = async (projectId = a.id) => (await db.document.create({ data: { companyId: company.id, documentTypeId: type.id, fileName: 'evidence.pdf', storageProvider: 'LOCAL',
      storageKey: randomUUID(), mimeType: 'application/pdf', fileSizeBytes: 1, uploadedByUserId: porn.user.id, checksum: randomUUID().replaceAll('-', '').repeat(2),
      links: { create: { entityType: 'PROJECT', entityId: projectId, linkedByUserId: porn.user.id } } } })).id;
    const proof = async (...kinds: string[]) => Promise.all(kinds.map(async kind => ({ kind, documentId: await file() })));
    const refused = (code: string) => (error: any) => error.getResponse?.().code === code, held = refused('SUPPLIER_INVOICE_ON_HOLD');
    const settle = (invoiceId: string, amount: string) => payments.createAllocated({ auth: porn.auth }, a.id, { direction: 'OUTBOUND', supplierId: supplier.id, paymentDate: new Date('2026-01-06'),
      amount: new Prisma.Decimal(amount), paymentMethod: 'Cash', createKey: randomUUID() }, { targetType: 'SUPPLIER_INVOICE', targetId: invoiceId });
    const list = async (who: Actor = porn) => call('projects/' + a.id + '/invoice-holds', who), row = async (id: string, who?: Actor) => (await list(who)).holds.find((x: any) => x.invoiceId === id);
    const step = (id: string, action: string, who: Actor | null, expectedVersion: number, extra = {}, status?: number) => call('invoice-holds/' + id + '/' + action, who, { requestKey: randomUUID(), expectedVersion, ...extra }, status);
    const why = { note: 'Price is above the order', differences: ['PRICE'] }, correction = async () => ({ note: 'Supplier sent a new invoice', evidence: await proof('CORRECTED_INVOICE', 'PURCHASE_ORDER', 'GOODS_RECEIPT', 'CONFIRMATION') });

    // Who may place a hold, and only inside their own project.
    const one = await bill('90.00'), waiting = await settle(one, '40.00');
    await payments.submit({ auth: porn.auth }, waiting.id, paymentFlow, randomUUID());
    const unsent = await settle(one, '10.00');
    await step(one, 'hold', null, 0, why, 401); await step(one, 'hold', jai, 0, why, 403); await step(one, 'hold', nancy, 0, why, 403); await step(one, 'hold', outsider, 0, why, 403);
    await step(one, 'hold', porn, 0, { ...why, differences: [] }, 422); await step(one, 'delete', porn, 0, why, 404); await step(randomUUID(), 'hold', porn, 0, why, 404);
    await call('invoice-holds/' + one + '/hold', porn, { requestKey: randomUUID(), expectedVersion: 0, ...why }, 403, { 'x-csrf-token': 'wrong' });
    assert.deepEqual([(await list()).holds.length, (await list()).invoices.find((x: any) => x.id === one).amount, (await list()).canHold, (await list(jai)).canHold], [0, '90.00', true, false]);
    const body = { requestKey: randomUUID(), expectedVersion: 0, ...why };
    assert.deepEqual(await call('invoice-holds/' + one + '/hold', porn, body), { invoiceId: one, version: 1, state: 'HELD' });
    assert.equal((await call('invoice-holds/' + one + '/hold', porn, body)).version, 1);
    assert.equal((await call('invoice-holds/' + one + '/hold', porn, { ...body, note: 'Other' }, 409)).code, 'IDEMPOTENCY_KEY_REUSED');
    assert.equal((await list()).invoices.some((x: any) => x.id === one), false);

    // Every way to pay it stops: a payment waiting for approval, a prepared one and a new one.
    const payable = () => payments.approve({ auth: nancy.auth }, waiting.id, randomUUID(), 'Synthetic');
    await assert.rejects(payable(), held); await assert.rejects(payments.submit({ auth: porn.auth }, unsent.id, paymentFlow, randomUUID()), held); await assert.rejects(settle(one, '1.00'), held);
    assert.equal((await db.payment.findUniqueOrThrow({ where: { id: waiting.id } })).state, 'SUBMITTED');

    // Purchasing corrects with all evidence; accounting returns it once, then releases.
    const fix = await correction();
    await step(one, 'release', porn, 1, { reviewPin: 'a'.repeat(64) }, 409); await step(one, 'correct', porn, 1, fix, 403); await step(one, 'correct', jai, 0, fix, 409);
    await step(one, 'correct', jai, 1, { ...fix, evidence: fix.evidence.slice(1) }, 422);
    await step(one, 'correct', jai, 1, { ...fix, evidence: [...fix.evidence.slice(1), { kind: 'CORRECTED_INVOICE', documentId: await file(b.id) }] }, 422);
    await step(one, 'correct', jai, 1, fix); await assert.rejects(payable(), held);
    await step(one, 'return', jai, 2, { note: 'x' }, 403); await step(one, 'return', porn, 2, { note: 'Receipt is missing' });
    assert.deepEqual([(await row(one, jai)).actions, (await row(one)).actions], [['correct'], []]);
    await step(one, 'correct', both, 3, await correction());
    const ready = await row(one, both);
    assert.deepEqual([ready.actions, (await row(one)).actions], [['return'], ['release', 'return']]);
    assert.equal((await step(one, 'release', both, 4, { reviewPin: ready.reviewPin }, 403)).code, 'INVOICE_HOLD_SELF_RELEASE');
    await step(one, 'release', porn, 4, { reviewPin: 'a'.repeat(64) }, 409);
    const proofId = ready.events.at(-1).evidence[0].documentId, before = await db.document.findUniqueOrThrow({ where: { id: proofId } });
    await db.document.update({ where: { id: proofId }, data: { isActive: false } });
    await step(one, 'release', porn, 4, { reviewPin: ready.reviewPin }, 422);
    await db.document.update({ where: { id: proofId }, data: { isActive: before.isActive } });
    // Two people releasing at once record one release.
    const race = await Promise.all([1, 2].map(() => fetch(base + '/finance/invoice-holds/' + one + '/release', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + porn.issued.sessionToken, 'x-csrf-token': porn.issued.csrfToken },
      body: JSON.stringify({ requestKey: randomUUID(), expectedVersion: 4, reviewPin: ready.reviewPin }) })));
    assert.deepEqual(race.map(x => x.status).sort(), [201, 409]);
    assert.equal((await payable()).state, 'APPROVED');
    const closed = await row(one);
    assert.deepEqual([closed.state, closed.events.map((x: any) => x.action), closed.actions], ['RELEASED', ['HOLD', 'CORRECT', 'RETURN', 'CORRECT', 'RELEASE'], []]);
    assert.equal((await list()).invoices.find((x: any) => x.id === one).version, 5);

    // A held draft can be corrected but not sent or approved; other invoices are unaffected.
    const two = await draft('20.00');
    await step(two, 'hold', porn, 0, why); await assert.rejects(submit(two), held);
    await step(two, 'correct', jai, 1, await correction());
    const stalePin = (await row(two)).reviewPin, lineId = (await db.supplierInvoiceItem.findFirstOrThrow({ where: { supplierInvoiceId: two } })).id;
    await finance.updateLine({ auth: porn.auth }, lineId, { amount: new Prisma.Decimal('18.00') });
    assert.equal((await step(two, 'release', porn, 2, { reviewPin: stalePin }, 409)).code, 'INVOICE_HOLD_STALE');
    const fresh = await row(two);
    assert.deepEqual([fresh.amount, fresh.lines[0].amount], ['18.00', '18.00']);
    await step(two, 'release', porn, 2, { reviewPin: fresh.reviewPin }); await submit(two);
    await step(two, 'hold', porn, 3, why); await assert.rejects(approve(two), held);
    assert.equal((await db.supplierInvoice.findUniqueOrThrow({ where: { id: two } })).state, 'SUBMITTED');
    await bill('5.00');
    // Open holds are listed before released ones, and other projects see nothing.
    assert.deepEqual((await list()).holds.map((x: any) => x.state), ['HELD', 'RELEASED']);
    await call('projects/' + a.id + '/invoice-holds', outsider, undefined, 403);
    assert.deepEqual((await call('projects/' + b.id + '/invoice-holds', outsider)).holds, []);
    console.log('SUPPLIER_INVOICE_HOLD_NATIVE_PASS');
  } finally { await app.close(); }
});
