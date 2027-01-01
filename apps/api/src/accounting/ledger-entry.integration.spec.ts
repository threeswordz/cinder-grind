import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';
import { Prisma } from '@prisma/client';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { FinanceService } from '../finance/finance.service';
import { chequeToday } from '../finance/payment-cheque-contract';
import { PaymentService } from '../finance/payment.service';
import { PrismaService } from '../prisma/prisma.service';
import { OperationalAccountingHeldModule } from './operational-accounting-held.module';

test('ACC-01 finance movements reach the ledger only by an agreed rule, a checked sheet and a second person', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false }), held = await NestFactory.create(OperationalAccountingHeldModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1'); await held.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), ledger = await held.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService), finance = app.get(FinanceService), payments = app.get(PaymentService);
    const tag = randomUUID().slice(0, 8).toUpperCase(), key = () => randomUUID(), today = chequeToday();
    const company = await db.company.create({ data: { companyCode: 'LED' + tag, companyName: 'Synthetic ledger company' } }), other = await db.company.create({ data: { companyCode: 'LEX' + tag, companyName: 'Synthetic other company' } });
    const customer = await db.customer.create({ data: { companyId: company.id, customerCode: 'C' + tag, customerName: 'Synthetic customer' } });
    const project = await db.project.create({ data: { companyId: company.id, customerId: customer.id, projectCode: 'A' + tag, projectName: 'Synthetic project', contractValue: '1000.00', plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2026-12-31') } });
    const actor = async (label: string, codes: string[], companyId = company.id) => {
      const employee = await db.employee.create({ data: { companyId, employeeCode: label, employeeName: label } });
      const user = await db.user.create({ data: { companyId, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId, roleCode: 'SYN_' + label, roleName: label } }), permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      assert.equal(permissions.length, codes.length);
      await db.rolePermission.createMany({ data: permissions.map(row => ({ roleId: role.id, permissionId: row.id })) });
      await db.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
      if (companyId === company.id) await db.projectMember.create({ data: { projectId: project.id, employeeId: employee.id, projectRole: label } });
      const issued = await sessions.create(user), auth = await sessions.resolve(issued.sessionToken);
      assert.ok(auth);
      return { user, role, issued, auth };
    };
    const E = 'accounting.entry.', P = 'finance.petty_cash.', Y = 'finance.payment.', R = 'finance.reimbursement.', I = 'finance.supplier_invoice.', A = 'finance.advance.', see = [E + 'view', 'projects.access_all'];
    // The clerk and the approver both hold every ledger right, so only the different-person rule separates them.
    const clerk = await actor('CLERK', [...see, 'documents.document.view', E + 'prepare', E + 'approve', Y + 'view', Y + 'create', Y + 'edit', Y + 'submit', Y + 'cancel', A + 'view', A + 'manage', R + 'view', R + 'pay', I + 'view', I + 'create', I + 'submit']);
    const boss = await actor('BOSS', [...see, 'documents.document.view', E + 'prepare', E + 'approve', P + 'view', P + 'request', P + 'approve', Y + 'view', Y + 'approve', Y + 'cancel', R + 'view', R + 'approve', I + 'view', I + 'approve']);
    const site = await actor('SITE', ['documents.document.view', R + 'view', A + 'view', A + 'request']), manager = await actor('MANAGER', [A + 'view', A + 'confirm', R + 'view', R + 'review']);
    const reader = await actor('READER', see), partial = await actor('PARTIAL', [E + 'view', E + 'prepare']), foreign = await actor('FOREIGN', [...see, E + 'prepare', E + 'approve'], other.id);
    type Actor = typeof clerk;
    const send = async (url: string, who: Actor | null, body: unknown, expected: number | string, headers = {}) => {
      const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(who ? { cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken } : {}), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), result = await response.json() as any;
      assert.equal(typeof expected === 'string' ? result.code : response.status, expected, url + ' ' + JSON.stringify(result).slice(0, 400));
      return result.data ?? result;
    };
    const call = (path: string, who: Actor, body?: unknown) => send(base + '/finance/' + path, who, body, body === undefined ? 200 : 201);
    const entry = (path: string, who: Actor | null, body?: unknown, expected: number | string = body === undefined || path.endsWith('decision') ? 200 : 201, headers = {}) => send(ledger + '/accounting/entries/' + path, who, body, expected, headers);

    // Real movements from the finance functions.
    const type = await db.documentType.create({ data: { companyId: company.id, documentTypeCode: 'D' + tag, documentTypeName: 'Synthetic evidence' } });
    let serial = 0;
    const file = async () => (await db.document.create({ data: { companyId: company.id, documentTypeId: type.id, fileName: 'evidence.pdf', storageProvider: 'LOCAL', storageKey: key(), mimeType: 'application/pdf', fileSizeBytes: 1, uploadedByUserId: clerk.user.id,
      checksum: String(++serial).padStart(64, '0'), links: { create: { entityType: 'PROJECT', entityId: project.id, linkedByUserId: clerk.user.id } } } })).id;
    const proof = (...kinds: string[]) => Promise.all(kinds.map(async kind => ({ kind, documentId: await file() })));
    const fund = await call('petty-cash/funds', boss, { requestKey: key(), kind: 'MAIN', custodianUserId: boss.user.id });
    const ask = (kind: string, amount: string, extra = {}) => call('petty-cash/funds/' + fund.id + '/requests', boss, { requestKey: key(), kind, amount, description: 'Synthetic ' + kind, ...extra });
    const cash = (row: any, action: string, extra = {}) => call('petty-cash/requests/' + row.id + '/' + action, boss, { requestKey: key(), expectedVersion: row.version, ...extra });
    await cash(await ask('LIMIT', '500.00'), 'approve');
    await cash(await cash(await ask('TOP_UP', '500.00'), 'approve'), 'receive', { date: today });
    const expense = await cash(await cash(await ask('EXPENSE', '40.00', { projectId: project.id }), 'approve'), 'pay', { amount: '39.75', date: today, recipientName: 'Synthetic shop', evidence: await proof('SIGNED_VOUCHER', 'RECIPIENT_RECEIPT') });
    const flow = async (entityType: string) => {
      const row = await db.approvalWorkflow.create({ data: { companyId: company.id, workflowCode: 'SYN_' + entityType, workflowName: entityType, entityType } }), step = await db.approvalStep.create({ data: { approvalWorkflowId: row.id, stepNo: 1, stepName: 'Synthetic', requiredApprovals: 1 } });
      await db.approvalStepRole.create({ data: { approvalStepId: step.id, roleId: boss.role.id } });
      return row.workflowCode;
    };
    const invoiceFlow = await flow('SUPPLIER_INVOICE'), paymentFlow = await flow('PAYMENT'), supplier = await db.supplier.create({ data: { companyId: company.id, supplierCode: 'S' + tag, supplierName: 'Synthetic Payee' } });
    const step = (kind: string, row: any, action: string, who: Actor, extra = {}) => call(kind + '/' + row.id + '/' + action, who, { requestKey: key(), expectedVersion: row.version, ...extra });
    let deposit = await call('projects/' + project.id + '/advances', site, { requestKey: key(), supplierId: supplier.id, amount: '20.00', reason: 'Synthetic', recovery: 'INSTALMENTS', recoveryTerms: 'Synthetic', evidence: await proof('QUOTATION', 'DEPOSIT_REQUEST', 'AGREEMENT') });
    deposit = await step('advances', await step('advances', deposit, 'confirm', manager), 'pay', clerk, { date: '2026-01-05', paymentMethod: 'Bank transfer' });
    await payments.submit({ auth: clerk.auth }, deposit.payment.id, paymentFlow, key()); await payments.approve({ auth: boss.auth }, deposit.payment.id, key(), 'Synthetic');
    const claims = 'projects/' + project.id + '/reimbursements';
    let claim = await call(claims, site, { requestKey: key(), amount: '30.10', spentOn: '2026-01-03', description: 'Synthetic', advanceReason: 'Synthetic', evidence: await proof('RECEIPT', 'PAYMENT_PROOF') });
    if (claim.needsReview) claim = await step('reimbursements', claim, 'review', manager);
    claim = await step('reimbursements', await step('reimbursements', claim, 'approve', boss), 'pay', clerk, { method: 'TRANSFER', date: '2026-01-05', reference: 'SYN-1', evidence: await proof('TRANSFER_SLIP') });

    // The working application has no such route.
    await send(base + '/accounting/entries/setup', clerk, undefined, 404);
    const account = async (code: string, accountType: string, companyId = company.id) => (await db.glAccount.create({ data: { companyId, code, name: 'Synthetic ' + code, accountType } })).id;
    const bank = await account('BANK', 'ASSET'), box = await account('BOX', 'ASSET'), cost = await account('COST', 'EXPENSE'), prepaid = await account('PREPAID', 'ASSET'), owed = await account('OWED', 'LIABILITY'), alien = await account('ALIEN', 'ASSET', other.id);
    const january = await db.glPeriod.create({ data: { companyId: company.id, startDate: new Date('2026-01-01'), endDate: new Date('2026-01-31') } }), month = today.slice(0, 7);
    const current = await db.glPeriod.create({ data: { companyId: company.id, startDate: new Date(month + '-01'), endDate: new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)) } });

    // Access. Movements without an agreed rule are listed as held; nothing is assumed.
    await entry('setup', null, undefined, 401); await entry('setup', site, undefined, 403); await entry('setup', partial, undefined, 403);
    await entry('periods/' + january.id, foreign, undefined, 404); assert.deepEqual((await entry('setup', foreign)).periods, []);
    const look = async (period = january) => entry('periods/' + period.id, reader), status = (page: any) => page.movements.map((m: any) => [m.kind, m.amount, m.status, m.hold]).sort();
    let page = await look();
    assert.deepEqual(status(page), [['DEPOSIT_PAID', '20', 'HELD', 'NO_RULE'], ['REIMBURSEMENT_TRANSFER', '30.1', 'HELD', 'NO_RULE']]); assert.equal(page.digest, null);
    assert.deepEqual(status(await look(current)), [['PETTY_CASH_DRAWN', '500', 'HELD', 'NO_RULE'], ['PETTY_CASH_EXPENSE', '39.75', 'HELD', 'NO_RULE']]);

    // Rules: two different people, active accounts of this Company, one per start date.
    const form = (kind: string, debitAccountId: string, creditAccountId: string, extra = {}) => ({ id: key(), kind, effectiveFrom: '2026-01-01', debitAccountId, creditAccountId, reference: 'Synthetic accountant letter', ...extra });
    const paid = form('DEPOSIT_PAID', prepaid, bank);
    await entry('rules', reader, paid, 403); await entry('rules', clerk, paid, 403, { 'x-csrf-token': 'wrong' });
    for (const bad of [{ kind: 'SUPPLIER_INVOICE' }, { creditAccountId: prepaid }, { debitAccountId: alien }, { reference: ' ' }, { extra: 1 }]) await entry('rules', clerk, { ...paid, ...bad }, 422);
    await entry('rules', clerk, paid); await entry('rules', clerk, paid); await entry('rules', clerk, { ...paid, reference: 'Other' }, 'IDEMPOTENCY_KEY_REUSED');
    await entry('rules/' + paid.id + '/decision', clerk, { accept: true }, 'LEDGER_SELF_APPROVAL'); await entry('rules/' + paid.id + '/decision', reader, { accept: true }, 403); await entry('rules/' + paid.id + '/decision', foreign, { accept: true }, 404);
    await entry('rules/' + paid.id + '/decision', boss, { accept: false }, 422);
    await assert.rejects(db.ledgerEntryRule.update({ where: { id: paid.id }, data: { state: 'APPROVED', decidedByUserId: clerk.user.id, decidedAt: new Date() } }), /facts_check/);
    await assert.rejects(db.ledgerEntryRule.update({ where: { id: paid.id }, data: { creditAccountId: owed } }), /LEDGER_ENTRY_INVALID/);
    await assert.rejects(db.glRuleRevision.create({ data: { id: paid.id, companyId: company.id, ruleCode: 'DEPOSIT_PAID', version: 1, sourceType: 'FINANCE_ENTRY', evidenceReference: 'FINANCE_ENTRY:' + paid.id } }), /LEDGER_ENTRY_INVALID/);
    const agree = async (row: ReturnType<typeof form>, prepare = true) => { if (prepare) await entry('rules', clerk, row); return entry('rules/' + row.id + '/decision', boss, { accept: true }); };
    assert.equal((await agree(paid, false)).state, 'APPROVED'); await agree(paid, false);
    const refused = form('REIMBURSEMENT_TRANSFER', cost, bank);
    await entry('rules', clerk, refused); await entry('rules/' + refused.id + '/decision', boss, { accept: false, reason: 'Use the amount owed account' }); await entry('rules/' + refused.id + '/decision', boss, { accept: true }, 'LEDGER_RULE_DECIDED');
    await entry('rules', clerk, form('DEPOSIT_PAID', cost, bank), 'LEDGER_RULE_EXISTS');

    // A sheet holds exactly what its preparer saw as ready.
    page = await look(); assert.deepEqual(status(page), [['DEPOSIT_PAID', '20', 'READY', null], ['REIMBURSEMENT_TRANSFER', '30.1', 'HELD', 'NO_RULE']]);
    const early = { id: key(), digest: page.digest };
    await agree(form('REIMBURSEMENT_TRANSFER', owed, bank));
    const sheets = 'periods/' + january.id + '/sheets';
    await entry(sheets, clerk, early, 'LEDGER_SHEET_STALE'); await entry(sheets, reader, early, 403);
    page = await look(); let sheet = { id: key(), digest: page.digest };
    page = await entry(sheets, clerk, sheet); await entry(sheets, clerk, sheet);
    assert.deepEqual([page.sheets.length, page.sheets[0].entries.length, page.digest], [1, 2, null]);
    await entry(sheets, boss, { id: key(), digest: sheet.digest }, 'LEDGER_SHEET_OPEN');
    const decide = (who: Actor, body: object, expected?: number | string) => entry('sheets/' + sheet.id + '/decision', who, { digest: sheet.digest, ...body }, expected);
    await decide(clerk, { accept: true }, 'LEDGER_SELF_APPROVAL'); await decide(boss, { accept: true, digest: 'a'.repeat(64) }, 'LEDGER_SHEET_STALE'); await decide(foreign, { accept: true }, 404);
    await assert.rejects(db.glPeriod.update({ where: { id: january.id }, data: { closedAt: new Date() } }), /LEDGER_ENTRY_SHEET_OPEN/);
    await entry('rules', clerk, form('DEPOSIT_PAID', cost, bank, { effectiveFrom: '2026-01-04' }), 'LEDGER_RULE_TOO_EARLY');
    // A returned sheet releases its movements.
    page = await decide(boss, { accept: false, reason: 'Check the date' }); assert.deepEqual(page.movements.map((m: any) => m.status), ['READY', 'READY']); assert.equal(await db.glJournal.count({ where: { companyId: company.id } }), 0);
    sheet = { id: key(), digest: page.digest }; await entry(sheets, clerk, sheet);
    // Two people press post at once: one set of journals.
    const race = await Promise.all([boss, boss].map(who => fetch(ledger + '/accounting/entries/sheets/' + sheet.id + '/decision', { method: 'POST', body: JSON.stringify({ accept: true, digest: sheet.digest }),
      headers: { 'content-type': 'application/json', cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken } })));
    assert.ok(race.some(r => r.status === 200) && race.every(r => [200, 409].includes(r.status)), race.map(r => r.status).join());
    page = await decide(boss, { accept: true }); assert.deepEqual(page.movements.map((m: any) => m.status), ['POSTED', 'POSTED']);
    const journals = await db.glJournal.findMany({ where: { companyId: company.id }, include: { lines: { orderBy: { lineNo: 'asc' } } } });
    assert.deepEqual(journals.map(j => [j.sourceEventKey.split(':')[1], j.actorUserId === boss.user.id, j.sealedAt !== null, j.postingDate.toISOString().slice(0, 10), ...j.lines.map(l => [l.side, l.accountId, Number(l.amountSatang), l.projectId])]).sort(),
      [['DEPOSIT_PAID', true, true, '2026-01-05', ['DEBIT', prepaid, 2000, project.id], ['CREDIT', bank, 2000, project.id]], ['REIMBURSEMENT_TRANSFER', true, true, '2026-01-05', ['DEBIT', owed, 3010, project.id], ['CREDIT', bank, 3010, project.id]]]);

    // Posted facts stay true: no cancelled payment, reversal, second posting or invented journal.
    await assert.rejects(payments.cancel({ auth: boss.auth }, deposit.payment.id, key(), 'Synthetic'), (e: any) => e.getResponse?.().code === 'PAYMENT_IN_LEDGER');
    await assert.rejects(db.payment.update({ where: { id: deposit.payment.id }, data: { state: 'CANCELLED', cancelledByUserId: boss.user.id, cancelledAt: new Date(), cancellationReason: 'x' } }), /PAYMENT_IN_LEDGER/);
    const direct = (data: object) => db.glJournal.create({ data: { companyId: company.id, periodId: january.id, ruleRevisionId: paid.id, sourceType: 'FINANCE_ENTRY', sourceEventKey: 'FINANCE_ENTRY:DEPOSIT_PAID:' + key(), postingDate: new Date('2026-01-05'), actorUserId: boss.user.id, ...data } });
    await assert.rejects(direct({ reversesJournalId: journals[0]!.id }), /LEDGER_ENTRY_INVALID/); await assert.rejects(direct({ sourceEventKey: 'SOMETHING:' + key() }), /LEDGER_ENTRY_INVALID/);
    const plain = await db.glRuleRevision.create({ data: { companyId: company.id, ruleCode: 'SYN', version: 1, sourceType: 'SYNTHETIC_TEST', evidenceReference: 'Synthetic' } });
    // A deposit never takes the ordinary payment route, even past that route's own lock. The transaction rolls back.
    const ordinary = { ruleRevisionId: plain.id, sourceType: 'SYNTHETIC_TEST', sourceEventKey: 'OPERATIONAL_PAYMENT:' + deposit.payment.id };
    await assert.rejects(direct(ordinary), /OPERATIONAL_GL_WRITER_HOLD/);
    await assert.rejects(db.$transaction(async tx => {
      await tx.$executeRaw`ALTER TABLE gl_journals DISABLE TRIGGER gl_operational_journal_guard`;
      await tx.glJournal.create({ data: { companyId: company.id, periodId: january.id, postingDate: new Date('2026-01-05'), actorUserId: boss.user.id, ...ordinary } });
    }), /LEDGER_ENTRY_INVALID/);
    await assert.rejects(db.$transaction(async tx => {
      const id = key(), scope = { companyId: company.id, journalId: id };
      await tx.glJournal.create({ data: { id, companyId: company.id, periodId: january.id, ruleRevisionId: paid.id, sourceType: 'FINANCE_ENTRY', sourceEventKey: 'FINANCE_ENTRY:DEPOSIT_PAID:' + key(), postingDate: new Date('2026-01-05'), actorUserId: boss.user.id } });
      await tx.glJournalLine.createMany({ data: [{ ...scope, lineNo: 1, accountId: prepaid, side: 'DEBIT', amountSatang: 100n }, { ...scope, lineNo: 2, accountId: bank, side: 'CREDIT', amountSatang: 100n }] });
      await tx.glJournal.update({ where: { id }, data: { sealedAt: new Date() } });
    }), /LEDGER_ENTRY_INVALID/);
    await assert.rejects(db.ledgerEntry.deleteMany({ where: { companyId: company.id } }), /LEDGER_ENTRY_IMMUTABLE/); await assert.rejects(db.ledgerEntry.updateMany({ where: { companyId: company.id, journalId: { not: null } }, data: { amount: '1.00' } }), /LEDGER_ENTRY_INVALID/);
    await assert.rejects(db.$executeRaw`TRUNCATE ledger_entries`, /LEDGER_ENTRY_IMMUTABLE/);

    // A transfer that fails after posting, a deduction and a refund are movements of their own month.
    const invoice = await finance.createInvoice({ auth: clerk.auth }, project.id, { supplierId: supplier.id, supplierReference: key(), invoiceDate: new Date('2026-01-02'), createKey: key(), lines: [{ description: 'Synthetic', amount: new Prisma.Decimal('50.00') }] });
    await finance.submit({ auth: clerk.auth }, invoice.id, invoiceFlow, key()); await finance.approve({ auth: boss.auth }, invoice.id, key(), 'Synthetic');
    deposit = (await call('projects/' + project.id + '/advances', clerk)).advances[0];
    deposit = await step('advances', deposit, 'apply', clerk, { invoiceId: invoice.id, amount: '15.00' });
    await step('advances', deposit, 'refund', clerk, { amount: '5.00', date: today, evidence: await proof('REFUND_PROOF') });
    await step('reimbursements', claim, 'fail', clerk, { reason: 'Bank returned it', evidence: await proof('FAILURE_PROOF') });
    for (const [kind, debit, credit] of [['PETTY_CASH_DRAWN', box, bank], ['PETTY_CASH_EXPENSE', cost, box], ['DEPOSIT_DEDUCTED', owed, prepaid], ['DEPOSIT_REFUNDED', bank, prepaid], ['REIMBURSEMENT_FAILED', bank, owed]] as const) await agree(form(kind, debit, credit));
    page = await look(current);
    assert.deepEqual(status(page).map((r: any) => r.slice(0, 3)), [['DEPOSIT_DEDUCTED', '15', 'READY'], ['DEPOSIT_REFUNDED', '5', 'READY'], ['PETTY_CASH_DRAWN', '500', 'READY'], ['PETTY_CASH_EXPENSE', '39.75', 'READY'], ['REIMBURSEMENT_FAILED', '30.1', 'READY']]);
    assert.equal(page.movements.find((m: any) => m.kind === 'PETTY_CASH_EXPENSE').detail, expense.description);
    sheet = { id: key(), digest: page.digest }; await entry('periods/' + current.id + '/sheets', clerk, sheet);
    // An account taken out of use stops the posting until the sheet is returned.
    await db.glAccount.update({ where: { id: box }, data: { isActive: false } }); await decide(boss, { accept: true }, 'LEDGER_ACCOUNT_INACTIVE'); await db.glAccount.update({ where: { id: box }, data: { isActive: true } });
    page = await decide(boss, { accept: true }); assert.ok(page.movements.every((m: any) => m.status === 'POSTED'));
    const lines = await db.glJournalLine.groupBy({ by: ['accountId', 'side'], where: { companyId: company.id }, _sum: { amountSatang: true } });
    const net = (id: string) => lines.filter(l => l.accountId === id).reduce((sum, l) => sum + (l.side === 'DEBIT' ? 1 : -1) * Number(l._sum.amountSatang), 0);
    assert.deepEqual([bank, box, cost, prepaid, owed].map(net), [-2000 - 3010 - 50000 + 500 + 3010, 50000 - 3975, 3975, 0, 1500]);

    // The month close sees what is still missing: here an approved bill, and for the running month also the open January.
    const close = async (period: { id: string }) => { const view = await send(ledger + '/accounting/books/periods/' + period.id, reader, undefined, 200); return [view.blocks, view.facts.invoicesUnposted, view.facts.movementsWaiting, view.facts.movementsHeld, view.balance.balanced]; };
    assert.deepEqual(await close(january), [['INVOICES_NOT_POSTED'], 1, 0, 0, true]); assert.deepEqual((await close(current))[0], ['PERIOD_NOT_OVER', 'EARLIER_PERIOD_OPEN', 'INVOICES_NOT_POSTED']);

    // A closed period lists late movements as held and takes no more sheets.
    await db.glPeriod.update({ where: { id: january.id }, data: { closedAt: new Date() } });
    const late = await payments.create({ auth: clerk.auth }, project.id, { direction: 'OUTBOUND', supplierId: supplier.id, amount: new Prisma.Decimal('7.00'), paymentDate: new Date('2026-01-06'), createKey: key() }).catch(() => null);
    page = await look(); assert.ok(late === null || page.movements.every((m: any) => m.sourceId !== late.id), 'ordinary supplier payments keep their own route');
    await entry(sheets, clerk, { id: key(), digest: 'b'.repeat(64) }, 'LEDGER_PERIOD_CLOSED');
    assert.equal(await db.auditLog.count({ where: { companyId: company.id, entityType: { startsWith: 'LEDGER_ENTRY_' } } }), 2 * (8 + 3), 'each rule and sheet is prepared once and decided once');

    // A rule may start earlier as long as no posted entry would change its rule.
    await agree(form('DEPOSIT_PAID', prepaid, bank, { effectiveFrom: '2025-12-31' }));
    await entry('rules', clerk, form('DEPOSIT_PAID', cost, bank, { effectiveFrom: '2026-01-05' }), 'LEDGER_RULE_TOO_EARLY');

    // A cancelled deposit payment leaves no deduction to post, and a posted deduction keeps its deposit payment.
    const paidDeposit = async (date: string) => {
      const asked = await call('projects/' + project.id + '/advances', site, { requestKey: key(), supplierId: supplier.id, amount: '3.00', reason: 'Synthetic', recovery: 'INSTALMENTS', recoveryTerms: 'Synthetic', evidence: await proof('QUOTATION', 'DEPOSIT_REQUEST', 'AGREEMENT') });
      const row = await step('advances', await step('advances', asked, 'confirm', manager), 'pay', clerk, { date, paymentMethod: 'Bank transfer' });
      await payments.submit({ auth: clerk.auth }, row.payment.id, paymentFlow, key()); await payments.approve({ auth: boss.auth }, row.payment.id, key(), 'Synthetic');
      return (await call('projects/' + project.id + '/advances', clerk)).advances.find((item: any) => item.id === row.id);
    };
    const waiting = async () => status(await look(current)).filter((r: any) => r[2] !== 'POSTED').map((r: any) => r.slice(0, 3)), stop = (id: string) => payments.cancel({ auth: boss.auth }, id, key(), 'Synthetic');
    const dropped = await paidDeposit(today); await step('advances', dropped, 'apply', clerk, { invoiceId: invoice.id, amount: '3.00' });
    assert.deepEqual(await waiting(), [['DEPOSIT_DEDUCTED', '3', 'READY'], ['DEPOSIT_PAID', '3', 'READY']]);
    await stop(dropped.payment.id); assert.deepEqual(await waiting(), []);
    const kept = await paidDeposit(today); await step('advances', kept, 'apply', clerk, { invoiceId: invoice.id, amount: '3.00' });
    // With the bank account out of use, the deduction posts and the deposit itself does not.
    await db.glAccount.update({ where: { id: bank }, data: { isActive: false } });
    page = await look(current); sheet = { id: key(), digest: page.digest }; await entry('periods/' + current.id + '/sheets', clerk, sheet); await decide(boss, { accept: true });
    await db.glAccount.update({ where: { id: bank }, data: { isActive: true } }); assert.deepEqual(await waiting(), [['DEPOSIT_PAID', '3', 'READY']]);
    await assert.rejects(stop(kept.payment.id), (e: any) => e.getResponse?.().code === 'PAYMENT_IN_LEDGER');
    await assert.rejects(db.payment.update({ where: { id: kept.payment.id }, data: { state: 'CANCELLED', cancelledByUserId: boss.user.id, cancelledAt: new Date(), cancellationReason: 'x' } }), /PAYMENT_IN_LEDGER/);

    // Posting and cancelling the same payment at once: one wins and the other is told to retry, never a server error.
    for (let round = 0; round < 8; round++) {
      const rival = await paidDeposit(today); page = await look(current); sheet = { id: key(), digest: page.digest }; await entry('periods/' + current.id + '/sheets', clerk, sheet);
      const [posted, cancelled] = await Promise.all([fetch(ledger + '/accounting/entries/sheets/' + sheet.id + '/decision', { method: 'POST', body: JSON.stringify({ accept: true, digest: sheet.digest }),
        headers: { 'content-type': 'application/json', cookie: 'erp_session=' + boss.issued.sessionToken, 'x-csrf-token': boss.issued.csrfToken } }).then(r => r.status), stop(rival.payment.id).then(() => 200, (e: any) => e.getStatus?.() ?? String(e))]);
      assert.ok([200, 409].includes(posted) && [200, 409].includes(cancelled) && (posted !== 200 || cancelled !== 200), 'round ' + round + ': posted ' + posted + ', cancelled ' + cancelled);
      if (posted !== 200) await decide(boss, cancelled === 200 ? { accept: false, reason: 'Payment cancelled' } : { accept: true });
    }
    // Other tests check that no role holds these rights by default.
    await db.rolePermission.deleteMany({ where: { role: { companyId: { in: [company.id, other.id] } }, permission: { permissionCode: { startsWith: E } } } });
    console.log('LEDGER_ENTRY_NATIVE_PASS');
  } finally { await held.close(); await app.close(); }
});
