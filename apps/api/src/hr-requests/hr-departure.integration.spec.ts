import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { chequeToday } from '../finance/payment-cheque-contract';
import { PrismaService } from '../prisma/prisma.service';

test('KOH-08 a leaving employee: returns checked, summary approved by a second person, access ends on time', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService), tag = randomUUID().slice(0, 8).toUpperCase(), key = () => randomUUID();
    const company = await db.company.create({ data: { companyCode: 'LV' + tag, companyName: 'Synthetic leaving company' } }), companyId = company.id, granter = await db.user.create({ data: { companyId, email: 'by' + tag + '@example.invalid', displayName: 'By', passwordHash: 'x' } });
    const actor = async (label: string, codes: string[], grant = false) => {
      const employee = await db.employee.create({ data: { companyId, employeeCode: label, employeeName: label } }), user = await db.user.create({ data: { companyId, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId, roleCode: 'SYN_' + label, roleName: label } }), permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } }); assert.equal(permissions.length, codes.length);
      await db.rolePermission.createMany({ data: permissions.map(p => ({ roleId: role.id, permissionId: p.id })) }); await db.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
      if (grant) await db.hrCompanyAccess.create({ data: { companyId, userId: user.id, category: 'employment', reasonCode: 'OWNER_APPROVED_SCOPE', updatedByUserId: granter.id } });
      await db.$transaction(async tx => { const row = await tx.hrEmployment.create({ data: { companyId, employeeId: employee.id } });
        await tx.hrEmploymentRevision.create({ data: { companyId, employmentId: row.id, version: 1, payBasis: 'MONTHLY', employmentForm: 'PERMANENT', siteKind: 'OFFICE', startDate: new Date('2025-01-01'), ciphertext: '{}', actorUserId: user.id } }); await tx.hrEmployment.update({ where: { id: row.id }, data: { currentVersion: 1 } }); });
      return { employeeId: employee.id, user, issued: await sessions.create(user) };
    };
    const view = 'hr.employment.view', manage = 'hr.employment.manage', access = 'hr.departure.access', approve = 'hr.departure.approve', check = 'hr.request.view';
    const koh = await actor('KOH', [view, manage, check], true), nancy = await actor('NANCY', [view, manage, access, approve], true), store = await actor('STORE', [check]), leaver = await actor('LEAVER', [check, view, manage, access, approve], true), second = await actor('SECOND', [check]), noGrant = await actor('NOGRANT', [view, manage, access, approve]);
    type Actor = typeof koh;
    const call = async (path: string, who: Actor | null, body?: unknown, expected: number | string = body === undefined ? 200 : 0, issued = who?.issued) => {
      const response = await fetch(base + '/hr' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(issued ? { cookie: 'erp_session=' + issued.sessionToken, 'x-csrf-token': issued.csrfToken } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json() as any, shown = path + ' ' + response.status + ' ' + JSON.stringify(result).slice(0, 300); if (typeof expected === 'string') assert.equal(result.code, expected, shown); else assert.ok(expected ? response.status === expected : response.ok, shown); return result.data ?? result;
    };
    const root = '/companies/' + companyId, all = root + '/departures', one = (page: any, id: string) => page.items.find((item: any) => item.id === id), tomorrow = new Date(Date.parse(chequeToday()) + 86_400_000).toISOString().slice(0, 10);
    const body = { id: key(), employeeId: leaver.employeeId, lastDay: tomorrow, endTime: '17:00', reason: 'Resigned' }, step = (id: string, who: Actor, name: string, expectedVersion: number, extra: object = {}, expected?: number | string) => call(all + '/' + id + '/step', who, { step: name, expectedVersion, ...extra }, expected);

    // Only HR of this company starts it, never for themselves, and once.
    await call(all, null, undefined, 401); await call(all, store, undefined, 403); await call(all, noGrant, undefined, 'HR_NOT_FOUND'); await call(all, leaver, body, 'HR_DEPARTURE_OWN'); await call(all, koh, body); let page = await call(all, koh, body); assert.equal(page.items.length, 1);
    await call(all, koh, { ...body, reason: 'Other' }, 'IDEMPOTENCY_KEY_REUSED'); await call(all, koh, { ...body, id: key() }, 'HR_DEPARTURE_EXISTS'); assert.deepEqual([one(page, body.id).lastDay, one(page, body.id).steps, page.staff.some((row: any) => row.employeeCode === 'LEAVER')], [tomorrow, ['CHECK', 'SEND', 'CANCEL'], false]);

    // Each return is answered by the person responsible, who sees nothing else.
    const tool = { id: key(), kind: 'ASSET', detail: 'Drill and keys', checkerUserId: store.user.id }, paper = { id: key(), kind: 'DOCUMENT', detail: 'Leaving form', checkerUserId: second.user.id }, checks = all + '/' + body.id + '/checks';
    await call(checks, koh, { ...tool, checkerUserId: leaver.user.id }, 422); await call(checks, koh, tool); await call(checks, koh, tool); page = await call(checks, koh, paper); assert.equal(one(page, body.id).checks.length, 2); assert.deepEqual(one(page, body.id).steps, ['CHECK', 'CANCEL']);
    await step(body.id, koh, 'SEND', 1, { lines: [] }, 'HR_DEPARTURE_UNCHECKED'); const mine = await call('/departure-checks', store); assert.deepEqual(mine.items.map((item: any) => [item.employeeCode, item.detail]), [['LEAVER', 'Drill and keys']]); assert.deepEqual(Object.keys(mine.items[0]).sort(), ['detail', 'employeeCode', 'employeeName', 'id', 'kind', 'lastDay', 'note', 'state']);
    await call('/departure-checks/' + tool.id, second, { state: 'CONFIRMED' }, 'HR_DEPARTURE_NOT_FOUND'); await call(root + '/departure-checks/' + tool.id, koh, { state: 'CONFIRMED' }, 422); await call('/departure-checks/' + tool.id, store, { state: 'PROBLEM' }, 422);
    await call('/departure-checks/' + tool.id, store, { state: 'PROBLEM', note: 'Keys missing' }); assert.equal((await call('/departure-checks/' + tool.id, store, { state: 'PROBLEM', note: 'Keys missing' })).items.length, 1); await call(root + '/departure-checks/' + paper.id, koh, { state: 'REMOVED', note: 'Not needed' });

    // Access ends at the confirmed minute, does not wait for the returns, and needs a second person.
    const before = await db.userSession.findUniqueOrThrow({ where: { id: leaver.issued.sessionId } }), endsAt = new Date(tomorrow + 'T17:00:00+07:00');
    await step(body.id, koh, 'ACCESS', 1, {}, 'PERMISSION_DENIED'); await step(body.id, leaver, 'ACCESS', 1, {}, 'HR_DEPARTURE_OWN'); await step(body.id, nancy, 'ACCESS', 1); await step(body.id, nancy, 'ACCESS', 1);
    const capped = await db.userSession.findUniqueOrThrow({ where: { id: leaver.issued.sessionId } }); assert.equal(capped.expiresAt.getTime(), Math.min(before.expiresAt.getTime(), endsAt.getTime())); await call('/departure-checks', leaver);
    const long = await db.userSession.create({ data: { userId: leaver.user.id, tokenHash: 'a'.repeat(56) + tag, csrfTokenHash: 'b'.repeat(64), expiresAt: new Date(endsAt.getTime() + 9e8) } }); assert.equal(long.expiresAt.getTime(), endsAt.getTime()); const other = await db.userSession.create({ data: { userId: store.user.id, tokenHash: 'c'.repeat(56) + tag, csrfTokenHash: 'b'.repeat(64), expiresAt: new Date(endsAt.getTime() + 9e8) } }); assert.ok(other.expiresAt > endsAt);

    // Koh consolidates; a different person approves. A returned summary can be corrected and sent again.
    const lines = [{ detail: 'Lost keys', owedBy: 'EMPLOYEE', amount: '300' }, { detail: 'Fuel receipts', owedBy: 'COMPANY', amount: '120.50' }];
    page = await step(body.id, koh, 'SEND', 2, { lines }); await step(body.id, koh, 'SEND', 2, { lines }); await step(body.id, koh, 'SEND', 2, { lines: [{ ...lines[0], detail: 'Different' }, lines[1]] }, 'HR_DEPARTURE_CHANGED'); assert.equal(one(page, body.id).balance, '-179.50');
    await step(body.id, koh, 'APPROVE', 3, {}, 'PERMISSION_DENIED'); await step(body.id, leaver, 'APPROVE', 3, {}, 'HR_DEPARTURE_OWN'); await call('/departure-checks/' + tool.id, store, { state: 'CONFIRMED' }, 'HR_DEPARTURE_CHECK_CLOSED'); await step(body.id, nancy, 'RETURN', 3, { note: 'Keys were found' });
    await call('/departure-checks/' + tool.id, store, { state: 'CONFIRMED' }); await step(body.id, koh, 'SEND', 4, { lines: [lines[1]] }); page = await step(body.id, nancy, 'APPROVE', 5); await step(body.id, nancy, 'APPROVE', 5); assert.deepEqual([one(page, body.id).state, one(page, body.id).balance, one(page, body.id).steps], ['APPROVED', '120.50', []]);
    await step(body.id, nancy, 'CANCEL', 6, { note: 'x' }, 'HR_DEPARTURE_CHANGED');
    // Every summary that was decided stays as it was, even after a corrected one replaced it.
    assert.deepEqual(one(page, body.id).history.map((h: any) => [h.outcome, h.note, h.lines.map((l: any) => l.detail), h.balance, h.summaryBy.displayName, h.decidedBy.displayName]),
      [['RETURNED', 'Keys were found', ['Lost keys', 'Fuel receipts'], '-179.50', 'KOH', 'NANCY'], ['APPROVED', null, ['Fuel receipts'], '120.50', 'KOH', 'NANCY']]);
    await assert.rejects(db.$executeRaw`UPDATE hr_departure_decisions SET note='x'`, /HR_DEPARTURE_IMMUTABLE/); await assert.rejects(db.$executeRaw`DELETE FROM hr_departure_decisions`, /HR_DEPARTURE_IMMUTABLE/); await assert.rejects(db.$executeRaw`TRUNCATE hr_departure_decisions`, /HR_DEPARTURE_IMMUTABLE/);
    await assert.rejects(db.$executeRaw`INSERT INTO hr_departure_decisions (company_id, departure_id, departure_version, outcome, summary, summary_by_user_id, decided_by_user_id, decided_at) SELECT company_id, departure_id, 99, outcome, summary, summary_by_user_id, decided_by_user_id, decided_at FROM hr_departure_decisions LIMIT 1`, /HR_DEPARTURE_IMMUTABLE/);
    await assert.rejects(db.hrDeparture.update({ where: { id: body.id }, data: { summary: [], version: 7 } }), /HR_DEPARTURE_INVALID/); await assert.rejects(db.hrDepartureCheck.delete({ where: { id: tool.id } }), /HR_DEPARTURE_IMMUTABLE/); await assert.rejects(db.$executeRaw`TRUNCATE hr_departures CASCADE`, /HR_DEPARTURE_IMMUTABLE/);

    // A past last day closes access at once: the open session stops and a new login does not bring it back.
    const gone = { id: key(), employeeId: second.employeeId, lastDay: '2026-01-05', endTime: '17:00', reason: 'Left' }; await call(all, nancy, gone); await step(gone.id, nancy, 'ACCESS', 1, {}, 'HR_DEPARTURE_SECOND_PERSON'); await step(gone.id, nancy, 'CANCEL', 1, { note: 'Koh records it' });
    const again = { ...gone, id: key() }; await call(all, koh, again); await call('/departure-checks', second); await step(again.id, nancy, 'ACCESS', 1); await call('/departure-checks', second, undefined, 401); const late = await sessions.create(second.user); await call('/departure-checks', second, undefined, 401, late);
    // Only the person who controls access can undo it; after that a new login works again.
    await step(again.id, koh, 'CANCEL', 2, { note: 'Mistake' }, 'PERMISSION_DENIED'); await step(again.id, nancy, 'CANCEL', 2, { note: 'Wrong person' }); await call('/departure-checks', second, undefined, 200, await sessions.create(second.user));
    const log = await db.auditLog.findMany({ where: { companyId, entityType: 'HR_DEPARTURE' } }); assert.equal(log.length, 16); assert.ok(!/Lost keys|300|Keys missing/.test(JSON.stringify(log.map(row => row.newValues))), 'amounts and notes stay out of the general log');
    // Approving the summary first must not strand an open login: access can still be closed afterwards.
    const third = await actor('THIRD', [check]), after = { id: key(), employeeId: third.employeeId, lastDay: '2026-01-05', endTime: '17:00', reason: 'Left' };
    await call(all, koh, after); await step(after.id, koh, 'SEND', 1, { lines: [] }); page = await step(after.id, nancy, 'APPROVE', 2); assert.deepEqual(one(page, after.id).steps, ['ACCESS']); await call('/departure-checks', third);
    page = await step(after.id, nancy, 'ACCESS', 3); await step(after.id, nancy, 'ACCESS', 3); assert.deepEqual([one(page, after.id).state, one(page, after.id).steps], ['APPROVED', []]); await call('/departure-checks', third, undefined, 401);
    await step(after.id, nancy, 'CANCEL', 4, { note: 'x' }, 'HR_DEPARTURE_CHANGED');

    // A session written straight to the database while access is being closed escapes the stored limit, so every request checks the cutoff too.
    const raced = await actor('RACED', [check]), racedEnd = { id: key(), employeeId: raced.employeeId, lastDay: '2026-01-05', endTime: '17:00', reason: 'Left' }, token = 'raced-session-token-' + key();
    await call(all, koh, racedEnd);
    let release!: () => void, written!: () => void; const hold = new Promise<void>(resolve => { release = resolve; }), inserted = new Promise<void>(resolve => { written = resolve; });
    const direct = db.$transaction(async tx => { await tx.userSession.create({ data: { userId: raced.user.id, tokenHash: createHash('sha256').update(token).digest('hex'), csrfTokenHash: 'c'.repeat(64), expiresAt: new Date(Date.now() + 3_600_000) } }); written(); await hold; }, { timeout: 20_000 });
    await inserted; await step(racedEnd.id, nancy, 'ACCESS', 1); release(); await direct;
    assert.ok((await db.userSession.findUniqueOrThrow({ where: { tokenHash: createHash('sha256').update(token).digest('hex') } })).expiresAt.getTime() > Date.now(), 'the stored limit was missed');
    await call('/departure-checks', raced, undefined, 401, { ...raced.issued, sessionToken: token });
    console.log('HR_DEPARTURE_NATIVE_PASS');
  } finally { await app.close(); }
});
