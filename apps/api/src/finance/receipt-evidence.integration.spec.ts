import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';
import { Prisma } from '@prisma/client';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';
import { ClientInvoiceService } from './client-invoice.service';
import { PaymentService } from './payment.service';

test('ACC16.5 a customer receipt is complete only with every paper the Owner selected', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService);
    const payments = app.get(PaymentService), clients = app.get(ClientInvoiceService), tag = randomUUID().slice(0, 8).toUpperCase();
    const company = await db.company.create({ data: { companyCode: 'TAX' + tag, companyName: 'Synthetic tax company' } });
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
    const sales = 'finance.client_invoice.';
    const porn = await actor('ACCOUNTING', [pay + 'view', pay + 'create', pay + 'edit', pay + 'submit', pay + 'cancel', bills + 'view', bills + 'create', bills + 'edit', bills + 'submit', sales + 'view', sales + 'edit', sales + 'create', sales + 'submit'], a.id);
    const nancy = await actor('APPROVER', [pay + 'view', pay + 'approve', pay + 'cancel', bills + 'view', bills + 'approve', sales + 'view', sales + 'approve'], a.id);
    const outsider = await actor('OUTSIDER', [pay + 'view', pay + 'submit', bills + 'view', bills + 'edit'], b.id), nobody = await actor('NOBODY', ['finance.ap.view'], a.id);
    type Actor = typeof porn;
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
    const saleFlow = await workflow('CLIENT_INVOICE'), paymentFlow = await workflow('PAYMENT');
    const type = await db.documentType.create({ data: { companyId: company.id, documentTypeCode: 'D' + tag, documentTypeName: 'Synthetic evidence' } });
    const file = async (entity: string, id: string, extra = {}) => (await db.document.create({ data: { companyId: company.id, documentTypeId: type.id, fileName: 'paper.pdf', storageProvider: 'LOCAL', storageKey: randomUUID(), mimeType: 'application/pdf', fileSizeBytes: 1,
      uploadedByUserId: porn.user.id, checksum: randomUUID().replaceAll('-', '').repeat(2), links: { create: [['PROJECT', a.id], [entity, id]].map(([entityType, entityId]) => ({ entityType: entityType!, entityId: entityId!, linkedByUserId: porn.user.id })) }, ...extra } })).id;
    const sale = async (amount: string) => { const row = await clients.create({ auth: porn.auth }, a.id, { customerId: a.customerId!, invoiceDate: new Date('2026-01-10'), createKey: randomUUID(), lines: [{ description: 'Synthetic', amount: new Prisma.Decimal(amount) }] } as never);
      await clients.submit({ auth: porn.auth }, row.id, saleFlow, randomUUID()); await clients.approve({ auth: nancy.auth }, row.id, randomUUID(), 'Synthetic'); return row.id; };
    const accept = async (id: string) => { await payments.submit({ auth: porn.auth }, id, paymentFlow, randomUUID()); await payments.approve({ auth: nancy.auth }, id, randomUUID(), 'Synthetic'); return id; };
    const money = (amount: string) => ({ direction: 'INBOUND' as const, customerId: a.customerId!, paymentDate: new Date('2026-01-25'), amount: new Prisma.Decimal(amount), paymentMethod: 'Bank transfer', createKey: randomUUID() });
    const receive = async (amount: string) => (await payments.createAllocated({ auth: porn.auth }, a.id, money(amount), { targetType: 'CLIENT_INVOICE', targetId: await sale(amount) })).id;
    const papers = async (id: string, ...kinds: string[]) => Promise.all(kinds.map(async kind => ({ kind, documentId: await file('PAYMENT', id) })));
    const plain = { method: 'TRANSFER', receiptNumber: 'R-1', receiptDate: '2026-01-26', chequeNumber: null, chequeClearedOn: null, deductions: [], evidence: [] as unknown[] };
    const send = (id: string, action: string, who: Actor | null, expectedVersion: number, extra: object, status?: number) => call('receipt-evidence/' + id + '/' + action, who, { requestKey: randomUUID(), expectedVersion, ...extra }, status);
    const read = (id: string, who: Actor | null = porn, status?: number) => call('receipt-evidence/' + id, who, undefined, status), list = (who: Actor | null = porn, status?: number) => call('receipt-evidence', who, undefined, status);
    const tax = async (id: string, applies: boolean, version = 0) => call('tax-records/wht-received/' + id + '/record', porn, { requestKey: randomUUID(), expectedVersion: version, note: 'Synthetic', ...applies ? { applies, documentNumber: 'C-9', documentDate: '2026-01-25', reportMonth: '2026-01', lines: [{ incomeType: 'Service', base: '1000', tax: '30' }], evidence: await papers(id, 'WHT_CERTIFICATE') } : { applies } });

    const draft = await receive('500.00'), one = await accept(await receive('1000.00')), loose = await accept((await payments.create({ auth: porn.auth }, a.id, money('70.00'))).id);
    await list(null, 401); await list(nobody, 403); await read(one, null, 401); await read(one, outsider, 403); await read(randomUUID(), porn, 404); await send(one, 'save', null, 0, plain, 401); await send(one, 'save', nancy, 0, plain, 403); await send(one, 'save', outsider, 0, plain, 403); await send(one, 'erase', porn, 0, plain, 404);
    await send(draft, 'save', porn, 0, plain, 409); assert.deepEqual((await list()).items.map((row: any) => row.id).sort(), [one, loose].sort()); const other = await list(outsider); assert.deepEqual([other.allProjects, other.count], [false, 0]);
    // Papers of another receipt or an archived paper do not count, and nothing is complete while an item is missing.
    for (const evidence of [await papers(loose, 'PAYMENT_EVIDENCE'), [{ kind: 'PAYMENT_EVIDENCE', documentId: await file('PAYMENT', one, { isActive: false }) }]]) await send(one, 'save', porn, 0, { ...plain, evidence }, 422);
    const both = await papers(one, 'PAYMENT_EVIDENCE', 'COMPANY_RECEIPT'), first = { requestKey: randomUUID(), expectedVersion: 0, ...plain, evidence: [both[0]] };
    assert.deepEqual([(await call('receipt-evidence/' + one + '/save', porn, first)).version, (await call('receipt-evidence/' + one + '/save', porn, first)).version], [1, 1]); assert.equal((await call('receipt-evidence/' + one + '/save', porn, { ...first, receiptNumber: 'R-2' }, 409)).code, 'IDEMPOTENCY_KEY_REUSED'); await send(one, 'save', porn, 0, plain, 409);
    let page = await read(one); assert.deepEqual([page.state, page.missing, page.allocations.map((row: any) => row.amount), page.actions, (await read(one, nancy)).actions], ['OPEN', ['COMPANY_RECEIPT', 'TAX_DECISION'], ['1000.00'], ['save', 'complete'], []]);
    assert.equal((await send(one, 'complete', porn, 1, { ...plain, evidence: both }, 409)).code, 'RECEIPT_EVIDENCE_INCOMPLETE'); await tax(one, true);
    page = await send(one, 'complete', porn, 1, { ...plain, evidence: both }); assert.deepEqual([page.state, page.missing, page.actions, (await list()).items.map((row: any) => row.id)], ['COMPLETE', [], ['reopen'], [loose]]);
    // A tax record taken out later puts the receipt back on the list. Reopening needs a reason and keeps the papers.
    await call('tax-records/wht-received/' + one + '/remove', porn, { requestKey: randomUUID(), expectedVersion: 1, note: 'Wrong paper' }); assert.deepEqual((await list()).items.find((row: any) => row.id === one).missing, ['TAX_DECISION']); await tax(one, false, 2); assert.equal((await list()).count, 1);
    await send(one, 'save', porn, 2, plain, 409); await send(one, 'reopen', porn, 2, {}, 422); page = await send(one, 'reopen', porn, 2, { note: 'Wrong receipt number' }); assert.deepEqual([page.state, page.details.receiptNumber, page.evidence.length, page.events.length], ['OPEN', 'R-1', 2, 3]); await send(one, 'complete', porn, 3, { ...plain, receiptNumber: 'R-3', evidence: both });
    // Money not matched to an invoice is never complete. A cheque needs its copy and clearance, a deduction its details.
    await tax(loose, false); assert.equal((await send(loose, 'complete', porn, 0, { ...plain, evidence: await papers(loose, 'PAYMENT_EVIDENCE', 'COMPANY_RECEIPT') }, 409)).detail, 'Still missing: ALLOCATION.');
    const cheque = await accept(await receive('300.00')); await tax(cheque, false); const held = { ...plain, method: 'CHEQUE', chequeNumber: '77', deductions: [{ kind: 'RETENTION', amount: '15', reason: '5% retention' }] };
    assert.equal((await send(cheque, 'complete', porn, 0, { ...held, evidence: await papers(cheque, 'COMPANY_RECEIPT', 'CHEQUE_COPY') }, 409)).detail, 'Still missing: CHEQUE_CLEARANCE, DEDUCTION_DETAILS.');
    page = await send(cheque, 'complete', porn, 0, { ...held, chequeClearedOn: '2026-01-28', evidence: await papers(cheque, 'COMPANY_RECEIPT', 'CHEQUE_COPY', 'CHEQUE_CLEARANCE', 'DEDUCTION_DETAILS') }); assert.deepEqual([page.state, page.details.deductions[0].amount], ['COMPLETE', '15.00']);
    // Two people at once: one wins. A cancelled receipt leaves the list and cannot be changed. No balance moved.
    const race = await accept(await receive('10.00')), attempts = await Promise.all([1, 2].map(() => fetch(base + '/finance/receipt-evidence/' + race + '/save', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + porn.issued.sessionToken, 'x-csrf-token': porn.issued.csrfToken }, body: JSON.stringify({ requestKey: randomUUID(), expectedVersion: 0, ...plain }) })));
    assert.deepEqual(attempts.map(row => row.status).sort(), [201, 409]); await payments.cancel({ auth: nancy.auth }, race, randomUUID(), 'Synthetic'); await send(race, 'save', porn, 1, plain, 409); assert.deepEqual([(await read(race)).cancelled, (await read(race)).actions, (await list()).items.map((row: any) => row.id)], [true, [], [loose]]);
    const kept = await db.payment.findUniqueOrThrow({ where: { id: one }, include: { clientAllocations: true } }); assert.deepEqual([kept.state, kept.amount.toFixed(2), kept.clientAllocations[0]!.allocatedAmount.toFixed(2)], ['APPROVED', '1000.00', '1000.00']);
    console.log('RECEIPT_EVIDENCE_NATIVE_PASS');
  } finally { await app.close(); }
});
