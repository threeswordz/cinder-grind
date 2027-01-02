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

test('ACC12 one bank account month is prepared, checked by someone else and kept', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService);
    const finance = app.get(FinanceService), payments = app.get(PaymentService), tag = randomUUID().slice(0, 8).toUpperCase();
    const company = await db.company.create({ data: { companyCode: 'BNK' + tag, companyName: 'Synthetic bank company' } });
    // Other tests may share this database, so compare rather than expect none. The release contract proves the upgrade grants nothing.
    const othersHolding = () => db.rolePermission.count({ where: { permission: { permissionCode: { startsWith: 'finance.bank_reconciliation.' } }, role: { companyId: { not: company.id } } } }), heldBefore = await othersHolding();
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
    const pay = 'finance.payment.', view = [pay + 'view', 'finance.bank_reconciliation.view'];
    const porn = await actor('PREPARER', [...view, 'finance.bank_reconciliation.prepare', 'finance.bank_reconciliation.check', 'projects.access_all', pay + 'cancel', pay + 'create', pay + 'edit', pay + 'submit',
      'finance.supplier_invoice.view', 'finance.supplier_invoice.create', 'finance.supplier_invoice.submit', 'finance.ap.view'], a.id);
    const ben = await actor('SIGNER', [...view, 'finance.bank_reconciliation.prepare'], a.id);
    const nancy = await actor('APPROVER', [...view, 'finance.bank_reconciliation.check', 'projects.access_all', pay + 'approve', pay + 'cancel', 'finance.supplier_invoice.view', 'finance.supplier_invoice.approve', 'finance.ap.view'], a.id);
    const outsider = await actor('OUTSIDER', [...view, 'finance.bank_reconciliation.prepare', 'projects.access_all'], b.id);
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
    // Approved supplier payments; one fails later and is replaced.
    const paid = async (amount: string, date: string) => {
      const row = await payments.createAllocated({ auth: porn.auth }, a.id, { direction: 'OUTBOUND', supplierId: supplier.id, paymentDate: new Date(date), amount: new Prisma.Decimal(amount),
        paymentMethod: 'Bank transfer', createKey: randomUUID() }, { targetType: 'SUPPLIER_INVOICE', targetId: await bill(amount) });
      await payments.submit({ auth: porn.auth }, row.id, paymentFlow, randomUUID());
      await payments.approve({ auth: nancy.auth }, row.id, randomUUID(), 'Synthetic');
      return row.id;
    };
    const p1 = await paid('100.00', '2026-01-05'), p2 = await paid('40.00', '2026-01-10'), p3 = await paid('60.00', '2026-01-10'), p5 = await paid('40.00', '2026-01-12'), p4 = await paid('25.00', '2026-01-31'), late = await paid('7.00', '2026-02-02');
    type Month = { id: string; version: number; [key: string]: any };
    const root = 'bank-reconciliations', begin = (month: string, openingBalance = '1000.00', closingBalance = '780.00', accountNumber = '123-4-56789-0') =>
      ({ requestKey: randomUUID(), bankName: 'Synthetic Bank', accountNumber, month, openingBalance, closingBalance });
    const step = (row: Month, action: string, who: Actor, extra = {}, status?: number): Promise<Month> => call(root + '/' + row.id + '/' + action, who, { requestKey: randomUUID(), expectedVersion: row.version, ...extra }, status);
    const line = (date: string, direction: string, amount: string, extra = {}) => ({ date, direction, amount, reference: null, description: null, explanation: null, paymentIds: [], ...extra });

    // Only a whole-company preparer can start one record per account and month.
    const first = begin('2026-01');
    await call(root, null, first, 401);
    await call(root, ben, first, 403);
    await call(root, nancy, first, 403);
    await call(root, porn, { ...first, month: '2026-13' }, 422);
    await call(root, porn, begin('2099-01'), 422);
    let jan = await call(root, porn, first) as Month;
    assert.equal((await call(root, porn, first)).id, jan.id);
    await call(root, porn, { ...first, closingBalance: '1.00' }, 409);
    await call(root, porn, begin('2026-01'), 409);
    assert.deepEqual([jan.accountNumber, jan.state, jan.payments.map((p: any) => p.id).sort()], ['1234567890', 'DRAFT', [p1, p2, p3, p4, p5].sort()]);

    // Matching: suggestions need a person, totals must be exact and foreign or later payments are refused.
    const statement = (lines: unknown[], closingBalance = '780.00') => ({ openingBalance: '1000.00', closingBalance, lines });
    const fee = line('2026-01-31', 'OUTBOUND', '20.00', { description: 'FEE' });
    jan = await step(jan, 'save', porn, statement([line('2026-01-06', 'OUTBOUND', '100.00'), line('2026-01-11', 'OUTBOUND', '100.00'), fee]));
    assert.deepEqual([jan.suggestions, jan.unresolvedLines, Number(jan.difference)], [[], [1, 2, 3], 0]);
    await step(jan, 'submit', porn, {}, 409);
    await step(jan, 'save', porn, statement([line('2026-02-01', 'OUTBOUND', '1.00')]), 422);
    await step(jan, 'save', porn, statement([line('2026-01-06', 'INBOUND', '100.00', { paymentIds: [p1] })]), 422);
    await step(jan, 'save', porn, statement([line('2026-01-06', 'OUTBOUND', '7.00', { paymentIds: [late] })]), 422);
    await step(jan, 'save', porn, statement([line('2026-01-06', 'OUTBOUND', '100.00', { paymentIds: [p1] }), line('2026-01-07', 'OUTBOUND', '100.00', { paymentIds: [p1] })]), 422);
    await step(jan, 'save', porn, statement([line('2026-01-06', 'OUTBOUND', '100.00', { paymentIds: [p1], explanation: 'both' })]), 422);
    jan = await step(jan, 'save', porn, statement([line('2026-01-06', 'OUTBOUND', '100.00'), line('2026-01-11', 'OUTBOUND', '60.00'), fee]));
    assert.deepEqual(jan.suggestions, [{ lineNumber: 1, paymentId: p1 }, { lineNumber: 2, paymentId: p3 }]);
    const good = (reason = 'Bank fee') => [line('2026-01-06', 'OUTBOUND', '100.00', { paymentIds: [p1] }), line('2026-01-11', 'OUTBOUND', '100.00', { paymentIds: [p2, p3], reference: 'REF-1' }), { ...fee, explanation: reason }];
    jan = await step(jan, 'save', porn, statement(good(), '779.00'));
    assert.equal((await step(jan, 'submit', porn, {}, 409)).code, 'BANK_RECONCILIATION_UNBALANCED');
    const save = { requestKey: randomUUID(), expectedVersion: jan.version, ...statement(good()) };
    jan = await call(root + '/' + jan.id + '/save', porn, save);
    assert.equal((await call(root + '/' + jan.id + '/save', porn, save)).version, jan.version);
    await call(root + '/' + jan.id + '/save', porn, { ...save, closingBalance: '1.00' }, 409);
    await step({ ...jan, version: 1 }, 'submit', porn, {}, 409);

    // Another person checks. A preparer with the check permission still cannot.
    await step(jan, 'check', nancy, {}, 409);
    jan = await step(jan, 'submit', porn);
    assert.deepEqual([jan.state, jan.outstanding.map((p: any) => p.id), jan.payments], ['SUBMITTED', [p4, p5], []]);
    assert.equal((await step(jan, 'check', porn, {}, 403)).code, 'BANK_RECONCILIATION_SELF_CHECK');
    await step(jan, 'save', porn, statement(good()), 409);
    await step(jan, 'return', nancy, {}, 422);
    jan = await step(jan, 'return', nancy, { reason: 'Explain the fee' });
    jan = await step(await step(jan, 'save', porn, statement(good('Monthly transfer fee'))), 'submit', porn);

    // A matched payment that failed after submission stops the check.
    await payments.cancel({ auth: nancy.auth }, p2, randomUUID(), 'Transfer failed');
    assert.equal((await step(jan, 'check', nancy, {}, 409)).code, 'BANK_RECONCILIATION_UNRESOLVED');
    await assert.rejects(db.$transaction(async tx => {
      await tx.bankReconciliationEvent.create({ data: { companyId: company.id, reconciliationId: jan.id, version: jan.version + 1, actorUserId: nancy.user.id, requestKey: randomUUID(), bodyDigest: 'x', action: 'CHECK', state: 'CHECKED', snapshot: {} } });
      await tx.bankReconciliation.update({ where: { id: jan.id }, data: { state: 'CHECKED', version: jan.version + 1, checkedByUserId: nancy.user.id, checkedAt: new Date() } });
    }), /BANK_RECONCILIATION_INCOMPLETE/);
    jan = await step(jan, 'return', nancy, { reason: 'One transfer failed' });
    jan = await step(jan, 'save', porn, statement([line('2026-01-06', 'OUTBOUND', '100.00', { paymentIds: [p1] }), line('2026-01-11', 'OUTBOUND', '100.00', { paymentIds: [p3, p5] }), { ...fee, explanation: 'Bank fee' }]));
    jan = await step(jan, 'submit', porn);

    // February waits for January, then continues from its closing balance.
    let feb = await call(root, porn, begin('2026-02', '781.00', '749.00')) as Month;
    const febLines = [line('2026-02-02', 'OUTBOUND', '25.00', { paymentIds: [p4] }), line('2026-02-03', 'OUTBOUND', '7.00', { paymentIds: [late] })];
    feb = await step(feb, 'save', porn, { openingBalance: '781.00', closingBalance: '749.00', lines: febLines });
    assert.equal((await step(feb, 'submit', porn, {}, 409)).code, 'BANK_RECONCILIATION_PRIOR_MONTH');
    const race = await Promise.all([0, 1].map(() => fetch(base + '/finance/' + root + '/' + jan.id + '/check', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + nancy.issued.sessionToken,
      'x-csrf-token': nancy.issued.csrfToken }, body: JSON.stringify({ requestKey: randomUUID(), expectedVersion: jan.version }) })));
    assert.equal(race.filter(r => r.status === 201).length, 1);
    jan = await call(root + '/' + jan.id, nancy);
    assert.deepEqual([jan.state, jan.checkedBy.id, jan.events.at(-1).action], ['CHECKED', nancy.user.id, 'CHECK']);
    await step(jan, 'return', nancy, { reason: 'x' }, 409);
    await step(feb, 'submit', porn, {}, 409);
    feb = await step(feb, 'save', porn, { openingBalance: '780.00', closingBalance: '748.00', lines: febLines });

    // A payment appears on one statement only; a cancelled draft releases it.
    const other = await call(root, outsider, begin('2026-02', '0.00', '-7.00', '9999999999')) as Month;
    await step(other, 'save', outsider, { openingBalance: '0.00', closingBalance: '-7.00', lines: [line('2026-02-03', 'OUTBOUND', '7.00', { paymentIds: [late] })] }, 409);
    await step(feb, 'cancel', porn, { reason: 'Wrong account' });
    await step(other, 'save', outsider, { openingBalance: '0.00', closingBalance: '-7.00', lines: [line('2026-02-03', 'OUTBOUND', '7.00', { paymentIds: [late] })] });
    const list = await call(root, nancy);
    assert.deepEqual([list.reconciliations.length, list.due.map((d: any) => [d.accountNumber, d.month, d.dueOn])], [2, [['9999999999', '2026-03', '2026-04-01'], ['1234567890', '2026-02', '2026-03-01']]]);

    // A reimbursement transfer is matched like a payment. A failed transfer stops the check; paying again is a new item.
    const claim = await db.$transaction(async tx => {
      const row = await tx.employeeReimbursement.create({ data: { companyId: company.id, projectId: a.id, claimantUserId: ben.user.id, amount: '30.00', spentOn: new Date('2026-01-02'), description: 'Synthetic', advanceReason: 'Synthetic', receiptChecksum: 'c'.repeat(64), needsReview: false } });
      await tx.employeeReimbursementEvent.create({ data: { companyId: company.id, projectId: a.id, reimbursementId: row.id, version: 1, actorUserId: ben.user.id, requestKey: randomUUID(), bodyDigest: 'x', action: 'SUBMIT', state: 'SUBMITTED', evidence: [] } });
      return row;
    });
    const move = (version: number, action: string, state: string, data: Prisma.EmployeeReimbursementUncheckedUpdateInput) => db.$transaction(async tx => {
      await tx.employeeReimbursement.update({ where: { id: claim.id }, data: { ...data, state, version } });
      return (await tx.employeeReimbursementEvent.create({ data: { companyId: company.id, projectId: a.id, reimbursementId: claim.id, version, actorUserId: nancy.user.id, requestKey: randomUUID(), bodyDigest: 'x', action, state, evidence: [] } })).id;
    });
    const sentOn = { paymentMethod: 'TRANSFER', paidOn: new Date('2026-01-08'), paymentReference: 'SYN' };
    await move(2, 'APPROVE', 'APPROVED', { approvedByUserId: nancy.user.id });
    const paidOnce = await move(3, 'PAY', 'PAID', sentOn);
    let staff = await call(root, porn, begin('2026-01', '0.00', '-30.00', '8888888888')) as Month;
    assert.equal(staff.payments.find((x: any) => x.id === paidOnce).paymentNumber, 'Reimbursement');
    const staffLine = (id: string, direction = 'OUTBOUND', amount = '30.00') => ({ openingBalance: '0.00', closingBalance: '-30.00', lines: [line('2026-01-09', direction, amount, { paymentIds: [id] })] });
    await step(staff, 'save', porn, staffLine(paidOnce, 'INBOUND'), 422);
    staff = await step(staff, 'save', porn, { ...staffLine(paidOnce), lines: [line('2026-01-09', 'OUTBOUND', '30.00')] });
    assert.deepEqual(staff.suggestions, [{ lineNumber: 1, paymentId: paidOnce }]);
    staff = await step(await step(staff, 'save', porn, staffLine(paidOnce)), 'submit', porn);
    await move(4, 'FAIL', 'APPROVED', { paymentMethod: null, paidOn: null, paymentReference: null });
    assert.equal((await step(staff, 'check', nancy, {}, 409)).code, 'BANK_RECONCILIATION_UNRESOLVED');
    await assert.rejects(db.$transaction(async tx => {
      await tx.bankReconciliationEvent.create({ data: { companyId: company.id, reconciliationId: staff.id, version: staff.version + 1, actorUserId: nancy.user.id, requestKey: randomUUID(), bodyDigest: 'x', action: 'CHECK', state: 'CHECKED', snapshot: {} } });
      await tx.bankReconciliation.update({ where: { id: staff.id }, data: { state: 'CHECKED', version: staff.version + 1, checkedByUserId: nancy.user.id, checkedAt: new Date() } });
    }), /BANK_RECONCILIATION_INCOMPLETE/);
    staff = await step(staff, 'return', nancy, { reason: 'Transfer failed' });
    const paidAgain = await move(5, 'PAY', 'PAID', sentOn);
    await step(staff, 'save', porn, staffLine(paidOnce), 422);
    staff = await step(await step(staff, 'save', porn, staffLine(paidAgain)), 'submit', porn);
    staff = await step(staff, 'check', nancy);
    assert.equal(staff.state, 'CHECKED');
    await assert.rejects(db.bankStatementReimbursement.deleteMany({ where: { reconciliationId: staff.id } }), /BANK_STATEMENT_LOCKED/);

    // A payment found late is dated in the later month and linked, with a note, to the explained line of the checked month.
    const found = await paid('15.00', '2026-02-20'), tooBig = await paid('6.00', '2026-02-21');
    const link = (paymentId: string, lineNumber: number, who = porn, status?: number) => call(root + '/' + jan.id + '/late-payments', who, { paymentId, lineNumber, note: 'Paid in January, found in February' }, status);
    const shown = await call(root + '/' + jan.id, porn);
    assert.deepEqual([shown.latePayments.map((x: any) => x.id), (await call(root + '/' + jan.id, nancy)).latePayments], [[found, tooBig], []]);
    await link(found, 3, nancy, 403); await link(found, 1, porn, 409); await link(p4, 3, porn, 409);
    let linked = await link(found, 3); linked = await link(found, 3);
    assert.deepEqual([linked.state, linked.version, linked.lines[2].latePayments.map((x: any) => [x.payment.id, x.linkedBy.id])], ['CHECKED', jan.version, [[found, porn.user.id]]]);
    await link(tooBig, 3, porn, 409);
    const forged = { paymentId: tooBig, companyId: company.id, reconciliationId: jan.id, lineNumber: 3, note: 'x', linkedByUserId: porn.user.id };
    await assert.rejects(db.bankLatePayment.create({ data: forged }), /BANK_LATE_PAYMENT_INVALID/);
    await assert.rejects(db.bankLatePayment.deleteMany({ where: { paymentId: found } }), /BANK_RECONCILIATION_HISTORY_IMMUTABLE/);
    // It no longer waits for another statement and cannot be matched twice.
    const mar = await call(root, porn, begin('2026-03', '0.00', '-15.00', '7777777777')) as Month;
    assert.deepEqual([mar.payments.some((x: any) => x.id === found), mar.payments.some((x: any) => x.id === tooBig)], [false, true]);
    await assert.rejects(db.$transaction(async tx => {
      await tx.bankStatementLine.create({ data: { companyId: company.id, reconciliationId: mar.id, lineNumber: 1, occurredOn: new Date('2026-03-01'), direction: 'OUTBOUND', amount: '15.00' } });
      await tx.bankStatementMatch.create({ data: { paymentId: found, companyId: company.id, projectId: a.id, reconciliationId: mar.id, lineNumber: 1 } });
    }), /BANK_STATEMENT_MATCH_INVALID/);

    // Direct writes cannot change a checked month or its history.
    await assert.rejects(db.bankStatementLine.deleteMany({ where: { reconciliationId: jan.id } }), /BANK_STATEMENT_LOCKED/);
    await assert.rejects(db.bankStatementMatch.deleteMany({ where: { reconciliationId: jan.id } }), /BANK_STATEMENT_LOCKED/);
    await assert.rejects(db.bankReconciliation.update({ where: { id: jan.id }, data: { state: 'DRAFT', version: jan.version + 1, checkedByUserId: null, checkedAt: null } }), /BANK_RECONCILIATION_TRANSITION_INVALID/);
    await assert.rejects(db.bankReconciliation.update({ where: { id: other.id }, data: { version: other.version + 2 } }), /BANK_RECONCILIATION_INCOMPLETE/);
    await assert.rejects(db.bankReconciliationEvent.deleteMany({ where: { reconciliationId: jan.id } }), /BANK_RECONCILIATION_HISTORY_IMMUTABLE/);
    // F6-02: a reimbursement transfer found late is linked the same way.
    const second = await db.$transaction(async tx => {
      const row = await tx.employeeReimbursement.create({ data: { companyId: company.id, projectId: a.id, claimantUserId: ben.user.id, amount: '4.00', spentOn: new Date('2026-02-02'), description: 'Synthetic', advanceReason: 'Synthetic', receiptChecksum: 'd'.repeat(64), needsReview: false } });
      await tx.employeeReimbursementEvent.create({ data: { companyId: company.id, projectId: a.id, reimbursementId: row.id, version: 1, actorUserId: ben.user.id, requestKey: randomUUID(), bodyDigest: 'x', action: 'SUBMIT', state: 'SUBMITTED', evidence: [] } });
      return row;
    });
    const moveSecond = (version: number, action: string, state: string, data: Prisma.EmployeeReimbursementUncheckedUpdateInput) => db.$transaction(async tx => {
      await tx.employeeReimbursement.update({ where: { id: second.id }, data: { ...data, state, version } });
      return (await tx.employeeReimbursementEvent.create({ data: { companyId: company.id, projectId: a.id, reimbursementId: second.id, version, actorUserId: nancy.user.id, requestKey: randomUUID(), bodyDigest: 'x', action, state, evidence: [] } })).id;
    });
    await moveSecond(2, 'APPROVE', 'APPROVED', { approvedByUserId: nancy.user.id });
    const lateTransfer = await moveSecond(3, 'PAY', 'PAID', { ...sentOn, paidOn: new Date('2026-02-22') });
    assert.ok((await call(root + '/' + jan.id, porn)).latePayments.some((x: any) => x.id === lateTransfer));
    const both = await link(lateTransfer, 3);
    assert.deepEqual(both.lines[2].latePayments.map((x: any) => x.payment.id), [found, lateTransfer]);
    assert.equal((await call(root + '/' + mar.id, porn)).payments.some((x: any) => x.id === lateTransfer), false);
    await step(mar, 'save', porn, { openingBalance: '0.00', closingBalance: '-15.00', lines: [line('2026-03-01', 'OUTBOUND', '4.00', { paymentIds: [lateTransfer] })] }, 409);

    // F6-01: a matched payment cancelled after the check leaves the checked month as it was.
    await payments.cancel({ auth: nancy.auth }, p3, randomUUID(), 'Returned by the bank later');
    const stands = await call(root + '/' + jan.id, porn);
    assert.deepEqual([stands.unresolvedLines, stands.lines[1].matches.filter((m: any) => m.payment.id === p3).map((m: any) => [m.payment.state, m.payment.changedSinceCheck])], [[], [['APPROVED', true]]]);

    // F6-04: a draft match and a late link for one payment cannot both commit, at any isolation level.
    const contested = await paid('1.00', '2026-02-25');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), pause = () => new Promise(resolve => setTimeout(resolve, 400));
    const matching = db.$transaction(async tx => {
      await tx.bankStatementLine.create({ data: { companyId: company.id, reconciliationId: mar.id, lineNumber: 1, occurredOn: new Date('2026-03-01'), direction: 'OUTBOUND', amount: '1.00' } });
      await tx.bankStatementMatch.create({ data: { paymentId: contested, companyId: company.id, projectId: a.id, reconciliationId: mar.id, lineNumber: 1 } });
      await gate;
    }, { timeout: 20_000 });
    await pause();
    const linking = db.bankLatePayment.create({ data: { paymentId: contested, companyId: company.id, reconciliationId: jan.id, lineNumber: 3, note: 'x', linkedByUserId: porn.user.id } }).then(row => row);
    const outcome = Promise.allSettled([matching, linking]);
    await pause(); release();
    assert.deepEqual((await outcome).map(r => r.status), ['fulfilled', 'rejected']);
    assert.equal(await othersHolding(), heldBefore);
    console.log('BANK_RECONCILIATION_NATIVE_PASS');
  } finally { await app.close(); }
});
