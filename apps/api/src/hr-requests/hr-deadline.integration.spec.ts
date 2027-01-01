import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { chequeToday } from '../finance/payment-cheque-contract';
import { PrismaService } from '../prisma/prisma.service';

test('KOH-08 HR sees each date in time, records private-document dates and closes them once', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService), tag = randomUUID().slice(0, 8).toUpperCase(), key = () => randomUUID();
    const inDays = (n: number) => new Date(Date.parse(chequeToday()) + n * 86_400_000), text = (date: Date) => date.toISOString().slice(0, 10);
    const [home, second] = await Promise.all(['HRA', 'HRB'].map(code => db.company.create({ data: { companyCode: code + tag, companyName: 'Synthetic ' + code } }))), a = home!, b = second!;
    const actor = async (label: string, codes: string[], companyId = a.id, grants: string[] = []) => {
      const employee = await db.employee.create({ data: { companyId, employeeCode: label, employeeName: label } }), user = await db.user.create({ data: { companyId, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId, roleCode: 'SYN_' + label, roleName: label } }), permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } }); assert.equal(permissions.length, codes.length);
      await db.rolePermission.createMany({ data: permissions.map(p => ({ roleId: role.id, permissionId: p.id })) }); await db.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
      for (const target of grants) { const by = await db.user.create({ data: { companyId: target, email: 'by' + label + target.slice(0, 8) + tag + '@example.invalid', displayName: 'By', passwordHash: 'x' } }); await db.hrCompanyAccess.create({ data: { companyId: target, userId: user.id, category: 'employment', reasonCode: 'OWNER_APPROVED_SCOPE', updatedByUserId: by.id } }); }
      return { user, issued: await sessions.create(user) };
    };
    const both = ['hr.employment.view', 'hr.employment.manage'], koh = await actor('HR', both, a.id, [a.id, b.id]), viewer = await actor('VIEWER', both.slice(0, 1), a.id, [a.id]), noGrant = await actor('NOGRANT', both), other = await actor('OTHER', both, b.id, [b.id]);
    type Actor = typeof koh;
    const call = async (path: string, who: Actor | null, body?: unknown, expected: number | string = body === undefined || path.endsWith('/close') ? 200 : 201, companyId = a.id) => {
      const response = await fetch(base + '/hr/companies/' + companyId + '/deadlines' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(who ? { cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json() as any; assert.equal(typeof expected === 'string' ? result.code : response.status, expected, path + ' ' + JSON.stringify(result).slice(0, 300)); return result.data ?? result;
    };
    const employ = async (label: string, employmentForm: string, startDate: Date, endDate: Date | null, companyId = a.id) => {
      const employee = await db.employee.create({ data: { companyId, employeeCode: label, employeeName: label } });
      await db.$transaction(async tx => { const row = await tx.hrEmployment.create({ data: { companyId, employeeId: employee.id } });
        await tx.hrEmploymentRevision.create({ data: { companyId, employmentId: row.id, version: 1, payBasis: 'MONTHLY', employmentForm, siteKind: 'OFFICE', startDate, endDate, ciphertext: '{}', actorUserId: koh.user.id } }); await tx.hrEmployment.update({ where: { id: row.id }, data: { currentVersion: 1 } }); });
      return employee.id;
    };
    const probation = await employ('E1', 'PROBATION', inDays(-100), inDays(7)), contract = await employ('E2', 'FIXED_TERM', inDays(-700), inDays(3)); await employ('E3', 'PERMANENT', inDays(-900), null); const open = await employ('E4', 'PROBATION', inDays(-20), null); await employ('E5', 'FIXED_TERM', inDays(-700), inDays(-1)); await employ('E6', 'TEMPORARY', inDays(-700), inDays(11));
    const elsewhere = await employ('F1', 'PROBATION', inDays(-100), inDays(1), b.id);

    // Access needs the right and the Company grant; one HR person can look after both companies separately.
    await call('', null, undefined, 401); await call('', noGrant, undefined, 'HR_NOT_FOUND'); await call('', other, undefined, 'HR_NOT_FOUND'); await call('', viewer, undefined, 'HR_NOT_FOUND', b.id);
    const brief = (page: any) => page.due.map((r: any) => [r.employeeCode, r.kind, r.stage]); let page = await call('', koh);
    assert.deepEqual(brief(page), [['E5', 'CONTRACT', 'OVERDUE'], ['E2', 'CONTRACT', 'THREE'], ['E1', 'PROBATION', 'SEVEN']]); assert.deepEqual(page.missingEnd.map((r: any) => r.employeeCode), ['E4']); assert.deepEqual(page.people.map((r: any) => r.employeeCode), ['E1', 'E2', 'E3', 'E4', 'E5', 'E6']);
    assert.deepEqual(brief(await call('', koh, undefined, 200, b.id)), [['F1', 'PROBATION', 'THREE']]); const seen = await call('', viewer); assert.equal(seen.canManage, false); assert.equal(seen.people.length, 0);

    // Recording: repeated sends record once; a wrong person, company or kind is refused.
    const permit = { id: key(), employeeId: open, kind: 'DOCUMENT', dueOn: text(inDays(-2)), detail: 'Work permit' };
    await call('', viewer, { ...permit, id: key() }, 403); await call('', koh, { ...permit, employeeId: elsewhere }, 422); await call('', koh, permit); page = await call('', koh, permit); assert.deepEqual(brief(page)[0], ['E4', 'DOCUMENT', 'OVERDUE']); assert.equal(page.due[0].days, -2);
    await call('', koh, { ...permit, detail: 'Passport' }, 'IDEMPOTENCY_KEY_REUSED'); await call('', koh, { ...permit, id: key() }, 'HR_DEADLINE_EXISTS');
    // The same date recorded by hand replaces the automatic line instead of repeating it.
    page = await call('', koh, { id: key(), employeeId: probation, kind: 'PROBATION', dueOn: text(inDays(7)), detail: 'Review with the manager' }); assert.equal(page.due.filter((r: any) => r.employeeCode === 'E1').length, 1);
    page = await call('', koh, { id: key(), employeeId: contract, kind: 'INSURANCE', dueOn: text(inDays(60)), detail: 'Life insurance' }); assert.deepEqual(page.later.map((r: any) => [r.employeeCode, r.kind]), [['E2', 'INSURANCE']]);

    // Closing keeps what happened; nothing is edited or removed.
    await call('/' + permit.id + '/close', viewer, { state: 'DONE', outcome: 'Renewed' }, 403); await call('/' + permit.id + '/close', other, { state: 'DONE', outcome: 'Renewed' }, 'HR_NOT_FOUND'); await call('/' + permit.id + '/close', koh, { state: 'DONE', outcome: 'Renewed' }, 'HR_DEADLINE_NOT_FOUND', b.id);
    page = await call('/' + permit.id + '/close', koh, { state: 'DONE', outcome: 'Renewed' }); assert.ok(page.due.every((r: any) => r.id !== permit.id)); assert.deepEqual([page.closed[0].employeeCode, page.closed[0].outcome], ['E4', 'Renewed']);
    await call('/' + permit.id + '/close', koh, { state: 'DONE', outcome: 'Renewed' }); await call('/' + permit.id + '/close', koh, { state: 'CANCELLED', outcome: 'Mistake' }, 'HR_DEADLINE_CLOSED');
    await assert.rejects(db.hrDeadline.update({ where: { id: permit.id }, data: { outcome: 'x' } }), /HR_DEADLINE_INVALID/); await assert.rejects(db.hrDeadline.delete({ where: { id: permit.id } }), /HR_DEADLINE_IMMUTABLE/); await assert.rejects(db.$executeRaw`TRUNCATE hr_deadlines`, /HR_DEADLINE_IMMUTABLE/);
    const log = await db.auditLog.findMany({ where: { companyId: a.id, entityType: 'HR_DEADLINE' } }); assert.equal(log.length, 4); assert.ok(!JSON.stringify(log).includes('permit'), 'the general log never names the document');
    // A date marked done does not come back from the employment record; a cancelled note leaves the record's date in place.
    const probationLine = (await call('', koh)).due.find((r: any) => r.employeeCode === 'E1'); page = await call('/' + probationLine.id + '/close', koh, { state: 'DONE', outcome: 'Passed' }); assert.deepEqual(page.due.filter((r: any) => r.employeeCode === 'E1'), []);
    const note = { id: key(), employeeId: contract, kind: 'CONTRACT', dueOn: text(inDays(3)), detail: 'Entered by mistake' }; await call('', koh, note); page = await call('/' + note.id + '/close', koh, { state: 'CANCELLED', outcome: 'Mistake' });
    assert.deepEqual(page.due.filter((r: any) => r.employeeCode === 'E2').map((r: any) => [r.kind, r.id]), [['CONTRACT', null]]);
    // Someone no longer employed is not chased.
    await db.employee.updateMany({ where: { companyId: a.id, employeeCode: 'E5' }, data: { isActive: false } }); assert.deepEqual((await call('', koh)).due.filter((r: any) => r.employeeCode === 'E5'), []);
    console.log('HR_DEADLINE_NATIVE_PASS');
  } finally { await app.close(); }
});
