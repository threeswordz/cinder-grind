import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';

test('KOH-04 an employee sees their own time and asks HR for corrections', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService), tag = randomUUID().slice(0, 8).toUpperCase(), key = () => randomUUID();
    const company = await db.company.create({ data: { companyCode: 'LV' + tag, companyName: 'Synthetic leaving company' } }), companyId = company.id, granter = await db.user.create({ data: { companyId, email: 'by' + tag + '@example.invalid', displayName: 'By', passwordHash: 'x' } });
    const actor = async (label: string, codes: string[], grant = false, siteKind = 'OFFICE') => {
      const employee = await db.employee.create({ data: { companyId, employeeCode: label, employeeName: label } }), user = await db.user.create({ data: { companyId, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId, roleCode: 'SYN_' + label, roleName: label } }), permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } }); assert.equal(permissions.length, codes.length);
      await db.rolePermission.createMany({ data: permissions.map(p => ({ roleId: role.id, permissionId: p.id })) }); await db.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
      if (grant) await db.hrCompanyAccess.create({ data: { companyId, userId: user.id, category: 'employment', reasonCode: 'OWNER_APPROVED_SCOPE', updatedByUserId: granter.id } });
      await db.$transaction(async tx => { const row = await tx.hrEmployment.create({ data: { companyId, employeeId: employee.id } });
        await tx.hrEmploymentRevision.create({ data: { companyId, employmentId: row.id, version: 1, payBasis: 'MONTHLY', employmentForm: 'PERMANENT', siteKind, startDate: new Date('2025-01-01'), ciphertext: '{}', actorUserId: user.id } }); await tx.hrEmployment.update({ where: { id: row.id }, data: { currentVersion: 1 } }); });
      return { employeeId: employee.id, user, issued: await sessions.create(user) };
    };
    const see = 'hr.request.view', self = 'hr.request.self', hr = 'hr.request.hr';
    const koh = await actor('KOH', [see, self, hr], true), nancy = await actor('NANCY', [see, hr], true), office = await actor('OFFICE', [see, self]), foreman = await actor('FOREMAN', [see, 'hr.request.foreman'], false, 'SITE'), manager = await actor('PM', [see, 'hr.request.pm']), noGrant = await actor('NOGRANT', [see, hr]), nobody = await actor('NOBODY', ['finance.ap.view']);
    type Actor = typeof koh;
    const call = async (path: string, who: Actor | null, body?: unknown, expected: number | string = body === undefined ? 200 : 0, issued = who?.issued) => {
      const response = await fetch(base + '/hr' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(issued ? { cookie: 'erp_session=' + issued.sessionToken, 'x-csrf-token': issued.csrfToken } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json() as any, shown = path + ' ' + response.status + ' ' + JSON.stringify(result).slice(0, 300); if (typeof expected === 'string') assert.equal(result.code, expected, shown); else assert.ok(expected ? response.status === expected : response.ok, shown); return result.data ?? result;
    };
    const customer = await db.customer.create({ data: { companyId, customerCode: tag, customerName: 'Synthetic' } }), project = await db.project.create({ data: { companyId, customerId: customer.id, projectCode: 'P' + tag, projectName: 'Synthetic site', contractValue: '1', plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2026-12-31') } });
    // The old version of the time sheet must not count, a sheet still being written is marked, and nobody else's lines appear.
    const sheet = async (projectId: string | null, periodStart: string, versions: { state: string; lines: [{ employeeId: string }, string, number, number][] }[]) => { const id = key();
      for (const [i, { state, lines }] of versions.entries()) await db.$transaction(async tx => { if (!i) await tx.hrAttendanceBatch.create({ data: { id, companyId, projectId, scopeKey: projectId ?? 'OFFICE', periodStart: new Date(periodStart) } }); const revision = await tx.hrAttendanceRevision.create({ data: { companyId, batchId: id, version: i + 1, state, action: projectId ? 'CREATE' : 'OFFICE_SAVE', actorUserId: koh.user.id, reason: 'Synthetic' } });
        for (const [who, date, startMinute, endMinute] of lines) await tx.hrAttendanceLine.create({ data: { companyId, revisionId: revision.id, employeeId: who.employeeId, employmentRevisionId: (await tx.hrEmploymentRevision.findFirstOrThrow({ where: { employment: { employeeId: who.employeeId } } })).id, workDate: new Date(date), startMinute, endMinute, workType: 'Synthetic' } });
        await tx.hrAttendanceBatch.update({ where: { id }, data: { currentVersion: i + 1 } }); }); };
    await sheet(null, '2026-01-01', [{ state: 'SUBMITTED', lines: [[office, '2026-01-05', 480, 1000]] }, { state: 'SUBMITTED', lines: [[office, '2026-01-05', 480, 1020], [koh, '2026-01-05', 480, 1020]] }]); await sheet(project.id, '2026-01-16', [{ state: 'DRAFT', lines: [[foreman, '2026-01-20', 480, 720]] }]); await sheet(null, '2026-02-01', [{ state: 'SUBMITTED', lines: [[office, '2026-02-02', 480, 1020]] }]);
    const all = '/corrections', mine = (who: Actor | null, expected?: number, month = '2026-01') => call(all + '/attendance?month=' + month, who, undefined, expected);
    await mine(null, 401); await mine(nobody, 403); await mine(manager, 403); await mine(nancy, 403); await mine(office, 422, '2026-13');
    const time = async (who: Actor) => { const page = await mine(who); return [page.rows.map((row: any) => [row.workDate, row.endMinute, row.project?.projectCode ?? null, row.submitted]), page.minutes, page.days]; };
    assert.deepEqual(await time(office), [[['2026-01-05', 1020, null, true]], 540, 1]); assert.deepEqual(await time(foreman), [[['2026-01-20', 720, 'P' + tag, false]], 240, 1]);

    // The person asks for their own record only, once per key, without private numbers.
    const body = { requestKey: key(), subject: 'ATTENDANCE', workDate: '2026-01-05', detail: 'I left at 18:30' }, one = (page: any, id: string) => page.items.find((item: any) => item.id === id), close = (id: string, who: Actor | null, extra: object, expected?: number | string) => call(all + '/' + id + '/close', who, extra, expected);
    await call(all, null, body, 401); await call(all, nobody, body, 403); await call(all, manager, body, 'PERMISSION_DENIED'); await call(all, nancy, body, 'PERMISSION_DENIED'); await call(all, office, { ...body, employeeId: koh.employeeId }, 422); await call(all, office, { ...body, workDate: '2099-01-01' }, 422);
    await call(all, office, { requestKey: key(), subject: 'BANK', detail: 'New account 123-456-7890' }, 'HR_CORRECTION_NUMBER');
    await call(all, office, body); let page = await call(all, office, body); assert.equal(page.items.length, 1); await call(all, office, { ...body, detail: 'Other' }, 'IDEMPOTENCY_KEY_REUSED'); await call(all, foreman, body, 'IDEMPOTENCY_KEY_REUSED');
    assert.deepEqual([page.canAsk, one(page, body.requestKey).canCancel, one(page, body.requestKey).canAnswer], [true, true, false]);
    const bank = { requestKey: key(), subject: 'BANK', detail: 'My bank has changed' }, own = { requestKey: key(), subject: 'NAME', detail: 'Spelling' }, drop = { requestKey: key(), subject: 'OTHER', detail: 'Mistake' }; await call(all, foreman, bank); await call(all, koh, own); await call(all, office, drop);

    // HR with employment access sees and answers everyone's requests, but never their own. Others see only their own.
    assert.deepEqual([(await call(all, foreman)).items.map((row: any) => row.id), (await call(all, noGrant)).items, (await call(all, manager)).items], [[bank.requestKey], [], []]);
    page = await call(all, koh); assert.deepEqual([body, bank, own, drop].map(row => one(page, row.requestKey).canAnswer), [true, true, false, true]);
    await close(body.requestKey, null, { state: 'DONE' }, 401); await close(body.requestKey, office, { state: 'DONE' }, 'PERMISSION_DENIED'); await close(body.requestKey, foreman, { state: 'CANCELLED' }, 'HR_CORRECTION_NOT_FOUND'); await close(body.requestKey, noGrant, { state: 'DONE' }, 'HR_CORRECTION_NOT_FOUND'); await close(body.requestKey, koh, { state: 'CANCELLED' }, 'PERMISSION_DENIED'); await close(own.requestKey, koh, { state: 'DONE' }, 'HR_CORRECTION_OWN'); await close(bank.requestKey, koh, { state: 'DECLINED' }, 422); await close(bank.requestKey, koh, { state: 'DECLINED', note: 'See 1234567890' }, 'HR_CORRECTION_NUMBER');
    await close(body.requestKey, koh, { state: 'DONE' }); await close(body.requestKey, koh, { state: 'DONE' }); await close(body.requestKey, nancy, { state: 'DONE' }, 'HR_CORRECTION_CLOSED'); await close(body.requestKey, office, { state: 'CANCELLED' }, 'HR_CORRECTION_CLOSED'); await close(bank.requestKey, koh, { state: 'DECLINED', note: 'Bring the bank book' }); await close(own.requestKey, nancy, { state: 'DONE', note: 'Corrected' }); page = await close(drop.requestKey, office, { state: 'CANCELLED' });
    assert.deepEqual([one(page, body.requestKey).state, one(page, body.requestKey).closedBy, one(page, drop.requestKey).state, one(await call(all, foreman), bank.requestKey).note], ['DONE', 'KOH', 'CANCELLED', 'Bring the bank book']);
    // Two answers at the same moment: one wins.
    const race = { requestKey: key(), subject: 'OTHER', detail: 'Race' }; await call(all, office, race); const send = (who: Actor, state: string) => fetch(base + '/hr' + all + '/' + race.requestKey + '/close', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken }, body: JSON.stringify({ state, note: 'x' }) });
    assert.deepEqual((await Promise.all([send(koh, 'DONE'), send(nancy, 'DECLINED')])).map(x => x.status).sort(), [200, 409]);

    // Another Company never sees or reaches it, and the database refuses rewriting, self-answers and asking for someone else.
    const foreign = await db.company.create({ data: { companyCode: 'FC' + tag, companyName: 'Other' } }); await db.employee.create({ data: { companyId: foreign.id, employeeCode: 'X', employeeName: 'X' } });
    const row = { id: key(), companyId, employeeId: office.employeeId, makerUserId: office.user.id, subject: 'NAME', detail: 'x' }, change = (id: string, data: object) => db.hrCorrectionRequest.update({ where: { id }, data });
    await assert.rejects(db.hrCorrectionRequest.create({ data: { ...row, companyId: foreign.id } })); await assert.rejects(db.hrCorrectionRequest.create({ data: { ...row, makerUserId: koh.user.id } }), /HR_CORRECTION_INVALID/); await db.hrCorrectionRequest.create({ data: row });
    await assert.rejects(change(row.id, { detail: 'y' }), /HR_CORRECTION_INVALID/); await assert.rejects(change(row.id, { state: 'DONE', closedAt: new Date(), closedByUserId: office.user.id }), /HR_CORRECTION_INVALID/); await assert.rejects(change(body.requestKey, { note: 'y' }), /HR_CORRECTION_INVALID/);
    await assert.rejects(db.hrCorrectionRequest.delete({ where: { id: row.id } }), /HR_CORRECTION_IMMUTABLE/); await assert.rejects(db.$executeRaw`TRUNCATE hr_correction_requests`, /HR_CORRECTION_IMMUTABLE/);
    // Nothing in HR's records changed, and the general log holds no personal text.
    assert.equal((await db.hrAttendanceBatch.findMany({ where: { companyId } })).reduce((sum, item) => sum + item.currentVersion, 0), 4); const log = await db.auditLog.findMany({ where: { companyId, entityType: 'HR_CORRECTION_REQUEST' } });
    assert.equal(log.length, 10); assert.ok(!/18:30|bank has|bank book|Spelling|2026-01-05/.test(JSON.stringify(log.map(item => item.newValues))));
    console.log('HR_CORRECTION_NATIVE_PASS');
  } finally { await app.close(); }
});
