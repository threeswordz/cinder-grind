import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { OperationalAccountingHeldModule } from '../accounting/operational-accounting-held.module';
import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';

test('ACC15.1 borrowed money is approved and confirmed by someone else, stays private, and is a debt', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false }), held = await NestFactory.create(OperationalAccountingHeldModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1'); await held.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), ledger = await held.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService), tag = randomUUID().slice(0, 8).toUpperCase(), key = () => randomUUID();
    const newCompany = async (code: string) => (await db.company.create({ data: { companyCode: code + tag, companyName: 'Synthetic borrowing company' } })).id, companyId = await newCompany('BOR'), elsewhere = await newCompany('BOX');
    const granted = () => db.rolePermission.count({ where: { permission: { permissionCode: { startsWith: 'finance.borrowing.' } }, role: { companyId: { notIn: [companyId, elsewhere] } } } }), before = await granted();
    const actor = async (label: string, codes: string[], company = companyId) => {
      const employee = await db.employee.create({ data: { companyId: company, employeeCode: label, employeeName: label } });
      const user = await db.user.create({ data: { companyId: company, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId: company, roleCode: 'SYN_' + label, roleName: label } }), permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      assert.equal(permissions.length, codes.length);
      await db.rolePermission.createMany({ data: permissions.map(row => ({ roleId: role.id, permissionId: row.id })) });
      await db.userRole.create({ data: { companyId: company, userId: user.id, roleId: role.id } });
      return { user, issued: await sessions.create(user) };
    };
    const p = 'finance.borrowing.', docs = ['documents.document.view', 'documents.document.upload'], every = [p + 'view', p + 'prepare', p + 'approve', p + 'receive', ...docs], bank = 'finance.bank_reconciliation.', entries = 'accounting.entry.';
    const file = ['finance.supplier_invoice.view', 'finance.client_invoice.view', 'finance.payment.view', bank + 'view', 'documents.document.view', 'projects.access_all'];
    const clerk = await actor('CLERK', every), boss = await actor('BOSS', every), viewer = await actor('VIEWER', [p + 'view', ...docs]), blind = await actor('BLIND', [p + 'view']), stranger = await actor('STRANGER', [...docs, 'projects.access_all', 'finance.payment.view']), foreign = await actor('FOREIGN', every, elsewhere);
    const office = await actor('OFFICE', [...file, p + 'view', bank + 'prepare', entries + 'view', entries + 'prepare']), checker = await actor('CHECKER', [...file, bank + 'check', entries + 'view', entries + 'approve']);
    type Actor = typeof clerk;
    const head = (who: Actor | null) => who ? { cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken } : {};
    const send = async (url: string, who: Actor | null, body: unknown, expected: number | string, headers = {}) => {
      const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...head(who), ...headers } as Record<string, string>, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), result = await response.json() as any;
      assert.equal(typeof expected === 'string' ? result.code : response.status, expected, url.replace(/^.*?\d\//, '') + ' ' + JSON.stringify(result).slice(0, 400));
      return result.data ?? result;
    };
    const call = (path: string, who: Actor | null, body?: unknown, expected: number | string = body === undefined ? 200 : 201, headers = {}) => send(base + '/finance/' + path, who, body, expected, headers);
    const entry = (path: string, who: Actor, body?: unknown, expected: number | string = body === undefined || path.endsWith('decision') ? 200 : 201) => send(ledger + '/accounting/entries/' + path, who, body, expected);

    // Papers are uploaded here, and only people with the borrowing right can list or open them.
    const type = async (company: string) => (await db.documentType.create({ data: { companyId: company, documentTypeCode: 'D' + tag, documentTypeName: 'Synthetic evidence' } })).id, types = { [companyId]: await type(companyId), [elsewhere]: await type(elsewhere) };
    let serial = 0;
    const upload = async (who: Actor, expected = 201, documentTypeId = types[who.user.companyId]!) => {
      const form = new FormData(); form.append('documentTypeId', documentTypeId); form.append('file', new Blob(['%PDF-1.4\nsynthetic ' + tag + ' ' + ++serial + '\n%%EOF'], { type: 'application/pdf' }), 'paper-' + serial + '.pdf');
      const response = await fetch(base + '/finance/borrowings/files', { method: 'POST', headers: head(who) as Record<string, string>, body: form }), result = await response.json() as any;
      assert.equal(response.status, expected, JSON.stringify(result)); return result.data?.id as string;
    };
    const proof = async (...kinds: string[]) => { const rows = []; for (const kind of kinds) rows.push({ kind, documentId: await upload(clerk) }); return rows; };
    const agreement = await proof('AGREEMENT'), paperId = agreement[0]!.documentId, open = async (who: Actor, id = paperId) => (await fetch(base + '/finance/borrowings/files/' + id + '/download', { headers: head(who) as Record<string, string> })).status;
    await upload(viewer, 403); await upload(stranger, 403); await upload(clerk, 422, types[elsewhere]);
    assert.deepEqual([await open(viewer), await open(blind), await open(stranger), await open(foreign)], [200, 403, 403, 404]);
    assert.deepEqual((await call('borrowings/files', viewer)).map((row: any) => row.id), [paperId]); assert.deepEqual(await call('borrowings/files', foreign), []); await call('borrowings/files', stranger, undefined, 403);
    assert.equal(await db.documentLink.count({ where: { documentId: paperId } }), 0, 'the paper is in no Project');

    // F6-06: a private paper cannot gain a Project link afterwards, so no generic document route ever reaches it.
    const customer = await db.customer.create({ data: { companyId, customerCode: 'C' + tag, customerName: 'Synthetic customer' } }), project = await db.project.create({ data: { companyId, customerId: customer.id, projectCode: 'P' + tag, projectName: 'Synthetic project', contractValue: '1000.00', plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2026-12-31') } });
    await assert.rejects(db.documentLink.create({ data: { documentId: paperId, entityType: 'PROJECT', entityId: project.id, linkedByUserId: clerk.user.id } }), /PRIVATE_FILE_NOT_LINKABLE/);

    // Access, input and safe retries.
    const form = async (extra = {}) => ({ requestKey: key(), lenderKind: 'DIRECTOR', lenderName: 'Synthetic director', agreementReference: 'LOAN-1', agreedOn: '2026-01-02', purpose: 'Working capital', principal: '1000.00', interestBearing: true, interestTerms: '5% a year as agreed', evidence: await proof('AGREEMENT'), ...extra });
    const first = await form({ evidence: agreement });
    await call('borrowings', null, first, 401); await call('borrowings', stranger, first, 403); await call('borrowings', viewer, first, 403); await call('borrowings', clerk, first, 403, { 'x-csrf-token': 'wrong' }); await call('borrowings', stranger, undefined, 403);
    const loose = (await db.document.create({ data: { companyId, documentTypeId: types[companyId]!, fileName: 'x.pdf', storageProvider: 'LOCAL', storageKey: key(), mimeType: 'application/pdf', fileSizeBytes: 1, uploadedByUserId: clerk.user.id, checksum: 'a'.repeat(64) } })).id;
    for (const bad of [{ lenderKind: 'EMPLOYEE' }, { evidence: [] }, { evidence: [{ kind: 'AGREEMENT', documentId: loose }] }, { interestBearing: undefined }, { interestBearing: false }, { principal: '0' }]) await call('borrowings', clerk, { ...first, ...bad }, 422);
    let loan = await call('borrowings', clerk, first);
    assert.equal((await call('borrowings', clerk, first)).id, loan.id); await call('borrowings', clerk, { ...first, principal: '1.00' }, 'IDEMPOTENCY_KEY_REUSED'); await call('borrowings', clerk, { ...first, requestKey: key() }, 'BORROWING_AGREEMENT_USED');
    assert.deepEqual(await call('borrowings', foreign), []);

    // Nobody decides their own record, even with every right.
    const step = (row: any, action: string, who: Actor, extra = {}, expected?: number | string) => call('borrowings/' + row.id + '/' + action, who, { requestKey: key(), expectedVersion: row.version, ...extra }, expected);
    const transfer = async (amount: string, extra = {}) => ({ amount, method: 'TRANSFER', date: '2026-01-10', reference: 'IN-1', evidence: await proof('TRANSFER_SLIP'), ...extra });
    await step(loan, 'approve', clerk, {}, 'BORROWING_SELF_DECISION'); await step(loan, 'approve', viewer, {}, 403); await step(loan, 'approve', foreign, {}, 404); await step(loan, 'receive', clerk, await transfer('1.00'), 'BORROWING_STEP_INVALID');
    loan = await step(loan, 'approve', boss); assert.deepEqual([loan.state, loan.approvedBy.displayName, loan.received, loan.remaining], ['APPROVED', 'BOSS', '0.00', '1000.00']);

    // Money counts only after someone else confirmed it, and never beyond the agreement, also when two arrive together.
    await step(loan, 'receive', clerk, await transfer('1000.01'), 422);
    const race = [await transfer('600.00'), await transfer('600.00')];
    const rivals = await Promise.all(race.map(body => fetch(base + '/finance/borrowings/' + loan.id + '/receive', { method: 'POST', headers: { 'content-type': 'application/json', ...head(clerk) } as Record<string, string>, body: JSON.stringify({ requestKey: key(), expectedVersion: loan.version, ...body }) })));
    assert.deepEqual(rivals.map(x => x.status).sort(), [201, 409]);
    const reload = async (row: any) => (await call('borrowings', viewer)).find((x: any) => x.id === row.id);
    loan = await reload(loan); assert.deepEqual([loan.received, loan.remaining, loan.receipts.length], ['0.00', '400.00', 1]);
    const one = loan.receipts[0].id, slip = loan.events.at(-1).evidence[0].documentId;
    await step(loan, 'confirm', clerk, { receiptId: one }, 'BORROWING_SELF_DECISION'); await step(loan, 'confirm', boss, { receiptId: key() }, 404); await step(loan, 'cancel', clerk, { reason: 'x' }, 'BORROWING_HAS_MONEY');
    loan = await step(loan, 'confirm', boss, { receiptId: one }); assert.deepEqual([loan.received, loan.remaining, loan.receipts[0].decidedBy.displayName], ['600.00', '400.00', 'BOSS']);
    await step(loan, 'receive', clerk, await transfer('1.00', { evidence: [{ kind: 'TRANSFER_SLIP', documentId: slip }] }), 'BORROWING_PROOF_USED');
    loan = await step(loan, 'receive', clerk, { amount: '300.00', method: 'CHEQUE', date: '2026-01-12', reference: 'CHQ-7', evidence: await proof('CHEQUE_COPY', 'CHEQUE_CLEARANCE') }); const two = loan.receipts[1].id;
    loan = await step(loan, 'confirm', boss, { receiptId: two });
    loan = await step(loan, 'receive', clerk, { amount: '100.00', method: 'CASH', date: '2026-01-15', evidence: await proof('COMPANY_RECEIPT') }); const three = loan.receipts[2].id;
    loan = await step(loan, 'refuse', boss, { receiptId: three, reason: 'Not in the safe' }); assert.deepEqual([loan.receipts[2].state, loan.remaining], ['REFUSED', '100.00']);
    loan = await step(loan, 'receive', clerk, { amount: '100.00', method: 'CASH', date: '2026-01-15', evidence: await proof('COMPANY_RECEIPT') }); const four = loan.receipts[3].id;
    loan = await step(loan, 'confirm', boss, { receiptId: four }); await step(loan, 'return', clerk, { receiptId: four, reason: 'x', evidence: await proof('RETURN_PROOF') }, 'BORROWING_STEP_INVALID');
    const free = await step(await call('borrowings', clerk, await form({ lenderKind: 'PERSON', interestBearing: false, interestTerms: null })), 'reject', boss, { reason: 'Not needed' }); assert.deepEqual([free.state, free.interestTerms, free.closeReason], ['REJECTED', null, 'Not needed']);
    const unused = await step(await step(await call('borrowings', clerk, await form({ lenderKind: 'LENDER' })), 'approve', boss), 'cancel', clerk, { reason: 'Lender withdrew' }); assert.equal(unused.state, 'CANCELLED');

    // The accountant sees principal on its own sheet and never among sales, receipts or other income.
    const month = (who: Actor) => call('accountant-file?month=2026-01', who), view = await month(office), sheet = (key: string) => view.sheets.find((row: any) => row.key === key)?.rows ?? [];
    assert.deepEqual(sheet('borrowing').map((row: any) => row.slice(-2)), [['1000.00', '600.00'], ['1000.00', '300.00'], ['1000.00', '100.00']]); for (const other of ['sales', 'receipts', 'receivables', 'other-income']) assert.deepEqual(sheet(other), [], other);
    const without = await month(checker); assert.ok(without.omitted.includes('borrowing') && !JSON.stringify(without.sheets).includes('Synthetic director'));

    // Bank matching: confirmed transfers and cheques only, in the right direction.
    let statement = await call('bank-reconciliations', office, { requestKey: key(), month: '2026-01', bankName: 'Synthetic Bank', accountNumber: '1234567890', openingBalance: '0.00', closingBalance: '900.00' });
    assert.deepEqual(statement.payments.map((row: any) => [row.paymentNumber, row.paymentDirection, row.amount]).sort(), [['Borrowing', 'INBOUND', '300'], ['Borrowing', 'INBOUND', '600']]);
    const move = (action: string, who: Actor, extra = {}, expected?: number | string) => call('bank-reconciliations/' + statement.id + '/' + action, who, { requestKey: key(), expectedVersion: statement.version, ...extra }, expected);
    const save = (direction = 'INBOUND') => ({ openingBalance: '0.00', closingBalance: '900.00', lines: [{ date: '2026-01-10', direction, amount: '600.00', paymentIds: [one] }, { date: '2026-01-12', direction: 'INBOUND', amount: '300.00', paymentIds: [two] }] });
    await move('save', office, save('OUTBOUND'), 422); await assert.rejects(db.bankStatementBorrowing.create({ data: { receiptId: four, companyId, reconciliationId: statement.id, lineNumber: 1 } }));
    statement = await move('save', office, save()); assert.deepEqual([statement.unresolvedLines, statement.payments], [[], []]); statement = await move('submit', office);

    // A bounced cheque no longer counts, and a statement that counted it cannot be checked.
    loan = await step(loan, 'return', clerk, { receiptId: two, reason: 'Cheque bounced', evidence: await proof('RETURN_PROOF') }); assert.deepEqual([loan.state, loan.received, loan.remaining, loan.receipts[1].state], ['APPROVED', '700.00', '300.00', 'RETURNED']);
    await move('check', checker, {}, 409); statement = await move('return', checker, { reason: 'Cheque bounced' });
    statement = await move('save', office, { openingBalance: '0.00', closingBalance: '600.00', lines: [save().lines[0]] }); statement = await move('submit', office); statement = await move('check', checker); assert.equal(statement.state, 'CHECKED');

    // Ledger: nothing posts without an agreed rule, and no rule can turn the principal into income.
    const account = async (code: string, accountType: string) => (await db.glAccount.create({ data: { companyId, code, name: 'Synthetic ' + code, accountType } })).id, cash = await account('BANK', 'ASSET'), income = await account('SALES', 'REVENUE'), debt = await account('LOAN', 'LIABILITY');
    const january = await db.glPeriod.create({ data: { companyId, startDate: new Date('2026-01-01'), endDate: new Date('2026-01-31') } }), listed = async () => (await entry('periods/' + january.id, office)).movements.map((row: any) => [row.kind, row.amount, row.status]).sort();
    assert.deepEqual(await listed(), [['BORROWING_DIRECTOR_BANK', '600', 'HELD'], ['BORROWING_DIRECTOR_CASH', '100', 'HELD']]);
    // F6-08: the accounts name the kind of lender. The lender and the agreement stay behind the borrowing right.
    assert.doesNotMatch(JSON.stringify((await entry('periods/' + january.id, office)).movements), /LOAN-1|Synthetic director/);
    const rule = (kind: string, debitAccountId: string, creditAccountId: string) => ({ id: key(), kind, effectiveFrom: '2026-01-01', debitAccountId, creditAccountId, reference: 'Synthetic accountant letter' });
    await entry('rules', office, rule('BORROWING_DIRECTOR_BANK', cash, income), 422); await entry('rules', office, rule('BORROWING_DIRECTOR_BANK_BACK', income, cash), 422);
    const direct = { ...rule('BORROWING_DIRECTOR_BANK', cash, income), companyId, preparedByUserId: office.user.id }; await assert.rejects(db.ledgerEntryRule.create({ data: { ...direct, effectiveFrom: new Date('2026-01-01') } }), /BORROWING_NOT_A_DEBT_ACCOUNT/);
    const good = rule('BORROWING_DIRECTOR_BANK', cash, debt); await entry('rules', office, good); await entry('rules/' + good.id + '/decision', checker, { accept: true });
    const batch = { id: key(), digest: (await entry('periods/' + january.id, office)).digest }; await entry('periods/' + january.id + '/sheets', office, batch); await entry('sheets/' + batch.id + '/decision', checker, { accept: true, digest: batch.digest });
    assert.deepEqual((await listed()).map((row: any) => row[2]), ['POSTED', 'HELD']);
    const lines = await db.glJournalLine.findMany({ where: { journal: { companyId } }, select: { side: true, accountId: true, amountSatang: true } }); assert.deepEqual(lines.map(row => [row.side, row.accountId === debt ? 'debt' : 'bank', Number(row.amountSatang)]).sort(), [['CREDIT', 'debt', 60000], ['DEBIT', 'bank', 60000]]);
    loan = await step(loan, 'return', clerk, { receiptId: one, reason: 'Transfer reversed', evidence: await proof('RETURN_PROOF') });
    // F6-01: money that goes back later does not rewrite the checked month.
    const kept = await call('bank-reconciliations/' + statement.id, office);
    assert.deepEqual([kept.unresolvedLines, kept.lines[0].matches.map((m: any) => [m.payment.state, m.payment.amount, m.payment.changedSinceCheck])], [[], [['APPROVED', '600', true]]]);
    const today = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 7), current = await db.glPeriod.create({ data: { companyId, startDate: new Date(today + '-01'), endDate: new Date(Date.UTC(+today.slice(0, 4), +today.slice(5), 0)) } });
    assert.deepEqual((await entry('periods/' + current.id, office)).movements.map((row: any) => [row.kind, row.amount]), [['BORROWING_DIRECTOR_BANK_BACK', '600']], 'only money that was posted needs an entry when it goes back');

    // Direct writes, history and grants.
    const fresh = await call('borrowings', clerk, await form()), write = (id: string, data: any) => db.companyBorrowing.update({ where: { id }, data: { version: { increment: 1 }, ...data } });
    await assert.rejects(write(fresh.id, { state: 'APPROVED', approvedByUserId: clerk.user.id }), /people_check/); await assert.rejects(write(fresh.id, { state: 'APPROVED', approvedByUserId: boss.user.id }), /BORROWING_INCOMPLETE/); await assert.rejects(write(fresh.id, { principal: '1.00' }), /BORROWING_TRANSITION_INVALID/);
    const raw = { companyId, borrowingId: loan.id, method: 'CASH', receivedOn: new Date('2026-01-20'), proofChecksum: 'b'.repeat(64), recordedByUserId: clerk.user.id };
    await assert.rejects(db.borrowingReceipt.create({ data: { ...raw, amount: '900.01' } }), /BORROWING_RECEIPT_INVALID/); await assert.rejects(db.borrowingReceipt.create({ data: { ...raw, amount: '1.00' } }), /BORROWING_INCOMPLETE/); await assert.rejects(db.borrowingReceipt.create({ data: { ...raw, borrowingId: fresh.id, amount: '1.00' } }), /BORROWING_RECEIPT_INVALID/);
    await assert.rejects(db.borrowingReceipt.update({ where: { id: four }, data: { amount: '99.00' } }), /BORROWING_RECEIPT_INVALID/); await assert.rejects(db.borrowingReceipt.delete({ where: { id: four } }), /BORROWING_HISTORY_IMMUTABLE/);
    await assert.rejects(db.borrowingEvent.deleteMany({ where: { borrowingId: loan.id } }), /FINANCE_HISTORY_IMMUTABLE/); await assert.rejects(db.companyBorrowing.delete({ where: { id: loan.id } }), /BORROWING_HISTORY_IMMUTABLE/); await assert.rejects(db.borrowingFile.deleteMany({ where: { documentId: paperId } }), /BORROWING_HISTORY_IMMUTABLE/);
    assert.equal(await granted(), before); assert.equal(await db.auditLog.count({ where: { companyId, entityType: 'COMPANY_BORROWING', entityId: loan.id } }), loan.events.length);
    console.log('COMPANY_BORROWING_NATIVE_PASS');
  } finally { await app.close(); await held.close(); }
});
