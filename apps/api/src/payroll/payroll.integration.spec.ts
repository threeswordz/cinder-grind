import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { ApprovalService } from '../approval/approval.service';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';

test('KOH-05/08 payroll is prepared, approved by someone else, transferred and kept private', async () => {
  process.env.HR_PRIVATE_KEYS = JSON.stringify({ test1: randomBytes(32).toString('base64') });
  process.env.HR_PRIVATE_ACTIVE_KEY_ID = 'test1';
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService);
    const tag = randomUUID().slice(0, 8).toUpperCase();
    const company = await db.company.create({ data: { companyCode: 'PAY' + tag, companyName: 'Synthetic payroll company' } });
    const other = await db.company.create({ data: { companyCode: 'PAX' + tag, companyName: 'Synthetic other company' } });
    const actor = async (label: string, rights: string[], granted = true) => {
      const employee = await db.employee.create({ data: { companyId: company.id, employeeCode: label, employeeName: label } });
      const user = await db.user.create({ data: { companyId: company.id, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId: company.id, roleCode: 'SYN_' + label, roleName: label } });
      const permissions = await db.permission.findMany({ where: { permissionCode: { in: rights.map(x => 'hr.payroll.' + x) } } });
      assert.equal(permissions.length, rights.length);
      await db.rolePermission.createMany({ data: permissions.map(p => ({ roleId: role.id, permissionId: p.id })) });
      await db.userRole.create({ data: { companyId: company.id, userId: user.id, roleId: role.id } });
      return { user, granted, issued: await sessions.create(user) };
    };
    const koh = await actor('HR', ['view', 'prepare']), ben = await actor('MANAGER', ['view', 'rates']), nancy = await actor('FINANCE', ['view', 'approve', 'prepare']), porn = await actor('ACCOUNTS', ['view', 'transfer']);
    const ungranted = await actor('UNGRANTED', ['view', 'prepare', 'rates', 'approve', 'transfer'], false);
    for (const who of [koh, ben, nancy, porn]) await db.hrCompanyAccess.create({ data: { companyId: company.id, userId: who.user.id, category: 'payroll', reasonCode: 'OWNER_APPROVED_SCOPE', updatedByUserId: ungranted.user.id } });
    type Actor = typeof koh;
    const call = async (path: string, who: Actor | null, body?: unknown, status = body === undefined ? 200 : 201, target = company.id) => {
      const response = await fetch(base + '/hr/payroll/companies/' + target + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json',
        ...(who ? { cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json() as any;
      assert.equal(response.status, status, path + ' ' + JSON.stringify(result).slice(0, 400));
      return result.data ?? result;
    };
    const key = () => ({ requestId: randomUUID() });

    // Two people through the governed employment records: monthly from 2025 and daily.
    const { HrPrivateCrypto } = await import('../hr/hr-private-crypto');
    const crypto = new HrPrivateCrypto();
    const hire = async (code: string, payBasis: string, startDate: string) => {
      const row = await db.employee.create({ data: { companyId: company.id, employeeCode: code, employeeName: 'นาย ทดสอบ ' + code } });
      await db.$transaction(async tx => {
        const employment = await tx.hrEmployment.create({ data: { companyId: company.id, employeeId: row.id } });
        await tx.hrEmploymentRevision.create({ data: { companyId: company.id, employmentId: employment.id, version: 1, payBasis, employmentForm: 'PERMANENT', siteKind: 'OFFICE', startDate: new Date(startDate), ciphertext: '{}', actorUserId: koh.user.id } });
        await tx.hrEmployment.update({ where: { id: employment.id }, data: { currentVersion: 1 } });
      });
      const id = randomUUID(), bytes = Buffer.from(JSON.stringify({ values: { bankName: 'Synthetic Bank', accountNumber: '1234567890', accountHolder: code } }));
      await db.hrPrivateRevision.create({ data: { id, companyId: company.id, employeeId: row.id, category: 'bank', version: 1, actorUserId: koh.user.id, ciphertext: crypto.seal(bytes, { companyId: company.id, employeeId: row.id, category: 'bank', recordId: id, version: 1 }) } });
      return row.id;
    };
    const office = await hire('T1', 'MONTHLY', '2025-01-01'), worker = await hire('T2', 'DAILY', '2025-01-01');

    // Access needs both the permission and the Company grant.
    await call('', null, undefined, 401);
    await call('', ungranted, undefined, 404);
    await call('', koh, undefined, 404, other.id);
    const rates = (baseRate: string, extra = {}) => ({ ...key(), expectedVersion: 0, effectiveFrom: '2026-01-01', baseRate, position: '0', housingFood: '0', telephone: '0', vehicleCare: '0', fundOpeningEmployee: null, fundOpeningCompany: null, ...extra });
    await call('/employees/' + office + '/rates', ben, rates('30000'), 403);
    await call('/employees/' + office + '/rates', koh, { ...rates('30000'), effectiveFrom: '2026-01-02' }, 409);
    const first = rates('30000', { telephone: '300', fundOpeningEmployee: '100', fundOpeningCompany: '200' }), r1 = await call('/employees/' + office + '/rates', koh, first), r2 = await call('/employees/' + worker + '/rates', koh, rates('400', { position: '50' }));
    assert.equal((await call('/employees/' + office + '/rates', koh, first)).id, r1.id);
    await call('/employees/' + office + '/rates', koh, { ...first, baseRate: '1' }, 409);
    await call('/rates/' + r1.id + '/decision', koh, { ...key(), decision: 'APPROVE' }, 404);
    await call('/rates/' + r1.id + '/decision', nancy, { ...key(), decision: 'ACKNOWLEDGE' }, 404);

    // A payroll cannot move on without approved rates, accountant settings and stated tax.
    const begin = { ...key(), periodStart: '2026-01-01' };
    await call('/runs', porn, begin, 403);
    await call('/runs', koh, { ...key(), periodStart: '2026-01-02' }, 422);
    let run = await call('/runs', koh, begin) as { id: string; version: number };
    await call('/runs', koh, { ...key(), periodStart: '2026-01-01' }, 409);
    const step = async (action: string, who: Actor, extra = {}, status?: number) => { const result = await call('/runs/' + run.id + '/' + action, who, { ...key(), expectedVersion: run.version, ...extra }, status); if (!status) run = result; return result; };
    const seen = (who = koh) => call('/runs/' + run.id, who);
    assert.deepEqual((await seen()).employees.map((e: any) => e.problems), [['RATES_NOT_APPROVED'], ['RATES_NOT_APPROVED']]);
    for (const row of [r1, r2]) { await call('/rates/' + row.id + '/decision', ben, { ...key(), decision: 'APPROVE' }); await call('/rates/' + row.id + '/decision', nancy, { ...key(), decision: 'ACKNOWLEDGE' }); }
    await step('save', koh, { lines: [] });
    assert.deepEqual((await seen()).employees.map((e: any) => e.problems), [['SETTINGS_NOT_APPROVED', 'TAX_MISSING'], ['WORKED_TIME_MISSING', 'SETTINGS_NOT_APPROVED', 'TAX_MISSING']]);
    const setting = { ...key(), expectedVersion: 0, effectiveFrom: '2026-01-01', accountantReference: 'Synthetic letter', values: { otWorkday: '1.5', workHoliday: '1', otHoliday: '3', ssoEmployeePercent: '5', ssoCompanyPercent: '5', ssoMonthlyCap: '875',
      ssoComponents: ['BASE'], fundEmployeePercent: '1', fundCompanyPercent: '2', fundComponents: ['BASE'] } };
    const s1 = await call('/settings', nancy, setting);
    assert.equal((await call('/settings/' + s1.id + '/decision', nancy, { ...key(), decision: 'APPROVE' }, 403)).code, 'PAYROLL_SETTING_SELF_APPROVAL');
    await call('/settings/' + s1.id + '/decision', nancy, { ...key(), decision: 'REJECT', reason: 'HR must record these' }, 403);
    await db.hrPayrollSetting.update({ where: { id: s1.id }, data: { state: 'REJECTED', closeReason: 'Synthetic' } });
    const s2 = await call('/settings', koh, { ...setting, ...key(), expectedVersion: 1 });
    await call('/settings/' + s2.id + '/decision', nancy, { ...key(), decision: 'APPROVE' });
    await step('review', koh, {}, 409);
    const line = (employeeId: string, extra = {}) => ({ employeeId, workedMinutes: null, timeNote: null, time: [], tax: '0', priorSso: null, adjustments: [], ...extra });
    await step('save', koh, { lines: [line(office, { time: [{ date: '2026-01-16', kind: 'LATE', minutes: 5 }] })] }, 422);
    await step('save', koh, { lines: [line(office, { tax: '100', time: [{ date: '2026-01-05', kind: 'OT_WORKDAY', minutes: 80 }] }), line(worker, { workedMinutes: 4800 })] });
    assert.deepEqual((await seen()).employees.map((e: any) => [e.result.net, e.problems]), [['14187.50', []], ['4260.00', ['TIME_NOTE_MISSING']]]);
    await step('save', koh, { lines: [line(worker, { workedMinutes: 4800, timeNote: 'Paper time sheet' })] });
    await step('approve', nancy, {}, 409);
    await call('/runs/' + run.id + '/transfer-list', porn, undefined, 409);
    await call('/runs/' + run.id + '/summary', koh, undefined, 409);
    await step('review', koh);

    // Return, correct, approve by another person; the approved lines are fixed.
    await step('approve', koh, {}, 404);
    await step('approve', nancy, { substitution: { reason: 'x', from: '2026-01-01', through: '2026-01-15' } }, 409);
    await step('return', nancy, { reason: 'Check overtime' });
    await step('review', koh);
    await step('approve', nancy);
    await step('save', koh, { lines: [] }, 409);
    await call('/runs/' + run.id + '/transfer-list', nancy, undefined, 403);
    const list = await call('/runs/' + run.id + '/transfer-list', porn);
    // Office attendance goes to the office; people without recorded time are shown separately, and nothing is lost.
    await db.$transaction(async tx => {
      const batch = await tx.hrAttendanceBatch.create({ data: { companyId: company.id, projectId: null, scopeKey: 'OFFICE', periodStart: new Date('2026-01-01') } });
      const revision = await tx.hrAttendanceRevision.create({ data: { companyId: company.id, batchId: batch.id, version: 1, state: 'SUBMITTED', action: 'OFFICE_SAVE', reason: 'Synthetic', actorUserId: koh.user.id } });
      const pin = await tx.hrEmploymentRevision.findFirstOrThrow({ where: { employment: { employeeId: office } } });
      await tx.hrAttendanceLine.create({ data: { companyId: company.id, revisionId: revision.id, employeeId: office, employmentRevisionId: pin.id, workDate: new Date('2026-01-05'), startMinute: 480, endMinute: 960, workType: 'Synthetic' } });
      await tx.hrAttendanceBatch.update({ where: { id: batch.id }, data: { currentVersion: 1 } });
    });
    const cost = await call('/runs/' + run.id + '/summary', koh);
    assert.deepEqual([cost.projects.map((p: any) => [p.label, p.minutes]), cost.rows.length], [[['No time recorded', 0], ['Office', 480]], 2]);
    assert.equal(cost.projects.reduce((sum: number, p: any) => sum + Math.round(Number(p.amount) * 100), 0), Math.round(Number(cost.total) * 100));
    assert.deepEqual([list.payDate, list.total, list.rows.map((x: any) => [x.employeeCode, x.accountNumber, x.amount])], ['2026-01-20', '18447.50', [['T1', '1234567890', '14187.50'], ['T2', '1234567890', '4260.00']]]);
    const slips = await call('/runs/' + run.id + '/payslips', koh);
    assert.deepEqual([slips.slips[0].fileName, slips.slips[0].accountNumber, slips.slips[0].result.fund], ['Slip-260120-T1-นาย ทดสอบ T1', '••••••7890', { employee: '250.00', company: '500.00', total: '750.00', complete: true }]);

    // Partial transfers stay inside the approved amount; paid payroll cannot be returned.
    const pay = (employeeId: string, amount: string, paidOn = '2026-01-20') => ({ employeeId, amount, paidOn, reference: 'SYN-REF' });
    await step('pay', porn, { payments: [pay(office, '1.00')] }, 404);
    await step('pay', nancy, { payments: [pay(office, '14187.51')] }, 409);
    await step('pay', nancy, { payments: [pay(office, '14187.50'), pay(worker, '4000.00')] });
    await step('return', nancy, { reason: 'x' }, 409);
    const rivals = await Promise.all([0, 1].map(() => fetch(base + '/hr/payroll/companies/' + company.id + '/runs/' + run.id + '/pay', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + nancy.issued.sessionToken,
      'x-csrf-token': nancy.issued.csrfToken }, body: JSON.stringify({ ...key(), expectedVersion: run.version, payments: [pay(worker, '260.00', '2026-01-21')] }) })));
    assert.equal(rivals.filter(r => r.status === 201).length, 1);
    assert.deepEqual([(await seen()).state, (await seen()).totalOutstanding], ['PAID', '0.00']);

    // The second half reuses the first half's social security and fund totals; Nancy may stand in for HR with a reason.
    const paidRun = run;
    run = await call('/runs', nancy, { ...key(), periodStart: '2026-01-16' });
    // Approved leave and overtime must be entered or explained; an open or cancelled request does not count.
    const approvals = app.get(ApprovalService), benRole = await db.role.findFirstOrThrow({ where: { companyId: company.id, roleCode: 'SYN_MANAGER' } }), entityType = 'HR_WORK_REQUEST_REVISION', workflowCode = 'SYN_REQUEST';
    await db.approvalWorkflow.create({ data: { companyId: company.id, workflowCode, workflowName: 'Synthetic', entityType, steps: { create: { stepNo: 1, stepName: 'Synthetic', stepRoles: { create: { roleId: benRole.id } } } } } });
    const employmentRevisionId = (await db.hrEmploymentRevision.findFirstOrThrow({ where: { employment: { employeeId: office } } })).id, benAuth = (await sessions.resolve(ben.issued.sessionToken))!;
    const ask = async (requestId: string, version: number, operation: string, kind: 'LEAVE' | 'OVERTIME', decide = true) => {
      const id = randomUUID(), instance = await db.$transaction(async tx => {
        if (version === 1) await tx.hrWorkRequest.create({ data: { id: requestId, companyId: company.id, employeeId: office, kind } });
        const started = await approvals.start({ companyId: company.id, workflowCode, entityType, entityId: id }, tx);
        await tx.hrWorkRequestRevision.create({ data: { id, companyId: company.id, requestId, version, operation, employmentRevisionId, makerUserId: koh.user.id, approvalInstanceId: started.id, leaveType: kind === 'LEAVE' ? 'ANNUAL' : null, reason: 'Synthetic' } });
        await tx.hrWorkRequestDay.create({ data: { companyId: company.id, revisionId: id, workDate: new Date(kind === 'LEAVE' ? '2026-01-20' : '2026-01-21'), ...(kind === 'LEAVE' ? { leavePortion: 'FULL_DAY' } : { requestedOvertimeMinutes: 60 }) } });
        await tx.hrWorkRequest.update({ where: { id: requestId }, data: { currentVersion: version } });
        return started;
      });
      if (decide) await approvals.approve(instance.id, benAuth, koh.user.id);
    };
    const leave = randomUUID(), overtime = randomUUID();
    await ask(leave, 1, 'REQUEST', 'LEAVE'); await ask(overtime, 1, 'REQUEST', 'OVERTIME', false);
    await step('save', nancy, { lines: [line(office), line(worker, { workedMinutes: 0, timeNote: 'No work' })] });
    const waiting = (await seen()).employees[0];
    assert.deepEqual([waiting.approvedTime.map((x: any) => [x.date, x.kind, x.minutes]), waiting.problems], [[['2026-01-20', 'LEAVE', 480]], ['APPROVED_TIME_DIFFERS']]);
    await step('review', nancy, {}, 409);
    await step('save', nancy, { lines: [line(office, { time: [{ date: '2026-01-20', kind: 'PAID_LEAVE', minutes: 480 }] })] });
    assert.deepEqual((await seen()).employees[0].problems, []);
    await ask(leave, 2, 'CANCELLATION', 'LEAVE');
    assert.deepEqual((await seen()).employees[0].approvedTime, []);
    await step('save', nancy, { lines: [line(office)] });
    const second = (await seen()).employees[0].result;
    assert.deepEqual([second.sso, second.lines.find((l: any) => l.code === 'TELEPHONE').amount, second.fund.employee], ['125.00', '300.00', '400.00']);
    await step('review', nancy);
    assert.equal((await step('approve', nancy, {}, 403)).code, 'PAYROLL_SELF_APPROVAL');
    await step('approve', nancy, { substitution: { reason: 'HR on leave', from: '2026-01-28', through: '2026-02-06' } });

    // Amounts are never readable in the database or audit log, and history is fixed.
    const stored = JSON.stringify([await db.hrPayrollLine.findMany({ where: { companyId: company.id } }), await db.hrPayrollPayment.findMany({ where: { companyId: company.id } }), await db.hrPayProfile.findMany({ where: { companyId: company.id } }),
      await db.auditLog.findMany({ where: { companyId: company.id } }), await db.hrReplay.findMany({ where: { companyId: company.id } })]);
    for (const secret of ['14187.50', '30000', 'SYN-REF', '1234567890']) assert.ok(!stored.includes(secret), secret);
    await assert.rejects(db.hrPayrollLine.deleteMany({ where: { runId: paidRun.id } }), /PAYROLL_HISTORY_IMMUTABLE/);
    await assert.rejects(db.hrPayrollRun.update({ where: { id: paidRun.id }, data: { state: 'DRAFT', version: 99 } }), /PAYROLL_TRANSITION_INVALID/);
    await assert.rejects(db.hrPayProfile.update({ where: { id: r1.id }, data: { ciphertext: '{}' } }), /PAYROLL_TRANSITION_INVALID/);
    await assert.rejects(db.hrPayrollPayment.create({ data: { companyId: company.id, runId: paidRun.id, employeeId: office, version: 9, runVersion: 99, paidOn: new Date(), ciphertext: '{}' } }), /PAYROLL_LOCKED/);
    assert.equal(await db.rolePermission.count({ where: { permission: { permissionCode: { startsWith: 'hr.payroll.' } }, role: { companyId: { not: company.id } } } }), 0);
    console.log('PAYROLL_NATIVE_PASS');
  } finally { await app.close(); }
});
