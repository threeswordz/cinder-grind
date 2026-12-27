import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';
import { chequeToday } from './payment-cheque-contract';

test('BEN02 emergency spending stays inside a limit set first and is checked for work, then money', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService), tag = randomUUID().slice(0, 8).toUpperCase(), key = () => randomUUID();
    const company = await db.company.create({ data: { companyCode: 'EMG' + tag, companyName: 'Synthetic emergency company' } });
    const others = () => db.rolePermission.count({ where: { permission: { permissionCode: { startsWith: 'finance.emergency.' } }, role: { companyId: { not: company.id } } } }), heldBefore = await others();
    const project = async (code: string) => {
      const customer = await db.customer.create({ data: { companyId: company.id, customerCode: code, customerName: 'Synthetic customer' } });
      return db.project.create({ data: { companyId: company.id, customerId: customer.id, projectCode: code, projectName: 'Synthetic project', contractValue: '1000.00', plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2026-12-31') } });
    };
    const a = await project('A' + tag), b = await project('B' + tag);
    const actor = async (label: string, codes: string[], projectId = a.id) => {
      const employee = await db.employee.create({ data: { companyId: company.id, employeeCode: label, employeeName: label } });
      const user = await db.user.create({ data: { companyId: company.id, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId: company.id, roleCode: 'SYN_' + label, roleName: label } }), permissions = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      assert.equal(permissions.length, codes.length);
      await db.rolePermission.createMany({ data: permissions.map(row => ({ roleId: role.id, permissionId: row.id })) });
      await db.userRole.create({ data: { companyId: company.id, userId: user.id, roleId: role.id } });
      await db.projectMember.create({ data: { projectId, employeeId: employee.id, projectRole: label } });
      return { user, issued: await sessions.create(user) };
    };
    const p = 'finance.emergency.', every = ['view', 'authorize', 'spend', 'review_work', 'review_finance'].map(name => p + name);
    const ben = await actor('BEN', every), site = await actor('SITE', every), nancy = await actor('NANCY', every), second = await actor('SECOND', every);
    const viewer = await actor('VIEWER', [p + 'view']), outsider = await actor('OUTSIDER', every, b.id), stranger = await actor('STRANGER', ['finance.payment.view']);
    type Actor = typeof ben;
    const call = async (path: string, who: Actor | null, body?: unknown, expected: number | string = body === undefined ? 200 : 201, headers = {}) => {
      const response = await fetch(base + '/finance/' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(who ? { cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken } : {}), ...headers } as Record<string, string>,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), result = await response.json() as any;
      assert.equal(typeof expected === 'string' ? result.code : response.status, expected, path + ' ' + JSON.stringify(result).slice(0, 400));
      return result.data ?? result;
    };
    const type = await db.documentType.create({ data: { companyId: company.id, documentTypeCode: 'D' + tag, documentTypeName: 'Synthetic evidence' } });
    const file = async (projectId = a.id) => (await db.document.create({ data: { companyId: company.id, documentTypeId: type.id, fileName: 'evidence.pdf', storageProvider: 'LOCAL', storageKey: key(), mimeType: 'application/pdf', fileSizeBytes: 1, uploadedByUserId: site.user.id,
      checksum: randomUUID().replaceAll('-', '').repeat(2), links: { create: { entityType: 'PROJECT', entityId: projectId, linkedByUserId: site.user.id } } } })).id;
    const path = 'projects/' + a.id + '/emergency-incidents', today = chequeToday();
    const spend = async (amount: string, extra = {}) => ({ amount, spentOn: today, description: 'Pump hire', reason: 'Flooded footing', evidence: [{ kind: 'PROOF', documentId: await file() }], ...extra });
    const step = (row: any, action: string, who: Actor, extra = {}, expected?: number | string) => call('emergency-incidents/' + row.id + '/' + action, who, { requestKey: key(), expectedVersion: row.version, ...extra }, expected);

    // Only someone with the right, on the Project, can set a limit; a retry does not set it twice.
    const form = { requestKey: key(), incidentType: 'SITE_STOPPAGE', description: 'Footing flooded', limit: '1000.00' };
    await call(path, null, form, 401); await call(path, viewer, form, 403); await call(path, stranger, form, 403); await call(path, outsider, form, 403); await call(path, ben, form, 403, { 'x-csrf-token': 'wrong' }); await call(path, ben, { ...form, limit: '0' }, 422);
    let row = await call(path, ben, form);
    assert.deepEqual([row.state, row.limitAmount, row.remaining], ['OPEN', '1000', '1000.00']);
    assert.equal((await call(path, ben, form)).id, row.id); await call(path, ben, { ...form, limit: '2000.00' }, 'IDEMPOTENCY_KEY_REUSED');
    await call(path, stranger, undefined, 403); await call(path, outsider, undefined, 403);
    await step(row, 'close', outsider, {}, 403); await step(row, 'record', viewer, await spend('1.00'), 403);

    // The limit holds, the person who set it cannot spend it, and two spends arriving together cannot pass it.
    await step(row, 'record', ben, await spend('1.00'), 'EMERGENCY_SELF_SPEND'); await step(row, 'record', site, await spend('1000.01'), 422);
    await step(row, 'record', site, await spend('1.00', { spentOn: '2026-01-01' }), 422);
    await step(row, 'record', site, await spend('1.00', { evidence: [{ kind: 'PROOF', documentId: await file(b.id) }] }), 422);
    const together = await Promise.all([await spend('600.00'), await spend('600.00')].map(async body => (await fetch(base + '/finance/emergency-incidents/' + row.id + '/record', { method: 'POST',
      headers: { 'content-type': 'application/json', cookie: 'erp_session=' + site.issued.sessionToken, 'x-csrf-token': site.issued.csrfToken }, body: JSON.stringify({ requestKey: key(), expectedVersion: row.version, ...body }) })).status));
    assert.deepEqual(together.sort(), [201, 409]);
    row = (await call(path, ben))[0];
    assert.deepEqual([row.spent, row.remaining], ['600.00', '400.00']);
    const paper = [{ kind: 'PROOF', documentId: row.events.at(-1).evidence[0].documentId }];
    await step(row, 'record', site, await spend('1.00', { evidence: paper }), 'EMERGENCY_PROOF_USED');
    row = await step(row, 'record', site, await spend('400.00'));
    await step(row, 'record', site, await spend('0.01'), 422);
    row = await step(row, 'withdraw', site, { spendId: row.spends[1].id, note: 'Entered twice' });
    assert.deepEqual([row.spent, row.spends.map((item: any) => item.state)], ['600.00', ['RECORDED', 'WITHDRAWN']]);

    // Work is checked before money, by people who did not spend, and the money by someone else again.
    await step(row, 'check-work', nancy, { note: 'ok' }, 'EMERGENCY_STEP_INVALID');
    row = await step(row, 'close', site);
    await step(row, 'record', site, await spend('1.00'), 'EMERGENCY_STEP_INVALID');
    await step(row, 'check-finance', nancy, { note: 'ok' }, 'EMERGENCY_STEP_INVALID');
    await step(row, 'check-work', site, { note: 'ok' }, 'EMERGENCY_SELF_REVIEW');
    await step(row, 'check-work', viewer, { note: 'ok' }, 403);
    row = await step(row, 'return', ben, { note: 'Add the second receipt' });
    assert.equal(row.state, 'OPEN');
    row = await step(row, 'record', second, await spend('25.00'));
    row = await step(row, 'close', site);
    await step(row, 'check-work', second, { note: 'ok' }, 'EMERGENCY_SELF_REVIEW');
    row = await step(row, 'check-work', ben, { note: 'Work seen on site' });
    for (const who of [ben, site, second]) await step(row, 'check-finance', who, { note: 'ok' }, 'EMERGENCY_SELF_REVIEW');
    await step(row, 'return', ben, { note: 'x' }, 'EMERGENCY_SELF_REVIEW');
    row = await step(row, 'check-finance', nancy, { note: 'Receipts agree' });
    assert.equal(row.state, 'FINANCE_CHECKED');
    await step(row, 'return', nancy, { note: 'x' }, 'EMERGENCY_STEP_INVALID');

    // The database holds the same rules without the service, and nothing is erased.
    await assert.rejects(db.emergencyIncident.update({ where: { id: row.id }, data: { limitAmount: '99999.00' } }));
    await assert.rejects(db.emergencyEvent.deleteMany({ where: { incidentId: row.id } }));
    await assert.rejects(db.emergencySpend.deleteMany({ where: { incidentId: row.id } }));
    await assert.rejects(db.emergencyIncident.create({ data: { companyId: company.id, projectId: a.id, incidentType: 'SAFETY', description: 'x', limitAmount: '1', authorisedByUserId: ben.user.id } }), 'an incident without its history is refused');
    const next = await call(path, ben, { ...form, requestKey: key(), limit: '10.00' });
    const direct = (amount: string, recordedByUserId: string) => db.emergencySpend.create({ data: { companyId: company.id, incidentId: next.id, amount, spentOn: new Date(today), description: 'x', reason: 'x', proofChecksum: 'b'.repeat(64), recordedByUserId } });
    await assert.rejects(direct('10.01', site.user.id), /EMERGENCY_SPEND_INVALID/); await assert.rejects(direct('1.00', ben.user.id), /EMERGENCY_SPEND_INVALID/);
    await assert.rejects(db.emergencyEvent.create({ data: { companyId: company.id, incidentId: row.id, version: row.version + 1, actorUserId: site.user.id, requestKey: key(), bodyDigest: 'c'.repeat(64), action: 'CHECK_WORK', state: 'WORK_CHECKED', evidence: [] } }), /EMERGENCY_SELF_REVIEW/);
    assert.equal(await db.auditLog.count({ where: { companyId: company.id, entityType: 'EMERGENCY_INCIDENT', entityId: row.id } }), row.version);
    assert.equal(await others(), heldBefore, 'no existing role gained a right');
    // Nothing else moved.
    assert.equal(await db.payment.count({ where: { companyId: company.id } }), 0);
    assert.equal((await db.project.findUniqueOrThrow({ where: { id: a.id } })).contractValue.toFixed(2), '1000.00');
  } finally { await app.close(); }
});
