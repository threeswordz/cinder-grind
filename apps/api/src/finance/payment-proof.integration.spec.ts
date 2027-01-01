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

test('ACC04.1-ACC04.2 transfers and cash need their evidence, and a failed transfer makes the bill owed again', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService);
    const finance = app.get(FinanceService), payments = app.get(PaymentService), tag = randomUUID().slice(0, 8).toUpperCase();
    const company = await db.company.create({ data: { companyCode: 'PRF' + tag, companyName: 'Synthetic proof company' } });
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
    const porn = await actor('ACCOUNTING', ['documents.document.view', pay + 'view', pay + 'create', pay + 'edit', pay + 'submit', pay + 'cancel', 'finance.cheque.view', 'finance.cheque.track', bills + 'view', bills + 'create', bills + 'edit', bills + 'submit', 'finance.ap.view'], a.id);
    const clerk = await actor('CLERK', ['documents.document.view', pay + 'view', pay + 'submit'], a.id), nancy = await actor('APPROVER', [pay + 'view', pay + 'approve', pay + 'cancel', bills + 'view', bills + 'approve', 'finance.ap.view'], a.id);
    const outsider = await actor('OUTSIDER', [pay + 'view', pay + 'submit', pay + 'cancel'], b.id);
    type Actor = typeof clerk;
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
    const file = async (paymentId: string, extra = {}) => (await db.document.create({ data: { companyId: company.id, documentTypeId: type.id, fileName: 'evidence.pdf', storageProvider: 'LOCAL',
      storageKey: randomUUID(), mimeType: 'application/pdf', fileSizeBytes: 1, uploadedByUserId: porn.user.id, checksum: randomUUID().replaceAll('-', '').repeat(2),
      links: { create: [['PROJECT', a.id], ['PAYMENT', paymentId]].map(([entityType, entityId]) => ({ entityType: entityType!, entityId: entityId!, linkedByUserId: porn.user.id })) }, ...extra } })).id;
    const proof = async (paymentId: string, ...kinds: string[]) => Promise.all(kinds.map(async kind => ({ kind, documentId: await file(paymentId) })));
    const refused = (code: string) => (error: any) => error.getResponse?.().code === code;
    const paid = async (invoiceId: string, amount: string) => { const row = await payments.createAllocated({ auth: porn.auth }, a.id, { direction: 'OUTBOUND', supplierId: supplier.id, paymentDate: new Date('2026-01-06'),
      amount: new Prisma.Decimal(amount), paymentMethod: 'Bank transfer', createKey: randomUUID() }, { targetType: 'SUPPLIER_INVOICE', targetId: invoiceId });
      await payments.submit({ auth: porn.auth }, row.id, paymentFlow, randomUUID()); return row.id; };
    const accept = (id: string) => payments.approve({ auth: nancy.auth }, id, randomUUID(), 'Synthetic');
    const owed = async (id: string) => (await finance.accountsPayable(porn.auth, a.id)).find(r => r.id === id)!.outstandingAmount.toFixed(2);
    const step = (id: string, action: string, who: Actor | null, expectedVersion: number, extra = {}, status?: number) => call('payments/' + id + '/proof/' + action, who, { requestKey: randomUUID(), expectedVersion, ...extra }, status);
    const read = (id: string, who: Actor = porn, status?: number) => call('payments/' + id + '/proof', who, undefined, status);
    const slip = async (id: string) => ({ date: '2026-01-06', reference: 'TRX-1', evidence: await proof(id, 'TRANSFER_SLIP') });

    // Only an approved payment, by the right people, with papers kept on that payment.
    const b1 = await bill('90.00'), one = await paid(b1, '40.00'), sent = await slip(one);
    await step(one, 'send', porn, 0, sent, 409); await accept(one);
    assert.deepEqual([(await read(one)).state, (await read(one)).actions, (await read(one, nancy)).actions, await owed(b1)], ['NONE', ['send', 'cash'], [], '50.00']);
    await step(one, 'send', null, 0, sent, 401); await step(one, 'send', nancy, 0, sent, 403); await step(one, 'send', outsider, 0, sent, 403); await read(one, outsider, 403); await step(one, 'erase', porn, 0, sent, 404); await step(randomUUID(), 'send', porn, 0, sent, 404);
    await step(one, 'send', porn, 0, { ...sent, evidence: [] }, 422); await step(one, 'send', porn, 0, { ...sent, date: '2999-01-01' }, 422);
    const other = await paid(b1, '10.00'); await accept(other);
    await step(one, 'send', porn, 0, { ...sent, evidence: await proof(other, 'TRANSFER_SLIP') }, 422);
    await step(one, 'send', porn, 0, { ...sent, evidence: [{ kind: 'TRANSFER_SLIP', documentId: await file(one, { isActive: false }) }] }, 422);
    await step(one, 'confirm', porn, 0, { date: '2026-01-06', evidence: await proof(one, 'BANK_CONFIRMATION', 'RECIPIENT_PROOF') }, 409);
    const mixed = await slip(one);
    await assert.rejects(db.documentLink.create({ data: { documentId: mixed.evidence[0]!.documentId, entityType: 'HR_PRIVATE', entityId: randomUUID(), linkedByUserId: porn.user.id } }), /Unsupported Document Link entity type/);
    await db.documentLink.create({ data: { documentId: mixed.evidence[0]!.documentId, entityType: 'SUPPLIER_INVOICE', entityId: b1, linkedByUserId: porn.user.id } });
    await step(one, 'send', clerk, 0, mixed, 422);
    assert.equal((await read(one)).state, 'NONE');

    const body = { requestKey: randomUUID(), expectedVersion: 0, ...sent };
    assert.deepEqual([(await call('payments/' + one + '/proof/send', porn, body)).version, (await call('payments/' + one + '/proof/send', porn, body)).version], [1, 1]);
    assert.equal((await call('payments/' + one + '/proof/send', porn, { ...body, reference: 'Other' }, 409)).code, 'IDEMPOTENCY_KEY_REUSED');

    const visibleBefore = await read(one, porn);
    assert.equal(visibleBefore.events[0].evidence[0].documentId, sent.evidence[0]!.documentId);
    assert.ok((await read(one, nancy)).events.every((event: any) => event.evidence.length === 0));
    const docView = await db.permission.findUniqueOrThrow({ where: { permissionCode: 'documents.document.view' } });
    await db.rolePermission.deleteMany({ where: { roleId: porn.role.id, permissionId: docView.id } });
    const revokedReplay = await call('payments/' + one + '/proof/send', porn, body);
    assert.equal(revokedReplay.version, 1);
    assert.ok(revokedReplay.events.every((event: any) => event.evidence.length === 0));
    assert.ok(!JSON.stringify(revokedReplay).includes(sent.evidence[0]!.documentId));
    await db.rolePermission.create({ data: { roleId: porn.role.id, permissionId: docView.id } });
    assert.deepEqual((await read(one, porn)).events, visibleBefore.events);

    // Once sent it cannot be cancelled without evidence or paid again by cheque.
    const cheque = (id: string, status?: number) => call('payments/' + id + '/cheques', porn, { requestKey: randomUUID(), bankName: 'Bank', accountNumber: '1234567890', chequeNumber: String(Date.now()), chequeDate: '2026-01-06' }, status);
    await assert.rejects(payments.cancel({ auth: nancy.auth }, one, randomUUID(), 'x'), refused('PAYMENT_ALREADY_SENT'));
    assert.equal((await cheque(one, 409)).code, 'PAYMENT_ALREADY_SENT');
    const failed = async (id: string) => ({ note: 'Account closed', evidence: await proof(id, 'FAILURE_PROOF') });
    assert.deepEqual((await read(one, clerk)).actions, ['confirm']);
    await step(one, 'fail', clerk, 1, await failed(one), 403); await step(one, 'fail', porn, 1, { evidence: await proof(one, 'FAILURE_PROOF') }, 422);
    // A failed transfer is confirmed by accounting alone and the bill is owed again, once.
    const failure = await failed(one), rivals = await Promise.all([1, 2].map(() => fetch(base + '/finance/payments/' + one + '/proof/fail', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + porn.issued.sessionToken, 'x-csrf-token': porn.issued.csrfToken },
      body: JSON.stringify({ requestKey: randomUUID(), expectedVersion: 1, ...failure }) })));
    assert.deepEqual(rivals.map(x => x.status).sort(), [201, 409]);
    const cancelled = await db.payment.findUniqueOrThrow({ where: { id: one } });
    assert.deepEqual([cancelled.state, cancelled.cancellationReason, (await read(one)).state, (await read(one)).actions, await owed(b1)], ['CANCELLED', 'Transfer failed: Account closed', 'FAILED', [], '80.00']);

    // The replacement transfer is confirmed with both papers and is then final.
    const two = await paid(b1, '40.00'); await accept(two); await step(two, 'send', clerk, 0, await slip(two));
    const papers = await proof(two, 'BANK_CONFIRMATION', 'RECIPIENT_PROOF');
    await step(two, 'confirm', porn, 1, { date: '2026-01-05', evidence: papers }, 422); await step(two, 'confirm', porn, 1, { date: '2026-01-07', evidence: papers.slice(1) }, 422);
    const done = await step(two, 'confirm', porn, 1, { date: '2026-01-07', evidence: papers });
    assert.deepEqual([done.state, done.actions, done.events.map((x: any) => x.action), done.events[0].reference], ['COMPLETED', [], ['SEND', 'CONFIRM'], 'TRX-1']);
    await step(two, 'fail', porn, 2, await failed(two), 409); await assert.rejects(payments.cancel({ auth: nancy.auth }, two, randomUUID(), 'x'), refused('PAYMENT_ALREADY_PAID'));

    // Cash needs the voucher, the receipt and who received it; a cheque payment stays on its cheque.
    const cash = { date: '2026-01-06', recipientName: 'Synthetic Payee', note: 'Paid at the office', evidence: await proof(other, 'SIGNED_VOUCHER', 'RECIPIENT_RECEIPT') };
    await step(other, 'cash', porn, 0, { ...cash, recipientName: '' }, 422);
    assert.deepEqual([(await step(other, 'cash', porn, 0, cash)).state, (await read(other)).events[0].recipientName], ['COMPLETED', 'Synthetic Payee']);
    const three = await paid(b1, '5.00'); await accept(three); await cheque(three);
    assert.equal((await step(three, 'send', porn, 0, await slip(three), 409)).code, 'PAYMENT_LIVE_CHEQUE_EXISTS');
    // An approved payment that was never sent can still be cancelled as before.
    const four = await paid(b1, '5.00'); await accept(four);
    assert.equal((await payments.cancel({ auth: nancy.auth }, four, randomUUID(), 'Not needed')).state, 'CANCELLED');
    console.log('PAYMENT_PROOF_NATIVE_PASS');
  } finally { await app.close(); }
});
