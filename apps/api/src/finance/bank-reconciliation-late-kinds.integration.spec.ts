import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';
import { chequeToday } from './payment-cheque-contract';

// Owner decision D21 (#590 F6-02). Payments, reimbursements, salaries and other income found late are covered in
// their own specs; main-fund cash and borrowed money are the other two kinds a checked month can be explained with.
test('main-fund cash and borrowed money found late are linked to a checked month, once, and keep their history', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService), tag = randomUUID().slice(0, 8).toUpperCase(), key = () => randomUUID();
    const companyId = (await db.company.create({ data: { companyCode: 'BL' + tag, companyName: 'Synthetic late matching company' } })).id;
    const actor = async (label: string, codes: string[]) => {
      const employee = await db.employee.create({ data: { companyId, employeeCode: label, employeeName: label } });
      const user = await db.user.create({ data: { companyId, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId, roleCode: 'SYN_' + label, roleName: label } }), permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      assert.equal(permissions.length, codes.length);
      await db.rolePermission.createMany({ data: permissions.map(row => ({ roleId: role.id, permissionId: row.id })) });
      await db.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
      return { user, issued: await sessions.create(user) };
    };
    const bank = 'finance.bank_reconciliation.', loan = 'finance.borrowing.', cash = 'finance.petty_cash.', docs = ['documents.document.view', 'documents.document.upload'], reader = ['finance.payment.view', 'projects.access_all', bank + 'view'];
    const office = await actor('OFFICE', [...reader, bank + 'prepare', loan + 'view', loan + 'prepare', loan + 'approve', loan + 'receive', ...docs, cash + 'view', cash + 'request', cash + 'approve', cash + 'view_central']);
    const boss = await actor('BOSS', [...reader, bank + 'check', loan + 'view', loan + 'approve', ...docs]);
    type Actor = typeof office;
    const head = (who: Actor) => ({ cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken });
    const call = async (path: string, who: Actor, body?: unknown, expected: number | string = body === undefined ? 200 : 201) => {
      const response = await fetch(base + '/finance/' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...head(who) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json() as any;
      assert.equal(typeof expected === 'string' ? result.code : response.status, expected, path + ' ' + JSON.stringify(result).slice(0, 400));
      return result.data ?? result;
    };

    // January is checked with two lines the company could only explain at the time.
    let month = await call('bank-reconciliations', office, { requestKey: key(), month: '2026-01', bankName: 'Synthetic Bank', accountNumber: '9988776655', openingBalance: '0.00', closingBalance: '100.00' });
    const move = async (action: string, who: Actor, extra = {}) => month = await call('bank-reconciliations/' + month.id + '/' + action, who, { requestKey: key(), expectedVersion: month.version, ...extra });
    await move('save', office, { openingBalance: '0.00', closingBalance: '100.00', lines: [
      { date: '2026-01-20', direction: 'OUTBOUND', amount: '500.00', paymentIds: [], explanation: 'Cash drawn, not yet recorded' },
      { date: '2026-01-28', direction: 'INBOUND', amount: '600.00', paymentIds: [], explanation: 'Money received, not yet recorded' }] });
    await move('submit', office); await move('check', boss);
    assert.deepEqual([month.state, month.latePayments], ['CHECKED', []]);

    // Both are recorded afterwards, dated in February.
    const fund = await call('petty-cash/funds', office, { requestKey: key(), kind: 'MAIN', custodianUserId: office.user.id });
    const ask = (kind: string, amount: string) => call('petty-cash/funds/' + fund.id + '/requests', office, { requestKey: key(), kind, amount, description: 'Synthetic ' + kind });
    const act = (row: { id: string; version: number }, action: string, extra = {}) => call('petty-cash/requests/' + row.id + '/' + action, office, { requestKey: key(), expectedVersion: row.version, ...extra });
    await act(await ask('LIMIT', '1000.00'), 'approve');
    await act(await act(await ask('TOP_UP', '500.00'), 'approve'), 'receive', { date: chequeToday() });
    const type = await db.documentType.create({ data: { companyId, documentTypeCode: 'L' + tag, documentTypeName: 'Synthetic evidence' } });
    let serial = 0;
    const proof = async (kind: string) => {
      const form = new FormData(); form.append('documentTypeId', type.id); form.append('file', new Blob(['%PDF-1.4\nlate ' + tag + ' ' + ++serial + '\n%%EOF'], { type: 'application/pdf' }), 'paper-' + serial + '.pdf');
      const response = await fetch(base + '/finance/borrowings/files', { method: 'POST', headers: head(office), body: form }), result = await response.json() as any;
      assert.equal(response.status, 201, JSON.stringify(result));
      return { kind, documentId: result.data.id as string };
    };
    let borrowing = await call('borrowings', office, { requestKey: key(), lenderKind: 'DIRECTOR', lenderName: 'Synthetic lender name', agreementReference: 'LATE-1', agreedOn: '2026-01-02', purpose: 'Working capital', principal: '600.00', interestBearing: false, interestTerms: null, evidence: [await proof('AGREEMENT')] });
    const loanStep = async (action: string, who: Actor, extra = {}) => borrowing = await call('borrowings/' + borrowing.id + '/' + action, who, { requestKey: key(), expectedVersion: borrowing.version, ...extra });
    await loanStep('approve', boss);
    await loanStep('receive', office, { amount: '600.00', method: 'TRANSFER', date: '2026-02-03', reference: 'IN-LATE', evidence: [await proof('TRANSFER_SLIP')] });
    const receiptId = borrowing.receipts[0].id;
    await loanStep('confirm', boss, { receiptId });

    const offered = (await call('bank-reconciliations/' + month.id, office)).latePayments;
    assert.deepEqual(offered.map((row: any) => [row.paymentNumber, row.paymentDirection, row.amount]), [['Borrowing', 'INBOUND', '600'], ['Petty cash', 'OUTBOUND', '500']]);
    const [money, drawn] = offered.map((row: any) => row.id as string);
    const link = (paymentId: string, lineNumber: number, who = office, expected: number | string = 201) => call('bank-reconciliations/' + month.id + '/late-payments', who, { requestKey: key(), paymentId, lineNumber, note: 'Recorded in February' }, expected);
    await link(money!, 1, office, 'BANK_LATE_PAYMENT_INVALID');
    await link(drawn!, 1, boss, 403);
    // Two links of one source at once keep one.
    const twins = await Promise.all([0, 1].map(() => fetch(base + '/finance/bank-reconciliations/' + month.id + '/late-payments', { method: 'POST', headers: { 'content-type': 'application/json', ...head(office) }, body: JSON.stringify({ requestKey: key(), paymentId: drawn, lineNumber: 1, note: 'Recorded in February' }) })));
    assert.ok(twins.every(x => [201, 409].includes(x.status)), twins.map(x => x.status).join());
    assert.equal(await db.bankLateItem.count({ where: { sourceId: drawn! } }), 1);
    await link(money!, 2);
    const linked = await call('bank-reconciliations/' + month.id, office);
    assert.deepEqual([linked.state, linked.version, linked.latePayments, linked.lines.map((x: any) => x.latePayments.map((y: any) => [y.payment.id, y.payment.state]))],
      ['CHECKED', month.version, [], [[[drawn, 'APPROVED']], [[money, 'APPROVED']]]]);
    // A later month cannot claim the same money again, and the link is history.
    const march = await call('bank-reconciliations', office, { requestKey: key(), month: '2026-03', bankName: 'Synthetic Bank', accountNumber: '9988776655', openingBalance: '100.00', closingBalance: '100.00' });
    assert.deepEqual(march.payments, []);
    await assert.rejects(db.bankLateItem.deleteMany({ where: { sourceId: money! } }), /BANK_RECONCILIATION_HISTORY_IMMUTABLE/);
    await assert.rejects(db.bankLateItem.updateMany({ where: { sourceId: money! }, data: { note: 'changed' } }), /BANK_RECONCILIATION_HISTORY_IMMUTABLE/);
    // Money that goes back later shows as no longer counting; what was written in January is unchanged.
    await loanStep('return', office, { receiptId, reason: 'Transfer reversed', evidence: [await proof('RETURN_PROOF')] });
    const after = await call('bank-reconciliations/' + month.id, office);
    assert.deepEqual([after.state, after.lines[1].latePayments.map((y: any) => [y.payment.state, y.payment.amount])], ['CHECKED', [['FAILED', '600']]]);
    console.log('BANK_LATE_KINDS_NATIVE_PASS');
  } finally { await app.close(); }
});
