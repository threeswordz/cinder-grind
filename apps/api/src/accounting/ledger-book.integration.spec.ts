import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';
import { OperationalAccountingHeldModule } from './operational-accounting-held.module';

test('ACC-01/ACC-08 accounts, periods, opening balances and month close need two people and stay exact', async () => {
  const held = await NestFactory.create(OperationalAccountingHeldModule, { logger: false, abortOnError: false });
  await held.listen(0, '127.0.0.1');
  try {
    const url = await held.getUrl(), db = held.get(PrismaService), sessions = held.get(SessionService, { strict: false }), tag = randomUUID().slice(0, 8).toUpperCase(), key = () => randomUUID();
    const company = await db.company.create({ data: { companyCode: 'BOK' + tag, companyName: 'Synthetic books company' } }), other = await db.company.create({ data: { companyCode: 'BOX' + tag, companyName: 'Synthetic other company' } });
    const actor = async (label: string, codes: string[], companyId = company.id) => {
      const employee = await db.employee.create({ data: { companyId, employeeCode: label, employeeName: label } });
      const user = await db.user.create({ data: { companyId, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId, roleCode: 'SYN_' + label, roleName: label } }), permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      assert.equal(permissions.length, codes.length);
      await db.rolePermission.createMany({ data: permissions.map(row => ({ roleId: role.id, permissionId: row.id })) });
      await db.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
      return { user, issued: await sessions.create(user) };
    };
    const see = ['accounting.entry.view', 'projects.access_all'], B = 'accounting.books.', all = [...see, B + 'prepare', B + 'approve'];
    // Both hold every right, so only the different-person rule separates them.
    const clerk = await actor('CLERK', all), boss = await actor('BOSS', all), reader = await actor('READER', see), partial = await actor('PARTIAL', ['accounting.entry.view', B + 'prepare']), foreign = await actor('FOREIGN', all, other.id);
    type Actor = typeof clerk;
    const call = async (path: string, who: Actor | null, body?: unknown, expected: number | string = body === undefined || path.endsWith('decision') ? 200 : 201, headers = {}) => {
      const response = await fetch(url + '/accounting/books' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(who ? { cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken } : {}), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), result = await response.json() as any;
      assert.equal(typeof expected === 'string' ? result.code : response.status, expected, path + ' ' + JSON.stringify(result).slice(0, 400));
      return result.data ?? result;
    };
    const ask = (kind: string, content: object, who = clerk, expected?: number | string, id = key()) => call('/requests', who, { id, kind, reference: 'Synthetic letter', ...content }, expected);
    const waiting = async () => (await call('', reader)).requests.find((row: any) => row.state === 'PREPARED');
    const decide = async (body: object, who = boss, expected?: number | string) => { const row = await waiting(); return call('/requests/' + row.id + '/decision', who, { digest: row.digest, ...body }, expected); };

    // Access: session, token, whole-company view and the exact right are all needed.
    const chart = { add: [['1000', 'Bank', 'ASSET'], ['2000', 'Payable', 'LIABILITY'], ['3000', 'Capital', 'EQUITY'], ['5000', 'Cost', 'EXPENSE']].map(([code, name, accountType]) => ({ code, name, accountType })), stop: [], resume: [] };
    assert.equal((await fetch(url + '/accounting/books')).status, 401); await call('', partial, undefined, 403); await ask('ACCOUNTS', chart, reader, 403); await ask('ACCOUNTS', chart, partial, 403);
    await call('/requests', clerk, { id: key(), kind: 'ACCOUNTS', reference: 'x', ...chart }, 403, { 'x-csrf-token': 'wrong' });

    // Accounts: nothing exists until a second person approves; the same request again changes nothing.
    const first = key(); await ask('ACCOUNTS', chart, clerk, 201, first); await ask('ACCOUNTS', chart, clerk, 201, first); await ask('ACCOUNTS', { ...chart, add: chart.add.slice(1) }, clerk, 'IDEMPOTENCY_KEY_REUSED', first); await ask('ACCOUNTS', chart, clerk, 'LEDGER_BOOK_WAITING');
    assert.equal(await db.glAccount.count({ where: { companyId: company.id } }), 0);
    await decide({ accept: true }, clerk, 'LEDGER_SELF_APPROVAL'); await decide({ accept: true }, reader, 403); await decide({ accept: true }, foreign, 'LEDGER_BOOK_NOT_FOUND'); await decide({ accept: true, digest: 'a'.repeat(64) }, boss, 'LEDGER_BOOK_STALE');
    await decide({ accept: false, reason: 'Add the VAT account' }); await decide({ accept: true }).then(() => assert.fail('nothing waits'), () => undefined);
    await ask('ACCOUNTS', { ...chart, add: [...chart.add, { code: '2100', name: 'VAT', accountType: 'LIABILITY' }] });
    let row = await waiting(), books = await decide({ accept: true }); assert.deepEqual(books.accounts.map((a: any) => a.code), ['1000', '2000', '2100', '3000', '5000']);
    books = await call('/requests/' + row.id + '/decision', boss, { accept: true, digest: row.digest }); assert.equal(books.accounts.length, 5); await call('/requests/' + row.id + '/decision', boss, { accept: false, reason: 'Late', digest: row.digest }, 'LEDGER_BOOK_DECIDED');
    const id = (code: string) => books.accounts.find((a: any) => a.code === code).id; await ask('ACCOUNTS', chart, clerk, 'LEDGER_ACCOUNT_EXISTS');
    assert.equal((await call('', foreign)).accounts.length, 0);
    // The database refuses the same changes without an approved request.
    await assert.rejects(db.glAccount.create({ data: { companyId: company.id, code: '9000', name: 'Slip', accountType: 'ASSET' } }), /LEDGER_BOOK_REQUIRED/); await assert.rejects(db.glAccount.update({ where: { id: id('1000') }, data: { isActive: false } }), /LEDGER_BOOK_REQUIRED/);
    await assert.rejects(db.glAccount.update({ where: { id: id('1000') }, data: { name: 'Renamed' } }), /LEDGER_ACCOUNT_IMMUTABLE/); await assert.rejects(db.glPeriod.create({ data: { companyId: company.id, startDate: new Date('2026-01-01'), endDate: new Date('2026-01-31') } }), /LEDGER_BOOK_REQUIRED/);

    // Periods continue from the last one without a gap.
    const month = (n: number) => ({ startDate: '2026-0' + n + '-01', endDate: new Date(Date.UTC(2026, n, 0)).toISOString().slice(0, 10) });
    await ask('PERIODS', { periods: [month(1), month(2)] }); books = await decide({ accept: true }); const [january, february] = books.periods;
    await ask('PERIODS', { periods: [month(4)] }, clerk, 'LEDGER_PERIOD_GAP'); await ask('PERIODS', { periods: [month(3)] }); books = await decide({ accept: true }); assert.equal(books.periods.length, 3);

    // Opening balances: first period, balanced, once.
    const line = (code: string, side: string, amount: string) => ({ accountId: id(code), side, amount }), lines = [line('1000', 'DEBIT', '1000.10'), line('2000', 'CREDIT', '400.05'), line('3000', 'CREDIT', '600.05')];
    await ask('OPENING', { periodId: february.id, lines }, clerk, 'LEDGER_OPENING_PERIOD'); await ask('OPENING', { periodId: january.id, lines: lines.slice(1) }, clerk, 422);
    let page = await call('/periods/' + january.id, reader); assert.deepEqual([page.blocks, page.notes], [[], ['NO_OPENING_BALANCE', 'NO_BANK_MONTH_CHECKED']]);
    await ask('OPENING', { periodId: january.id, lines });
    // An account taken out of use meanwhile stops the approval, until it is back in use.
    await ask('ACCOUNTS', { add: [], stop: [id('3000')], resume: [] }); const decideKind = async (kind: string, body: object, expected?: number | string) => { const wait = (await call('', reader)).requests.find((r: any) => r.state === 'PREPARED' && r.kind === kind); return call('/requests/' + wait.id + '/decision', boss, { digest: wait.digest, ...body }, expected); };
    await decideKind('ACCOUNTS', { accept: true }); await decideKind('OPENING', { accept: true }, 422); await ask('ACCOUNTS', { add: [], stop: [id('3000')], resume: [] }, clerk, 'LEDGER_BOOK_STALE'); await ask('ACCOUNTS', { add: [], stop: [], resume: [id('3000')] }); await decideKind('ACCOUNTS', { accept: true });
    books = await decideKind('OPENING', { accept: true }); assert.equal(books.openingRecorded, true); await ask('OPENING', { periodId: january.id, lines }, clerk, 'LEDGER_OPENING_EXISTS');
    const figures = (view: any) => view.balance.rows.map((r: any) => [r.code, r.opening, r.debit, r.credit, r.closing]), opened = [['1000', '1000.10', '0.00', '0.00', '1000.10'], ['2000', '-400.05', '0.00', '0.00', '-400.05'], ['2100', '0.00', '0.00', '0.00', '0.00'], ['3000', '-600.05', '0.00', '0.00', '-600.05'], ['5000', '0.00', '0.00', '0.00', '0.00']];
    for (const period of [january, february]) assert.deepEqual(figures(await call('/periods/' + period.id, reader)), opened);
    const journal = await db.glJournal.findFirstOrThrow({ where: { companyId: company.id }, include: { lines: true } }); assert.deepEqual([journal.sourceType, journal.actorUserId, journal.lines.length], ['OPENING_BALANCE', boss.user.id, 3]);
    await assert.rejects(db.glRuleRevision.create({ data: { companyId: company.id, ruleCode: 'OPENING_BALANCE', version: 2, sourceType: 'OPENING_BALANCE', evidenceReference: 'x' } }), /LEDGER_BOOK_REQUIRED/);
    await assert.rejects(db.$transaction(async tx => { // complete and balanced, but not what was approved
      const journalId = key(), scope = { companyId: company.id, journalId, amountSatang: 100n };
      await tx.glJournal.create({ data: { id: journalId, companyId: company.id, periodId: january.id, ruleRevisionId: journal.ruleRevisionId, sourceType: 'OPENING_BALANCE', sourceEventKey: 'OPENING_BALANCE:again', postingDate: new Date('2026-01-01'), actorUserId: boss.user.id } });
      await tx.glJournalLine.createMany({ data: [{ ...scope, lineNo: 1, accountId: id('1000'), side: 'DEBIT' }, { ...scope, lineNo: 2, accountId: id('2000'), side: 'CREDIT' }] }); await tx.glJournal.update({ where: { id: journalId }, data: { sealedAt: new Date() } });
    }), /LEDGER_BOOK_INVALID/);

    // Closing: in order, on exactly what was checked, by a second person, for good.
    const later = await call('/periods/' + february.id, reader); assert.deepEqual(later.blocks, ['EARLIER_PERIOD_OPEN']); await ask('CLOSE', { periodId: february.id, review: later.review }, clerk, 'LEDGER_CLOSE_BLOCKED');
    page = await call('/periods/' + january.id, reader); assert.deepEqual([page.blocks, page.notes], [[], ['NO_BANK_MONTH_CHECKED']]); await ask('CLOSE', { periodId: january.id, review: 'b'.repeat(64) }, clerk, 'LEDGER_CLOSE_STALE');
    await ask('CLOSE', { periodId: january.id, review: page.review });
    // The capital account remains in the displayed balance after deactivation
    // because it has a nonzero opening. Totals/IDs alone therefore cannot pin
    // what the checker reviewed. The request must still be pending after refusal.
    const beforeStatus = page;
    await ask('ACCOUNTS', { add: [], stop: [id('3000')], resume: [] });
    await decideKind('ACCOUNTS', { accept: true });
    const inactive = await call('/periods/' + january.id, reader);
    assert.deepEqual(figures(inactive), figures(beforeStatus));
    assert.equal(inactive.balance.rows.find((r: any) => r.code === '3000').isActive, false);
    assert.notEqual(inactive.review, beforeStatus.review);
    await decideKind('CLOSE', { accept: true }, 'LEDGER_CLOSE_STALE');
    assert.equal((await db.glPeriod.findUniqueOrThrow({ where: { id: january.id } })).closedAt, null);
    await ask('ACCOUNTS', { add: [], stop: [], resume: [id('3000')] });
    await decideKind('ACCOUNTS', { accept: true });
    const plain = await db.glRuleRevision.create({ data: { companyId: company.id, ruleCode: 'SYNTHETIC', version: 1, sourceType: 'SYNTHETIC_TEST', evidenceReference: 'x' } });
    await db.$transaction(async tx => { // any entry after the check makes the waiting close out of date
      const journalId = key(), scope = { companyId: company.id, journalId, amountSatang: 2505n };
      await tx.glJournal.create({ data: { id: journalId, companyId: company.id, periodId: january.id, ruleRevisionId: plain.id, sourceType: 'SYNTHETIC_TEST', sourceEventKey: 'SYNTHETIC:' + journalId, postingDate: new Date('2026-01-31'), actorUserId: clerk.user.id } });
      await tx.glJournalLine.createMany({ data: [{ ...scope, lineNo: 1, accountId: id('5000'), side: 'DEBIT' }, { ...scope, lineNo: 2, accountId: id('1000'), side: 'CREDIT' }] }); await tx.glJournal.update({ where: { id: journalId }, data: { sealedAt: new Date() } });
    });
    await decide({ accept: true }, boss, 'LEDGER_CLOSE_STALE'); await assert.rejects(db.glPeriod.update({ where: { id: january.id }, data: { closedAt: new Date() } }), /LEDGER_BOOK_REQUIRED/); await decide({ accept: false, reason: 'New entry' });
    page = await call('/periods/' + january.id, reader); assert.deepEqual(figures(page)[0], ['1000', '1000.10', '0.00', '25.05', '975.05']); assert.deepEqual([page.balance.totalDebit, page.balance.totalCredit, page.balance.balanced], ['25.05', '25.05', true]);
    await ask('CLOSE', { periodId: january.id, review: page.review }); await decide({ accept: true }, clerk, 'LEDGER_SELF_APPROVAL'); row = await waiting();
    const rush = await Promise.all([1, 2].map(() => fetch(url + '/accounting/books/requests/' + row.id + '/decision', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + boss.issued.sessionToken, 'x-csrf-token': boss.issued.csrfToken }, body: JSON.stringify({ accept: true, digest: row.digest }) }).then(r => r.status)));
    assert.ok(rush.includes(200) && rush.every(code => code === 200 || code === 409), String(rush)); books = await call('', reader); assert.deepEqual(books.periods.map((p: any) => p.closedAt !== null), [true, false, false]);
    await ask('CLOSE', { periodId: january.id, review: page.review }, clerk, 'LEDGER_PERIOD_CLOSED');
    assert.deepEqual(figures(await call('/periods/' + february.id, reader))[0], ['1000', '975.05', '0.00', '0.00', '975.05']); assert.deepEqual((await call('/periods/' + february.id, reader)).blocks, []);
    await call('/periods/' + january.id, foreign, undefined, 'LEDGER_PERIOD_NOT_FOUND');

    // History is permanent, and an approval that did nothing cannot be saved.
    await assert.rejects(db.ledgerBookRequest.deleteMany({ where: { companyId: company.id } }), /LEDGER_BOOK_IMMUTABLE/); await assert.rejects(db.$executeRaw`TRUNCATE ledger_book_requests`, /LEDGER_BOOK_IMMUTABLE/);
    await assert.rejects(db.ledgerBookRequest.update({ where: { id: row.id }, data: { reference: 'Other' } }), /LEDGER_BOOK_INVALID/);
    await ask('PERIODS', { periods: [month(4)] }); row = await waiting(); const approve = (userId: string) => db.ledgerBookRequest.update({ where: { id: row.id }, data: { state: 'APPROVED', decidedByUserId: userId, decidedAt: new Date() } });
    await assert.rejects(approve(boss.user.id), /LEDGER_BOOK_INCOMPLETE/); await assert.rejects(approve(clerk.user.id), /facts_check/);
    const log = await db.auditLog.groupBy({ by: ['action'], where: { companyId: company.id, entityType: 'LEDGER_BOOK_REQUEST' }, _count: true, orderBy: { action: 'asc' } }); assert.deepEqual(log.map(x => [x.action, x._count]), [['APPROVE', 9], ['PREPARE', 12], ['RETURN', 2]]);
    // Other tests check that no role holds these rights by default.
    await db.rolePermission.deleteMany({ where: { role: { companyId: { in: [company.id, other.id] } }, permission: { permissionCode: { startsWith: 'accounting.' } } } });
    console.log('LEDGER_BOOK_NATIVE_PASS');
  } finally { await held.close(); }
});
