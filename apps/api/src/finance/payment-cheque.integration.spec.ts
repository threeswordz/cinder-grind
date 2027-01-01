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

test('ACC06/ACC08 cheque lifecycle over HTTP restores the payable and keeps history', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService);
    const finance = app.get(FinanceService), payments = app.get(PaymentService), tag = randomUUID().slice(0, 8).toUpperCase();
    const company = await db.company.create({ data: { companyCode: 'CHQ' + tag, companyName: 'Synthetic cheque company' } });
    // Other tests may share this database, so compare rather than expect none. The release contract proves the upgrade grants nothing.
    const othersHolding = () => db.rolePermission.count({ where: { permission: { permissionCode: { startsWith: 'finance.cheque.' } }, role: { companyId: { not: company.id } } } }), heldBefore = await othersHolding();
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
    const pay = 'finance.payment.', view = [pay + 'view', 'finance.cheque.view'];
    const porn = await actor('PREPARER', ['documents.document.view', ...view, 'finance.cheque.track', 'finance.cheque.sign', pay + 'cancel', pay + 'create', pay + 'edit', pay + 'submit',
      'finance.supplier_invoice.view', 'finance.supplier_invoice.create', 'finance.supplier_invoice.submit', 'finance.ap.view'], a.id);
    const ben = await actor('SIGNER', [...view, 'finance.cheque.sign'], a.id);
    const nancy = await actor('APPROVER', [pay + 'view', pay + 'approve', pay + 'cancel', 'finance.supplier_invoice.view', 'finance.supplier_invoice.approve', 'finance.ap.view'], a.id);
    const outsider = await actor('OUTSIDER', [...view, 'finance.cheque.track'], b.id);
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
    const invoice = await finance.createInvoice({ auth: porn.auth }, a.id, { supplierId: supplier.id, supplierReference: 'SYN', invoiceDate: new Date('2026-01-02'),
      createKey: randomUUID(), lines: [{ description: 'Synthetic', amount: new Prisma.Decimal('30.00') }] });
    await finance.submit({ auth: porn.auth }, invoice.id, invoiceFlow, randomUUID());
    await finance.approve({ auth: nancy.auth }, invoice.id, randomUUID(), 'Synthetic');
    const outstanding = async () => (await finance.accountsPayable(porn.auth, a.id)).find(r => r.id === invoice.id)!.outstandingAmount.toFixed(2);
    const payment = async (approved = true) => {
      const row = await payments.createAllocated({ auth: porn.auth }, a.id, { direction: 'OUTBOUND', supplierId: supplier.id, paymentDate: new Date('2026-01-05'),
        amount: new Prisma.Decimal('10.00'), paymentMethod: 'Cheque', createKey: randomUUID() }, { targetType: 'SUPPLIER_INVOICE', targetId: invoice.id });
      if (approved) {
        await payments.submit({ auth: porn.auth }, row.id, paymentFlow, randomUUID());
        await payments.approve({ auth: nancy.auth }, row.id, randomUUID(), 'Synthetic');
      }
      return row.id;
    };
    const type = await db.documentType.create({ data: { companyId: company.id, documentTypeCode: 'C' + tag, documentTypeName: 'Synthetic evidence' } });
    const file = async () => (await db.document.create({ data: { companyId: company.id, documentTypeId: type.id, fileName: 'evidence.pdf',
      storageProvider: 'LOCAL', storageKey: randomUUID(), mimeType: 'application/pdf', fileSizeBytes: 1, uploadedByUserId: porn.user.id, checksum: 'a'.repeat(64),
      links: { create: { entityType: 'PROJECT', entityId: a.id, linkedByUserId: porn.user.id } } } })).id;
    const proof = async (paymentId: string, ...kinds: string[]) => { const documentId = await file();
      await db.documentLink.create({ data: { documentId, entityType: 'PAYMENT', entityId: paymentId, linkedByUserId: porn.user.id } }); return kinds.map(kind => ({ kind, documentId })); };
    let serial = 100;
    const details = (extra = {}) => ({ requestKey: randomUUID(), bankName: 'Synthetic Bank', accountNumber: '123-4-56789-0', chequeNumber: String(++serial), chequeDate: '2026-01-06', ...extra });
    const act = (id: string, expectedVersion: number, extra = {}) => ({ requestKey: randomUUID(), expectedVersion, ...extra });

    // Preparation takes payee and amount from the approved Payment only.
    const p1 = await payment(), draft = await payment(false), first = details();
    assert.equal(await outstanding(), '20.00');
    await call('payments/' + p1 + '/cheques', null, first, 401);
    await call('payments/' + p1 + '/cheques', porn, first, 403, { 'x-csrf-token': 'x'.repeat(43) });
    await call('payments/' + p1 + '/cheques', ben, first, 403);
    await call('payments/' + p1 + '/cheques', nancy, undefined, 403);
    await call('payments/' + p1 + '/cheques', outsider, first, 403);
    await call('payments/' + p1 + '/cheques', porn, { ...first, amount: '999' }, 422);
    assert.equal((await call('payments/' + draft + '/cheques', porn, details(), 409)).code, 'PAYMENT_CHEQUE_SOURCE_INVALID');
    const cheque = await call('payments/' + p1 + '/cheques', porn, first);
    assert.deepEqual([cheque.state, cheque.payeeName, Number(cheque.amount), cheque.accountNumber, cheque.events.length], ['PREPARED', 'Synthetic Payee', 10, '1234567890', 1]);
    assert.equal((await call('payments/' + p1 + '/cheques', porn, first)).id, cheque.id);
    assert.equal((await call('payments/' + p1 + '/cheques', porn, { ...first, chequeNumber: '1' }, 409)).code, 'IDEMPOTENCY_KEY_REUSED');
    assert.equal((await call('payments/' + p1 + '/cheques', porn, details(), 409)).code, 'PAYMENT_CHEQUE_EXISTS');

    // Signature belongs to someone else; evidence and order are enforced.
    const path = 'cheques/' + cheque.id + '/';
    assert.equal((await call(path + 'sign', porn, act(cheque.id, 1), 403)).code, 'PAYMENT_CHEQUE_SIGNER_IS_PREPARER');
    await call(path + 'deliver', porn, act(cheque.id, 1, { recipientName: 'Receiver', date: '2026-01-07', evidence: await proof(p1, 'CHEQUE_COPY', 'DELIVERY_PROOF') }), 409);
    const sign = act(cheque.id, 1);
    assert.equal((await call(path + 'sign', ben, sign)).state, 'SIGNED');
    assert.equal((await call(path + 'sign', ben, sign)).version, 2);
    const delivery = { recipientName: 'Receiver', date: '2026-01-07' };
    await call(path + 'deliver', ben, act(cheque.id, 2, { ...delivery, evidence: await proof(p1, 'CHEQUE_COPY', 'DELIVERY_PROOF') }), 403);
    await call(path + 'deliver', porn, act(cheque.id, 2, { ...delivery, evidence: await proof(p1, 'CHEQUE_COPY') }), 422);
    await call(path + 'deliver', porn, act(cheque.id, 2, { ...delivery, evidence: await proof(draft, 'CHEQUE_COPY', 'DELIVERY_PROOF') }), 422);
    await call(path + 'deliver', porn, act(cheque.id, 2, { ...delivery, date: '2999-01-01', evidence: await proof(p1, 'CHEQUE_COPY', 'DELIVERY_PROOF') }), 422);
    const mixed = { ...delivery, evidence: await proof(p1, 'CHEQUE_COPY', 'DELIVERY_PROOF') };
    await assert.rejects(db.documentLink.create({ data: { documentId: mixed.evidence[0]!.documentId, entityType: 'XP_DELIVERY_ROOT', entityId: randomUUID(), linkedByUserId: porn.user.id } }), /XP_ROOT_DOCUMENT_OWNERSHIP_INVALID|XP_PO_ATTACHMENT_INVALID/);
    const deniedDocView = await db.permission.findUniqueOrThrow({ where: { permissionCode: 'documents.document.view' } });
    await db.rolePermission.deleteMany({ where: { roleId: porn.role.id, permissionId: deniedDocView.id } });
    await call(path + 'deliver', porn, act(cheque.id, 2, mixed), 422);
    await db.rolePermission.create({ data: { roleId: porn.role.id, permissionId: deniedDocView.id } });
    assert.equal((await call(path + 'deliver', porn, act(cheque.id, 2, { ...delivery, evidence: await proof(p1, 'CHEQUE_COPY', 'DELIVERY_PROOF') }))).state, 'DELIVERED');

    // A live cheque blocks direct cancellation of its Payment, in both layers.
    assert.equal((await call('payments/' + p1 + '/cancel', nancy, { actionKey: randomUUID(), reason: 'Synthetic' }, 409)).code, 'PAYMENT_LIVE_CHEQUE_EXISTS');
    await assert.rejects(db.payment.update({ where: { id: p1 }, data: { state: 'CANCELLED', cancelledByUserId: nancy.user.id, cancelledAt: new Date(), cancellationReason: 'x' } }), /PAYMENT_LIVE_CHEQUE_EXISTS/);

    // A returned cheque restores the payable with Porn's confirmation alone.
    const back = act(cheque.id, 3, { reason: 'Insufficient detail', evidence: await proof(p1, 'RETURN_EVIDENCE') });
    const returned = await call(path + 'return', porn, back);
    assert.deepEqual([returned.state, returned.payment.state, returned.closeReason], ['RETURNED', 'CANCELLED', 'Insufficient detail']);
    assert.equal((await call(path + 'return', porn, back)).version, 4);
    assert.equal(await outstanding(), '30.00');
    assert.equal(await db.auditLog.count({ where: { companyId: company.id, entityType: 'PAYMENT', entityId: p1, action: 'CANCEL' } }), 1);

    // Reissue keeps the link; one failed cheque has at most one replacement.
    const p2 = await payment(), p3 = await payment();
    assert.deepEqual((await call('payments/' + p2 + '/cheques', porn)).reissuable.map((r: { id: string }) => r.id), [cheque.id]);
    const second = await call('payments/' + p2 + '/cheques', porn, details({ replacesChequeId: cheque.id }));
    assert.equal(second.replaces.id, cheque.id);
    assert.equal((await call('payments/' + p3 + '/cheques', porn, details({ replacesChequeId: cheque.id }), 409)).code, 'PAYMENT_CHEQUE_REISSUE_INVALID');
    assert.equal((await call('payments/' + p3 + '/cheques', porn, details({ chequeNumber: first.chequeNumber }), 409)).code, 'PAYMENT_CHEQUE_DUPLICATE');
    await call('cheques/' + second.id + '/sign', ben, act(second.id, 1));
    await call('cheques/' + second.id + '/deliver', porn, act(second.id, 2, { ...delivery, evidence: await proof(p2, 'CHEQUE_COPY', 'DELIVERY_PROOF') }));
    await call('cheques/' + second.id + '/clear', porn, act(second.id, 3, { date: '2026-01-05', evidence: await proof(p2, 'BANK_CLEARANCE', 'RECIPIENT_RECEIPT') }), 422);
    assert.equal((await call('cheques/' + second.id + '/clear', porn, act(second.id, 3, { date: '2026-01-09', evidence: await proof(p2, 'BANK_CLEARANCE', 'RECIPIENT_RECEIPT') }))).state, 'CLEARED');
    await call('cheques/' + second.id + '/return', porn, act(second.id, 4, { reason: 'late', evidence: await proof(p2, 'RETURN_EVIDENCE') }), 409);
    await call('payments/' + p2 + '/cancel', nancy, { actionKey: randomUUID(), reason: 'Synthetic' }, 409);

    // Competing preparation and Payment cancellation: exactly one succeeds.
    for (let i = 0; i < 4; i++) {
      const target = i ? await payment() : p3;
      const [prepared, cancelled] = await Promise.all([
        fetch(base + '/finance/payments/' + target + '/cheques', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + porn.issued.sessionToken, 'x-csrf-token': porn.issued.csrfToken }, body: JSON.stringify(details()) }),
        payments.cancel({ auth: nancy.auth }, target, randomUUID(), 'Synthetic race').then(() => true, () => false)]);
      assert.notEqual(prepared.status === 201, cancelled);
      assert.equal(await db.paymentCheque.count({ where: { paymentId: target } }), cancelled ? 0 : 1);
      if (!cancelled) {
        const row = (await prepared.json() as any).data;
        await call('cheques/' + row.id + '/cancel', porn, act(row.id, 1, { reason: 'Spoiled', evidence: await proof(target, 'CANCELLATION_EVIDENCE') }));
      }
      assert.equal((await db.payment.findUniqueOrThrow({ where: { id: target } })).state, 'CANCELLED');
    }

    // Direct writes cannot rewrite history, skip a step or leave a payable paid.
    await assert.rejects(db.paymentCheque.update({ where: { id: second.id }, data: { amount: '1.00' } }), /PAYMENT_CHEQUE_TRANSITION_INVALID/);
    await assert.rejects(db.paymentCheque.delete({ where: { id: second.id } }), /PAYMENT_CHEQUE_HISTORY_IMMUTABLE/);
    await assert.rejects(db.paymentChequeEvent.updateMany({ where: { chequeId: second.id }, data: { note: 'x' } }), /PAYMENT_CHEQUE_HISTORY_IMMUTABLE/);
    const p4 = await payment(), third = await call('payments/' + p4 + '/cheques', porn, details());
    await assert.rejects(db.paymentCheque.update({ where: { id: third.id }, data: { state: 'CANCELLED', version: 2, closeReason: 'x' } }), /PAYMENT_CHEQUE_INCOMPLETE/);
    assert.equal((await call('projects/' + a.id + '/cheques', ben)).items.length, await db.paymentCheque.count({ where: { projectId: a.id } }));
    await call('projects/' + a.id + '/cheques', outsider, undefined, 403);
    assert.equal(await othersHolding(), heldBefore);
    console.log('ACC04_CHEQUE_LIFECYCLE_NATIVE_PASS');
  } finally { await app.close(); }
});
