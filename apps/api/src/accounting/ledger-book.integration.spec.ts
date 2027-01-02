import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { inflateRawSync } from 'node:zlib';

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

/** Every sheet of the Excel file as rows of cell texts and numbers, read back from the ZIP bytes. */
function sheetsOf(bytes: Buffer): Record<string, string[][]> {
  const files = new Map<string, string>();
  for (let at = 0; bytes.readUInt32LE(at) === 0x04034b50;) {
    const size = bytes.readUInt32LE(at + 18), name = bytes.readUInt16LE(at + 26), from = at + 30 + name;
    files.set(bytes.subarray(at + 30, from).toString(), inflateRawSync(bytes.subarray(from, from + size)).toString()); at = from + size;
  }
  const names = [...files.get('xl/workbook.xml')!.matchAll(/<sheet name="([^"]+)"/g)].map(m => m[1]!);
  return Object.fromEntries(names.map((name, i) => [name, [...files.get('xl/worksheets/sheet' + (i + 1) + '.xml')!.matchAll(/<row r="\d+">(.*?)<\/row>/gs)].slice(1)
    .map(row => [...row[1]!.matchAll(/<c [^>]*>(?:<is><t[^>]*>(.*?)<\/t><\/is>|<v>(.*?)<\/v>)<\/c>/gs)].map(cell => cell[1] ?? cell[2]!))]));
}

test('ACC-08 period profit and loss and balance schedules come from sealed entries of one company and tie out', async () => {
  const held = await NestFactory.create(OperationalAccountingHeldModule, { logger: false, abortOnError: false });
  await held.listen(0, '127.0.0.1');
  try {
    const url = await held.getUrl(), db = held.get(PrismaService), sessions = held.get(SessionService, { strict: false }), tag = randomUUID().slice(0, 8).toUpperCase(), key = () => randomUUID();
    const company = await db.company.create({ data: { companyCode: 'STM' + tag, companyName: 'Synthetic statement company' } }), other = await db.company.create({ data: { companyCode: 'STX' + tag, companyName: 'Synthetic other company' } });
    const actor = async (label: string, codes: string[], companyId = company.id) => {
      const employee = await db.employee.create({ data: { companyId, employeeCode: label, employeeName: label } });
      const user = await db.user.create({ data: { companyId, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId, roleCode: 'SYN_' + label, roleName: label } }), permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      await db.rolePermission.createMany({ data: permissions.map(row => ({ roleId: role.id, permissionId: row.id })) });
      await db.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
      return { user, issued: await sessions.create(user) };
    };
    const see = ['accounting.entry.view', 'projects.access_all'], B = 'accounting.books.', all = [...see, B + 'prepare', B + 'approve'];
    const clerk = await actor('CLERK', all), boss = await actor('BOSS', all), reader = await actor('READER', see), projectOnly = await actor('PROJECTONLY', ['accounting.entry.view']), foreign = await actor('FOREIGN', all, other.id);
    type Actor = typeof clerk;
    const get = (path: string, who: Actor | null) => fetch(url + '/accounting/books' + path, { headers: who ? { cookie: 'erp_session=' + who.issued.sessionToken } : {} });
    const read = async (path: string, who: Actor | null = reader, status = 200) => { const response = await get(path, who), result = await response.json() as any; assert.equal(response.status, status, path + ' ' + JSON.stringify(result).slice(0, 300)); return result.data ?? result; };
    const change = async (kind: string, content: object) => {
      const send = (path: string, who: Actor, body: object) => fetch(url + '/accounting/books' + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken }, body: JSON.stringify(body) }).then(async r => { const result = await r.json() as any; assert.ok(r.ok, JSON.stringify(result)); return result.data; });
      const books = await send('/requests', clerk, { id: key(), kind, reference: 'Synthetic letter', ...content }), row = books.requests.find((x: any) => x.state === 'PREPARED');
      return send('/requests/' + row.id + '/decision', boss, { accept: true, digest: row.digest });
    };
    let books = await change('ACCOUNTS', { add: [['1000', 'Bank', 'ASSET'], ['2000', 'Payable', 'LIABILITY'], ['3000', 'Capital', 'EQUITY'], ['4000', '=Sales', 'REVENUE'], ['5000', 'Cost', 'EXPENSE']].map(([code, name, accountType]) => ({ code, name, accountType })), stop: [], resume: [] });
    const id = (code: string) => books.accounts.find((a: any) => a.code === code).id as string;
    const periods = (await change('PERIODS', { periods: [{ startDate: '2026-01-01', endDate: '2026-01-31' }, { startDate: '2026-02-01', endDate: '2026-02-28' }] })).periods, [january, february] = periods;
    await change('OPENING', { periodId: january.id, lines: [{ accountId: id('1000'), side: 'DEBIT', amount: '1000.10' }, { accountId: id('3000'), side: 'CREDIT', amount: '1000.10' }] });
    const customer = await db.customer.create({ data: { companyId: company.id, customerCode: 'C' + tag, customerName: 'Synthetic customer' } });
    const project = await db.project.create({ data: { companyId: company.id, customerId: customer.id, projectCode: 'P-' + tag, projectName: 'Synthetic project', contractValue: '1000.00', plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2026-12-31') } });
    const rule = await db.glRuleRevision.create({ data: { companyId: company.id, ruleCode: 'SYNTHETIC', version: 1, sourceType: 'SYNTHETIC_TEST', evidenceReference: 'x' } });
    const entry = async (periodId: string, date: string, debit: string, credit: string, satang: bigint, extra: { reverses?: string; seal?: boolean } = {}) => {
      const journalId = key(), scope = { companyId: company.id, journalId, amountSatang: satang };
      await db.$transaction(async tx => {
        await tx.glJournal.create({ data: { id: journalId, companyId: company.id, periodId, ruleRevisionId: rule.id, sourceType: 'SYNTHETIC_TEST', sourceEventKey: 'SYNTHETIC:' + journalId, postingDate: new Date(date), actorUserId: clerk.user.id, ...(extra.reverses ? { reversesJournalId: extra.reverses } : {}) } });
        await tx.glJournalLine.createMany({ data: [{ ...scope, lineNo: 1, accountId: id(debit), side: 'DEBIT', ...(extra.reverses ? {} : { projectId: project.id }) }, { ...scope, lineNo: 2, accountId: id(credit), side: 'CREDIT', ...(extra.reverses ? { projectId: project.id } : {}) }] });
        if (extra.seal !== false) await tx.glJournal.update({ where: { id: journalId }, data: { sealedAt: new Date() } });
      });
      return journalId;
    };
    const large = 123456789012345n;
    await entry(january.id, '2026-01-01', '1000', '4000', 20000n); const wrong = await entry(january.id, '2026-01-15', '5000', '1000', 7500n); await entry(january.id, '2026-01-20', '1000', '5000', 7500n, { reverses: wrong });
    await entry(january.id, '2026-01-31', '5000', '2000', large); await entry(february.id, '2026-02-01', '1000', '4000', 333n);
    const path = (periodId: string) => '/periods/' + periodId + '/statements';
    // Identity and access: session, whole-company view and the same Company are all needed.
    assert.equal((await get(path(january.id), null)).status, 401); await read(path(january.id), projectOnly, 403); assert.equal((await read(path(january.id), foreign, 404)).code, 'LEDGER_PERIOD_NOT_FOUND');
    assert.equal((await get(path(january.id) + '/workbook?review=' + 'a'.repeat(64), foreign)).status, 404); assert.equal((await get(path(january.id) + '/workbook?review=' + 'a'.repeat(64), projectOnly)).status, 403);

    const jan = await read(path(january.id)), trialView = await read('/periods/' + january.id);
    assert.deepEqual([jan.companyId, jan.currency, jan.official, jan.review], [company.id, 'THB', false, trialView.review]); assert.deepEqual(jan.trialBalance, trialView.balance);
    assert.deepEqual([jan.profitAndLoss.revenueTotal, jan.profitAndLoss.expenseTotal, jan.profitAndLoss.result], ['200.00', '1234567890123.45', '-1234567889923.45']);
    assert.deepEqual(jan.profitAndLoss.expense.map((x: any) => [x.debit, x.credit, x.amount]), [['1234567890198.45', '75.00', '1234567890123.45']]);
    assert.deepEqual([jan.position.assetTotal, jan.position.liabilityTotal, jan.position.equityTotal, jan.position.broughtForward, jan.position.notTransferred, jan.position.difference, jan.position.tied],
      ['1200.10', '1234567890123.45', '1000.10', '0.00', '-1234567889923.45', '0.00', true]);
    assert.deepEqual(jan.sources, [{ sourceType: 'SYNTHETIC_TEST', journals: 4, debit: '1234567890473.45', credit: '1234567890473.45' }]);
    assert.ok(jan.limitations.includes('PERIOD_OPEN'));
    // February: January's result is brought forward, not called retained earnings, and the opening entry is never a movement.
    const feb = await read(path(february.id));
    assert.deepEqual([feb.profitAndLoss.result, feb.position.broughtForward, feb.position.notTransferred, feb.position.assetTotal, feb.position.tied], ['3.33', '-1234567889923.45', '-1234567889920.12', '1203.43', true]);
    assert.deepEqual(feb.sources.map((x: any) => x.journals), [1]); assert.ok(feb.blocks.includes('EARLIER_PERIOD_OPEN'));
    // The database will not keep an entry that was never sealed, so it cannot reach any figure.
    await assert.rejects(entry(january.id, '2026-01-10', '5000', '1000', 999n, { seal: false }), /GL_/); assert.deepEqual((await read(path(january.id))).profitAndLoss, jan.profitAndLoss);
    // A stopped account keeps its history in the figures.
    await change('ACCOUNTS', { add: [], stop: [id('4000')], resume: [] });
    const stopped = await read(path(january.id)); assert.deepEqual([stopped.profitAndLoss.revenueTotal, stopped.profitAndLoss.revenue[0].isActive], ['200.00', false]); assert.notEqual(stopped.review, jan.review);

    // Excel: only for the figures on screen, with every line, and each download recorded.
    const file = (periodId: string, review: unknown) => get(path(periodId) + '/workbook' + (review === undefined ? '' : '?review=' + review), reader);
    assert.equal((await file(january.id, undefined)).status, 422); assert.equal((await file(january.id, 'x')).status, 422);
    const stale = await file(january.id, jan.review); assert.deepEqual([stale.status, ((await stale.json()) as any).code], [409, 'LEDGER_REPORT_STALE']);
    assert.equal(await db.auditLog.count({ where: { companyId: company.id, entityType: 'LEDGER_BOOK_STATEMENT' } }), 0);
    const response = await file(january.id, stopped.review), bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(response.status, 200); assert.match(response.headers.get('content-disposition')!, /filename="ledger-2026-01-01-2026-01-31\.xlsx"/); assert.equal(response.headers.get('cache-control'), 'private, no-store');
    const sheets = sheetsOf(bytes), [about, trial, result, position, sources, journal] = Object.values(sheets);
    assert.equal(Object.keys(sheets).length, 6); assert.ok(about!.some(row => row[1] === 'Synthetic statement company') && about!.some(row => row[1] === stopped.review));
    assert.equal(trial!.length, 6); assert.ok(result!.some(row => row.includes('=Sales (not in use)') && row.includes('200.00')) && result!.some(row => row.includes('-1234567889923.45')));
    assert.ok(position!.some(row => row.includes('1200.10'))); assert.deepEqual(sources!.map(row => row[0]), ['SYNTHETIC_TEST']);
    assert.equal(journal!.length, 8); assert.ok(journal!.some(row => row.includes('P-' + tag)) && journal!.some(row => row.includes(wrong) && row.length >= 8));
    const log = await db.auditLog.findMany({ where: { companyId: company.id, entityType: 'LEDGER_BOOK_STATEMENT' } });
    assert.deepEqual(log.map(x => [x.action, x.entityId, x.actorUserId, (x.newValues as any).lines, (x.newValues as any).sha256]), [['DOWNLOAD', january.id, reader.user.id, 8, createHash('sha256').update(bytes).digest('hex')]]);
    // A new entry after reading makes the earlier figures out of date.
    await entry(january.id, '2026-01-05', '1000', '3000', 1n); assert.equal((await file(january.id, stopped.review)).status, 409);
    // Other tests check that no role holds these rights by default.
    await db.rolePermission.deleteMany({ where: { role: { companyId: { in: [company.id, other.id] } }, permission: { permissionCode: { startsWith: 'accounting.' } } } });
    console.log('LEDGER_STATEMENTS_NATIVE_PASS');
  } finally { await held.close(); }
});
