import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { OperationalAccountingHeldModule } from '../accounting/operational-accounting-held.module';
import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';

test('ACC15.1 income outside the contract is approved by someone else, proved, matched to the bank and offered to the ledger', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false }), held = await NestFactory.create(OperationalAccountingHeldModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1'); await held.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), ledger = await held.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService), tag = randomUUID().slice(0, 8).toUpperCase(), key = () => randomUUID();
    const company = await db.company.create({ data: { companyCode: 'INC' + tag, companyName: 'Synthetic income company' } });
    const othersHolding = () => db.rolePermission.count({ where: { permission: { permissionCode: { startsWith: 'finance.other_income.' } }, role: { companyId: { not: company.id } } } }), heldBefore = await othersHolding();
    const customer = await db.customer.create({ data: { companyId: company.id, customerCode: 'C' + tag, customerName: 'Synthetic customer' } });
    const project = (code: string) => db.project.create({ data: { companyId: company.id, customerId: customer.id, projectCode: code + tag, projectName: 'Synthetic project', contractValue: '1000.00', plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2026-12-31') } });
    const a = await project('A'), b = await project('B');
    const actor = async (label: string, codes: string[], projectId: string) => {
      const employee = await db.employee.create({ data: { companyId: company.id, employeeCode: label, employeeName: label } });
      const user = await db.user.create({ data: { companyId: company.id, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId: company.id, roleCode: 'SYN_' + label, roleName: label } }), permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      assert.equal(permissions.length, codes.length);
      await db.rolePermission.createMany({ data: permissions.map(row => ({ roleId: role.id, permissionId: row.id })) });
      await db.userRole.create({ data: { companyId: company.id, userId: user.id, roleId: role.id } });
      await db.projectMember.create({ data: { projectId, employeeId: employee.id, projectRole: label } });
      return { user, role, issued: await sessions.create(user) };
    };
    const p = 'finance.other_income.', every = [p + 'view', p + 'prepare', p + 'approve', p + 'receive'], bank = 'finance.bank_reconciliation.', entries = 'accounting.entry.';
    const file = ['finance.supplier_invoice.view', 'finance.client_invoice.view', 'finance.payment.view', bank + 'view', 'documents.document.view', 'projects.access_all'];
    const clerk = await actor('CLERK', ['documents.document.view', ...every], a.id), boss = await actor('BOSS', ['documents.document.view', ...every], a.id), viewer = await actor('VIEWER', [p + 'view'], a.id), outsider = await actor('OUTSIDER', every, b.id), stranger = await actor('STRANGER', ['finance.payment.view'], a.id);
    const office = await actor('OFFICE', [...file, p + 'view', bank + 'prepare', entries + 'view', entries + 'prepare'], a.id), checker = await actor('CHECKER', [...file, bank + 'check', entries + 'view', entries + 'approve'], a.id);
    type Actor = typeof clerk;
    const send = async (url: string, who: Actor | null, body: unknown, expected: number | string, headers = {}) => {
      const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(who ? { cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken } : {}), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), result = await response.json() as any;
      assert.equal(typeof expected === 'string' ? result.code : response.status, expected, url.replace(/^.*?\d\//, '') + ' ' + JSON.stringify(result).slice(0, 400));
      return result.data ?? result;
    };
    const call = (path: string, who: Actor | null, body?: unknown, expected: number | string = body === undefined ? 200 : 201, headers = {}) => send(base + '/finance/' + path, who, body, expected, headers);
    const entry = (path: string, who: Actor, body?: unknown, expected: number | string = body === undefined || path.endsWith('decision') ? 200 : 201) => send(ledger + '/accounting/entries/' + path, who, body, expected);
    const type = await db.documentType.create({ data: { companyId: company.id, documentTypeCode: 'D' + tag, documentTypeName: 'Synthetic evidence' } });
    const paper = async (projectId = a.id) => (await db.document.create({ data: { companyId: company.id, documentTypeId: type.id, fileName: 'evidence.pdf', storageProvider: 'LOCAL', storageKey: key(), mimeType: 'application/pdf', fileSizeBytes: 1, uploadedByUserId: clerk.user.id, checksum: randomUUID().replaceAll('-', '').repeat(2),
      links: { create: { entityType: 'PROJECT', entityId: projectId, linkedByUserId: clerk.user.id } } } })).id;
    const proof = (...kinds: string[]) => Promise.all(kinds.map(async kind => ({ kind, documentId: await paper() })));
    const path = 'projects/' + a.id + '/other-income';
    const form = async (extra = {}) => ({ requestKey: key(), kind: 'SCRAP', payerName: 'Synthetic buyer', description: 'Steel offcuts', amount: '1000.00', agreedOn: '2026-01-02', evidence: await proof('AGREEMENT'), ...extra });
    const step = (row: any, action: string, who: Actor, extra = {}, expected?: number | string) => call('other-income/' + row.id + '/' + action, who, { requestKey: key(), expectedVersion: row.version, ...extra }, expected);
    const transfer = async (extra = {}) => ({ method: 'TRANSFER', date: '2026-01-10', reference: 'IN-1', withheld: '30.00', evidence: await proof('TRANSFER_SLIP'), ...extra });
    const approved = async (extra = {}) => step(await call(path, clerk, await form(extra)), 'approve', boss);

    // Access, papers and safe retries.
    const first = await form();
    await call(path, null, first, 401); await call(path, stranger, first, 403); await call(path, viewer, first, 403); await call(path, outsider, first, 403); await call(path, clerk, first, 403, { 'x-csrf-token': 'wrong' });
    await call(path, outsider, undefined, 403); assert.deepEqual((await call('other-income/projects', outsider)).map((row: any) => row.id), [b.id]);
    for (const bad of [{ kind: 'LOAN' }, { evidence: [] }, { evidence: [{ kind: 'AGREEMENT', documentId: await paper(b.id) }] }, { rentalFrom: '2026-01-01' }, { kind: 'RENTAL' }]) await call(path, clerk, { ...first, ...bad }, 422);
    const mixed = await form();
    await assert.rejects(db.documentLink.create({ data: { documentId: mixed.evidence[0]!.documentId, entityType: 'XP_DELIVERY_ROOT', entityId: randomUUID(), linkedByUserId: clerk.user.id } }), /XP_ROOT_DOCUMENT_OWNERSHIP_INVALID|XP_PO_ATTACHMENT_INVALID/);
    const deniedDocView = await db.permission.findUniqueOrThrow({ where: { permissionCode: 'documents.document.view' } });
    await db.rolePermission.deleteMany({ where: { roleId: clerk.role.id, permissionId: deniedDocView.id } });
    await call(path, clerk, mixed, 422);
    await db.rolePermission.create({ data: { roleId: clerk.role.id, permissionId: deniedDocView.id } });
    let one = await call(path, clerk, first);
    assert.equal((await call(path, clerk, first)).id, one.id); await call(path, clerk, { ...first, amount: '1.00' }, 'IDEMPOTENCY_KEY_REUSED');

    // Nobody decides their own record, even with every right. Money cannot be recorded before approval.
    await step(one, 'approve', clerk, {}, 'OTHER_INCOME_SELF_DECISION'); await step(one, 'reject', clerk, { reason: 'x' }, 'OTHER_INCOME_SELF_DECISION'); await step(one, 'approve', viewer, {}, 403); await step(one, 'approve', outsider, {}, 403);
    await step(one, 'receive', clerk, await transfer(), 'OTHER_INCOME_STEP_INVALID');
    one = await step(one, 'approve', boss); await step(one, 'reject', boss, { reason: 'x' }, 'OTHER_INCOME_STEP_INVALID');
    for (const bad of [{ withheld: undefined }, { withheld: '1000.00' }, { evidence: await proof('COMPANY_RECEIPT') }]) await step(one, 'receive', clerk, await transfer(bad), 422);
    const rivals = await Promise.all([1, 2].map(async () => fetch(base + '/finance/other-income/' + one.id + '/receive', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + clerk.issued.sessionToken, 'x-csrf-token': clerk.issued.csrfToken },
      body: JSON.stringify({ requestKey: key(), expectedVersion: one.version, ...await transfer() }) })));
    assert.deepEqual(rivals.map(x => x.status).sort(), [201, 409]);
    const reload = async (row: any) => (await call(path, clerk)).find((x: any) => x.id === row.id);
    one = await reload(one); assert.deepEqual([one.state, one.withheldAmount, one.receivedOn.slice(0, 10)], ['RECEIVED', '30', '2026-01-10']);
    const slip = one.events.at(-1).evidence[0].documentId;
    const redacted = (await call(path, viewer)).find((x: any) => x.id === one.id);
    assert.equal(redacted.state, one.state);
    assert.equal(redacted.proofChecksum, null);
    assert.ok(redacted.events.every((event: any) => event.evidence.length === 0));
    assert.ok(!JSON.stringify(redacted).includes(slip));

    // One paper proves one receipt.
    let two = await approved({ kind: 'RENTAL', amount: '500.00', rentalFrom: '2026-01-01', rentalThrough: '2026-01-31' });
    await step(two, 'receive', clerk, await transfer({ withheld: '0', evidence: [{ kind: 'TRANSFER_SLIP', documentId: slip }] }), 'OTHER_INCOME_PROOF_USED');
    two = await step(two, 'receive', clerk, { method: 'CHEQUE', date: '2026-01-12', reference: 'CHQ-7', withheld: '0', evidence: await proof('CHEQUE_COPY', 'CHEQUE_CLEARANCE') });
    let three = await step(await approved({ kind: 'ASSET', amount: '200.00' }), 'receive', clerk, { method: 'CASH', date: '2026-01-15', withheld: '0', evidence: await proof('COMPANY_RECEIPT') });
    await step(three, 'return', clerk, { reason: 'x', evidence: await proof('RETURN_PROOF') }, 'OTHER_INCOME_STEP_INVALID');
    const refused = await step(await call(path, clerk, await form()), 'reject', boss, { reason: 'Price too low' }); assert.deepEqual([refused.state, refused.closeReason], ['REJECTED', 'Price too low']);
    assert.equal((await step(await approved({ kind: 'SERVICE' }), 'cancel', clerk, { reason: 'Buyer withdrew' })).state, 'CANCELLED');

    // The accountant sees the money, the withheld tax and the certificate that is still missing.
    const month = async (who = office) => call('accountant-file?month=2026-01', who), gap = (view: any) => view.gaps.find((row: any) => row.key === 'other-income-certificate')?.count ?? 0;
    let view = await month(); const sheet = () => view.sheets.find((row: any) => row.key === 'other-income').rows.map((row: any) => row.slice(-3));
    assert.deepEqual(sheet(), [['1000.00', '30.00', '970.00'], ['500.00', '0.00', '500.00'], ['200.00', '0.00', '200.00']]); assert.equal(gap(view), 1);
    const without = await month(checker); assert.ok(without.omitted.includes('other-income') && !without.sheets.some((row: any) => row.key === 'other-income'));
    one = await step(one, 'papers', clerk, { evidence: await proof('WHT_CERTIFICATE') }); assert.deepEqual([one.state, one.version, one.withheldAmount], ['RECEIVED', 4, '30']);
    view = await month(); assert.equal(gap(view), 0);

    // The bank shows what arrived, so a transfer matches after the withheld tax. Cash is never offered.
    let statement = await call('bank-reconciliations', office, { requestKey: key(), month: '2026-01', bankName: 'Synthetic Bank', accountNumber: '1234567890', openingBalance: '0.00', closingBalance: '1470.00' });
    assert.deepEqual(statement.payments.map((row: any) => [row.paymentNumber, row.paymentDirection, row.amount]).sort(), [['Other income', 'INBOUND', '500'], ['Other income', 'INBOUND', '970']]);
    const matchOf = (amount: string) => statement.payments.find((row: any) => row.amount === amount).id, ids = [matchOf('970'), matchOf('500')];
    const line = (date: string, amount: string, id: string, direction = 'INBOUND') => ({ date, direction, amount, paymentIds: [id] }), move = (action: string, who: Actor, extra = {}, expected?: number | string) => call('bank-reconciliations/' + statement.id + '/' + action, who, { requestKey: key(), expectedVersion: statement.version, ...extra }, expected);
    const save = (lines: object[]) => ({ openingBalance: '0.00', closingBalance: '1470.00', lines });
    await move('save', office, save([line('2026-01-10', '970.00', ids[0]!, 'OUTBOUND')]), 422);
    await assert.rejects(db.bankStatementIncome.create({ data: { eventId: ids[0]!, companyId: company.id, reconciliationId: statement.id, lineNumber: 1 } }));
    statement = await move('save', office, save([line('2026-01-10', '1000.00', ids[0]!), line('2026-01-12', '470.00', ids[1]!)])); assert.deepEqual(statement.unresolvedLines, [1, 2], 'the full bill is not what the bank received');
    statement = await move('save', office, save([line('2026-01-10', '970.00', ids[0]!), line('2026-01-12', '500.00', ids[1]!)])); assert.deepEqual([statement.unresolvedLines, statement.payments], [[], []]);
    statement = await move('submit', office);

    // A bounced cheque is owed again, and a statement that counted it cannot be checked.
    two = await step(two, 'return', clerk, { reason: 'Cheque bounced', evidence: await proof('RETURN_PROOF') }); assert.deepEqual([two.state, two.receivedOn, two.withheldAmount], ['APPROVED', null, null]);
    await move('check', checker, {}, 409);
    statement = await move('return', checker, { reason: 'Cheque bounced' });
    statement = await move('save', office, { openingBalance: '0.00', closingBalance: '970.00', lines: [line('2026-01-10', '970.00', ids[0]!), { date: '2026-01-12', direction: 'INBOUND', amount: '500.00', explanation: 'Cheque deposited' }, { date: '2026-01-14', direction: 'OUTBOUND', amount: '500.00', explanation: 'Cheque bounced' }] });
    statement = await move('submit', office); statement = await move('check', checker); assert.equal(statement.state, 'CHECKED');
    // F6-02: a receipt recorded in a later month explains money the checked month could only describe, once.
    two = await step(two, 'receive', clerk, await transfer({ date: '2026-02-05', withheld: '0' }));
    const late = (await call('bank-reconciliations/' + statement.id, office)).latePayments.filter((row: any) => row.paymentNumber === 'Other income');
    assert.deepEqual(late.map((row: any) => [row.paymentDirection, row.amount]), [['INBOUND', '500']]);
    const linked = await call('bank-reconciliations/' + statement.id + '/late-payments', office, { paymentId: late[0].id, lineNumber: 2, note: 'Recorded in February' });
    assert.deepEqual([linked.state, linked.lines[1].latePayments.map((x: any) => [x.payment.id, x.payment.state]), linked.latePayments.filter((row: any) => row.id === late[0].id)], ['CHECKED', [[late[0].id, 'APPROVED']], []]);

    // Ledger: money and withheld tax are separate, and each waits for its own agreed rule.
    const account = async (code: string, accountType: string) => (await db.glAccount.create({ data: { companyId: company.id, code, name: 'Synthetic ' + code, accountType } })).id, cashAtBank = await account('BANK', 'ASSET'), revenue = await account('SCRAP', 'REVENUE'), taxHeld = await account('WHT', 'ASSET');
    const january = await db.glPeriod.create({ data: { companyId: company.id, startDate: new Date('2026-01-01'), endDate: new Date('2026-01-31') } }), listed = async () => (await entry('periods/' + january.id, office)).movements.map((row: any) => [row.kind, row.amount, row.status]).sort();
    assert.deepEqual(await listed(), [['INCOME_ASSET_CASH', '200', 'HELD'], ['INCOME_SCRAP_BANK', '970', 'HELD'], ['INCOME_SCRAP_TAX', '30', 'HELD']]);
    const agree = async (kind: string, debitAccountId: string, creditAccountId: string) => { const id = key(); await entry('rules', office, { id, kind, effectiveFrom: '2026-01-01', debitAccountId, creditAccountId, reference: 'Synthetic accountant letter' }); await entry('rules/' + id + '/decision', checker, { accept: true }); };
    await agree('INCOME_SCRAP_BANK', cashAtBank, revenue);
    assert.deepEqual((await listed()).map((row: any) => row[2]), ['HELD', 'READY', 'HELD'], 'the withheld tax is not assumed');
    await agree('INCOME_SCRAP_TAX', taxHeld, revenue);
    const batch = { id: key(), digest: (await entry('periods/' + january.id, office)).digest };
    await entry('periods/' + january.id + '/sheets', office, batch); await entry('sheets/' + batch.id + '/decision', checker, { accept: true, digest: batch.digest });
    assert.deepEqual((await listed()).map((row: any) => row[2]), ['HELD', 'POSTED', 'POSTED']);
    const lines = await db.glJournalLine.findMany({ where: { journal: { companyId: company.id } }, select: { side: true, accountId: true, amountSatang: true } });
    assert.deepEqual(lines.map(row => [row.side, row.accountId === revenue ? 'revenue' : row.accountId === taxHeld ? 'tax' : 'bank', Number(row.amountSatang)]).sort(), [['CREDIT', 'revenue', 3000], ['CREDIT', 'revenue', 97000], ['DEBIT', 'bank', 97000], ['DEBIT', 'tax', 3000]]);

    // Money that goes back after posting is a movement of its own; before posting it leaves nothing.
    one = await step(one, 'return', clerk, { reason: 'Transfer reversed', evidence: await proof('RETURN_PROOF') });
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 7), current = await db.glPeriod.create({ data: { companyId: company.id, startDate: new Date(today + '-01'), endDate: new Date(Date.UTC(+today.slice(0, 4), +today.slice(5), 0)) } });
    assert.deepEqual((await entry('periods/' + current.id, office)).movements.map((row: any) => [row.kind, row.amount]).sort(), [['INCOME_SCRAP_BANK_BACK', '970'], ['INCOME_SCRAP_TAX_BACK', '30']]);
    // F6-01: the checked month still shows what it was checked with.
    const checkedMonth = async () => { const row = await call('bank-reconciliations/' + statement.id, office); return [row.unresolvedLines, row.lines[0].matches.map((m: any) => [m.payment.state, m.payment.amount, m.payment.paymentDate.slice(0, 10), m.payment.changedSinceCheck])]; };
    assert.deepEqual(await checkedMonth(), [[], [['APPROVED', '970', '2026-01-10', true]]]);
    one = await step(one, 'receive', clerk, await transfer({ date: '2026-01-20', withheld: '0', evidence: [{ kind: 'TRANSFER_SLIP', documentId: slip }] })); assert.equal(one.state, 'RECEIVED');
    assert.deepEqual(await checkedMonth(), [[], [['APPROVED', '970', '2026-01-10', true]]]);
    assert.deepEqual(await listed(), [['INCOME_ASSET_CASH', '200', 'HELD'], ['INCOME_SCRAP_BANK', '1000', 'READY']]);

    // Direct writes, history and grants.
    const fresh = await call(path, clerk, await form()), write = (id: string, data: any) => db.otherIncome.update({ where: { id }, data: { version: { increment: 1 }, ...data } });
    await assert.rejects(write(fresh.id, { state: 'APPROVED' }), /people_check/); await assert.rejects(write(fresh.id, { state: 'APPROVED', approvedByUserId: clerk.user.id }), /people_check/);
    await assert.rejects(write(fresh.id, { state: 'APPROVED', approvedByUserId: boss.user.id }), /OTHER_INCOME_INCOMPLETE/); await assert.rejects(write(fresh.id, { amount: '1.00' }), /OTHER_INCOME_TRANSITION_INVALID/);
    three = await reload(three); await assert.rejects(write(three.id, { withheldAmount: '5.00' }), /OTHER_INCOME_TRANSITION_INVALID/); await assert.rejects(write(three.id, { state: 'APPROVED', receivedMethod: null, receivedOn: null, withheldAmount: null, proofChecksum: null }), /OTHER_INCOME_TRANSITION_INVALID/);
    await assert.rejects(db.otherIncomeEvent.deleteMany({ where: { incomeId: one.id } }), /FINANCE_HISTORY_IMMUTABLE/); await assert.rejects(db.otherIncome.delete({ where: { id: one.id } }), /OTHER_INCOME_HISTORY_IMMUTABLE/);
    assert.equal(await othersHolding(), heldBefore);
    assert.equal(await db.auditLog.count({ where: { companyId: company.id, entityType: 'OTHER_INCOME', entityId: one.id } }), one.events.length);
    console.log('OTHER_INCOME_NATIVE_PASS');
  } finally { await app.close(); await held.close(); }
});
