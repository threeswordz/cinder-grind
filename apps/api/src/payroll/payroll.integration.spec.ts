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
    // Other tests may share this database, so compare rather than expect none. The release contract proves the upgrade grants nothing.
    const othersHolding = () => db.rolePermission.count({ where: { permission: { permissionCode: { startsWith: 'hr.payroll.' } }, role: { companyId: { not: company.id } } } }), heldBefore = await othersHolding();
    const other = await db.company.create({ data: { companyCode: 'PAX' + tag, companyName: 'Synthetic other company' } });
    const actor = async (label: string, rights: string[], granted = true) => {
      const employee = await db.employee.create({ data: { companyId: company.id, employeeCode: label, employeeName: label } });
      const user = await db.user.create({ data: { companyId: company.id, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId: company.id, roleCode: 'SYN_' + label, roleName: label } });
      const permissions = await db.permission.findMany({ where: { permissionCode: { in: rights.map(x => 'hr.payroll.' + x) } } });
      assert.equal(permissions.length, rights.length);
      await db.rolePermission.createMany({ data: permissions.map(p => ({ roleId: role.id, permissionId: p.id })) });
      await db.userRole.create({ data: { companyId: company.id, userId: user.id, roleId: role.id } });
      return { user, role, granted, issued: await sessions.create(user) };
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
    const first = rates('30000', { telephone: '300', fundOpeningEmployee: '100', fundOpeningCompany: '200', fundOpeningAsOf: '2025-12-31', fundOpeningSource: 'Synthetic ledger' }), r1 = await call('/employees/' + office + '/rates', koh, first), r2 = await call('/employees/' + worker + '/rates', koh, rates('400', { position: '50' }));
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
    // Office attendance goes to the office; people without recorded time are shown separately, and nothing is lost.
    await db.$transaction(async tx => {
      const batch = await tx.hrAttendanceBatch.create({ data: { companyId: company.id, projectId: null, scopeKey: 'OFFICE', periodStart: new Date('2026-01-01') } });
      const revision = await tx.hrAttendanceRevision.create({ data: { companyId: company.id, batchId: batch.id, version: 1, state: 'SUBMITTED', action: 'OFFICE_SAVE', reason: 'Synthetic', actorUserId: koh.user.id } });
      const pin = await tx.hrEmploymentRevision.findFirstOrThrow({ where: { employment: { employeeId: office } } });
      await tx.hrAttendanceLine.create({ data: { companyId: company.id, revisionId: revision.id, employeeId: office, employmentRevisionId: pin.id, workDate: new Date('2026-01-05'), startMinute: 480, endMinute: 960, workType: 'Synthetic' } });
      await tx.hrAttendanceBatch.update({ where: { id: batch.id }, data: { currentVersion: 1 } });
    });
    // This attendance arrived after the review, so the payroll is calculated and reviewed again first.
    assert.equal((await step('approve', nancy, {}, 409)).code, 'PAYROLL_REVIEW_STALE');
    await step('return', nancy, { reason: 'Attendance arrived' }); await step('save', koh, { lines: [] }); await step('review', koh);
    // F6-05: approval and an attendance change for the period serialize in the database, whatever the isolation level.
    const reviewed = await db.hrPayrollRun.findFirstOrThrow({ where: { companyId: company.id, state: 'REVIEWED' } }), timeBatch = await db.hrAttendanceBatch.findFirstOrThrow({ where: { companyId: company.id } });
    await assert.rejects(db.$transaction(async tx => {
      await tx.hrPayrollRun.update({ where: { id: reviewed.id }, data: { state: 'APPROVED', version: reviewed.version + 1 } });
      await assert.rejects(db.$transaction(async other => {
        await other.$executeRawUnsafe(`SET LOCAL lock_timeout = '500ms'`);
        await other.hrAttendanceRevision.create({ data: { companyId: company.id, batchId: timeBatch.id, version: 2, state: 'SUBMITTED', action: 'OFFICE_SAVE', reason: 'Concurrent', actorUserId: koh.user.id } });
      }), /lock timeout/);
      throw new Error('UNDO');
    }, { timeout: 20_000 }), /UNDO/);
    await step('approve', nancy);
    // Approved payroll locks its attendance, in the database too.
    const officeTime = await db.hrAttendanceBatch.findFirstOrThrow({ where: { companyId: company.id } });
    await assert.rejects(db.hrAttendanceRevision.create({ data: { companyId: company.id, batchId: officeTime.id, version: 2, state: 'SUBMITTED', action: 'OFFICE_SAVE', reason: 'Late change', actorUserId: koh.user.id } }), /PAYROLL_PERIOD_LOCKED/);
    await step('save', koh, { lines: [] }, 409);
    await call('/runs/' + run.id + '/transfer-list', nancy, undefined, 403);
    const list = await call('/runs/' + run.id + '/transfer-list', porn);
    const cost = await call('/runs/' + run.id + '/summary', koh);
    assert.ok(cost.rows.length > 0 && cost.rows.every((r: any) => Number.isInteger(r.time.late) && Number.isInteger(r.time.absent) && Array.isArray(r.time.overtime) && /^\d+\.\d\d$/.test(r.fund.total) && typeof r.fund.complete === 'boolean'));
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

    // Bank reconciliation sees one line per bank transfer, without names, and both months balance.
    const bankActor = async (label: string, last: string) => { const who = await actor(label, []); await db.rolePermission.createMany({ data: (await db.permission.findMany({ where: { permissionCode: { in: ['finance.bank_reconciliation.view', 'finance.bank_reconciliation.' + last, 'finance.payment.view', 'projects.access_all'] } } })).map(p => ({ roleId: who.role.id, permissionId: p.id })) }); return who; };
    const preparer = await bankActor('BANKPREP', 'prepare'), checker = await bankActor('BANKCHECK', 'check');
    const bank = async (path: string, who: Actor, body: unknown, status = 201) => { const response = await fetch(base + '/finance/bank-reconciliations' + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken },
      body: JSON.stringify({ requestKey: randomUUID(), ...body as object }) }), result = await response.json() as any; assert.equal(response.status, status, JSON.stringify(result).slice(0, 300)); return result.data ?? result; };
    let month = await bank('', preparer, { bankName: 'Synthetic Bank', accountNumber: '1234567890', month: '2026-01', openingBalance: '18447.50', closingBalance: '0.00' });
    assert.deepEqual(month.payments.map((x: any) => [x.paymentNumber, x.supplier.supplierName, x.paymentDate.slice(0, 10), Number(x.amount)]), [['Salaries', '2026-01-01 to 2026-01-15', '2026-01-20', 18187.5], ['Salaries', '2026-01-01 to 2026-01-15', '2026-01-21', 260]].sort((a, b) => month.payments.findIndex((x: any) => Number(x.amount) === a[3]) - month.payments.findIndex((x: any) => Number(x.amount) === b[3])));
    const salary = (x: any, direction = 'OUTBOUND') => ({ date: x.paymentDate.slice(0, 10), direction, amount: Number(x.amount).toFixed(2), reference: null, description: null, explanation: null, paymentIds: [x.id] }), given = (lines: unknown[]) => ({ expectedVersion: month.version, openingBalance: '18447.50', closingBalance: '0.00', lines });
    await bank('/' + month.id + '/save', preparer, given([salary(month.payments[0], 'INBOUND')]), 422);
    month = await bank('/' + month.id + '/save', preparer, given(month.payments.map((x: any) => salary(x))));
    assert.deepEqual([month.unresolvedLines, month.payments], [[], []]);
    month = await bank('/' + month.id + '/submit', preparer, { expectedVersion: month.version }); month = await bank('/' + month.id + '/check', checker, { expectedVersion: month.version });
    assert.equal(month.state, 'CHECKED');
    // F6-07: Finance and the accounts get a transfer's own identity, never a person's HR payment key.
    const personal = new Set((await db.hrPayrollPayment.findMany({ where: { companyId: company.id }, select: { id: true } })).map(row => row.id));
    assert.deepEqual(month.lines.flatMap((x: any) => x.matches.map((m: any) => m.payment.id)).filter((id: string) => personal.has(id)), []);
    await assert.rejects(db.bankStatementSalary.deleteMany({ where: { reconciliationId: month.id } }), /BANK_STATEMENT_LOCKED/);

    // An error found after payment: old, new and difference are shown and paid in the next period. The paid period stays fixed.
    const secondRun = run;
    assert.equal((await call('/runs', koh, { ...key(), periodStart: '2025-12-16' }, 409)).code, 'PAYROLL_LATER_APPROVED');
    run = await call('/runs', koh, { ...key(), periodStart: '2026-02-01' });
    const figure = (extra = {}) => { const { employeeId: _, ...rest } = line(office, extra); return rest; };
    const fix = (periodStart: string, extra = {}) => ({ periodStart, note: 'Overtime was missed', ...figure(extra) }), before = (await seen()).employees[0];
    assert.deepEqual(before.correctable.map((x: any) => [x.periodStart, x.net]), [['2026-01-01', '14187.50']]);
    await step('save', koh, { lines: [line(office, { corrections: [fix('2026-02-01')] })] }, 422);
    assert.equal((await step('save', koh, { lines: [line(office, { corrections: [fix('2026-01-16', { time: [] })] })] }, 409)).code, 'PAYROLL_CORRECTION_INVALID');
    await step('save', koh, { lines: [line(office, { corrections: [{ ...fix('2026-01-01'), ...before.correctable[0].input }] }), line(worker, { workedMinutes: 0, timeNote: 'No work' })] });
    assert.deepEqual((await seen()).employees[0].problems, ['CORRECTION_NO_CHANGE']);
    // 80 minutes of overtime become 140: rounded 90 to 150 minutes at 125 x 1.5 an hour is THB 187.50 more.
    await step('save', koh, { lines: [line(office, { corrections: [fix('2026-01-01', { tax: '120', time: [{ date: '2026-01-05', kind: 'OT_WORKDAY', minutes: 140 }] })] })] });
    const fixed = (await seen()).employees[0];
    assert.deepEqual([fixed.problems, fixed.result.corrections[0].before.net, fixed.result.corrections[0].after.net, fixed.result.corrections[0].difference, fixed.result.lines.filter((l: any) => l.code.startsWith('CORRECTION')).map((l: any) => [l.code, l.amount])],
      [[], '14187.50', '14355.00', '167.50', [['CORRECTION', '187.50'], ['CORRECTION_TAX', '-20.00']]]);
    await step('review', koh); await step('approve', nancy);
    const later = await call('/runs/' + run.id + '/summary', koh);
    assert.equal(later.projects.reduce((sum: number, p: any) => sum + Math.round(Number(p.amount) * 100), 0), Math.round(Number(later.total) * 100));
    assert.equal(later.projects.find((p: any) => p.label === 'Office').amount, '187.50');
    // The earlier period cannot be reopened, and a second correction starts from the first one.
    const lockedRun = run; run = await call('/runs/' + secondRun.id, koh);
    assert.equal((await step('return', nancy, { reason: 'x' }, 409)).code, 'PAYROLL_LATER_APPROVED');
    await assert.rejects(db.hrPayrollRun.update({ where: { id: secondRun.id }, data: { state: 'DRAFT', version: run.version + 1 } }), /PAYROLL_PERIOD_LOCKED/);
    run = await call('/runs', koh, { ...key(), periodStart: '2026-02-16' });
    assert.deepEqual((await seen()).employees[0].correctable, []);
    const nextRun = run; run = lockedRun;
    await step('pay', nancy, { payments: [{ ...pay(office, (await seen()).employees[0].outstanding), paidOn: '2026-02-20' }] }); run = nextRun;
    assert.deepEqual((await seen()).employees[0].correctable.map((x: any) => [x.periodStart, x.net]), [['2026-02-01', '14100.00'], ['2026-01-01', '14355.00']]);
    run = lockedRun;

    // Amounts are never readable in the database or audit log, and history is fixed.
    const stored = JSON.stringify([await db.hrPayrollLine.findMany({ where: { companyId: company.id } }), await db.hrPayrollPayment.findMany({ where: { companyId: company.id } }), await db.hrPayProfile.findMany({ where: { companyId: company.id } }),
      await db.auditLog.findMany({ where: { companyId: company.id } }), await db.hrReplay.findMany({ where: { companyId: company.id } })]);
    for (const secret of ['14187.50', '30000', 'SYN-REF', '1234567890']) assert.ok(!stored.includes(secret), secret);
    await assert.rejects(db.hrPayrollLine.deleteMany({ where: { runId: paidRun.id } }), /PAYROLL_HISTORY_IMMUTABLE/);
    await assert.rejects(db.hrPayrollRun.update({ where: { id: paidRun.id }, data: { state: 'DRAFT', version: 99 } }), /PAYROLL_TRANSITION_INVALID/);
    await assert.rejects(db.hrPayProfile.update({ where: { id: r1.id }, data: { ciphertext: '{}' } }), /PAYROLL_TRANSITION_INVALID/);
    await assert.rejects(db.hrPayrollPayment.create({ data: { companyId: company.id, runId: paidRun.id, employeeId: office, version: 9, runVersion: 99, paidOn: new Date(), ciphertext: '{}' } }), /PAYROLL_LOCKED/);
    assert.equal(await othersHolding(), heldBefore);

    // The accounts see one total for each bank transfer, never a person; the rule and the posting need two people.
    const { LedgerEntryService } = await import('../accounting/ledger-entry.service'), { AuditService } = await import('../audit/audit.service'), { PayrollBankTransfers } = await import('./payroll-bank-transfers');
    const ledger = new LedgerEntryService(db, new AuditService(db), app.get(PayrollBankTransfers, { strict: false })), rights = await db.permission.findMany({ where: { permissionCode: { in: ['accounting.entry.view', 'accounting.entry.prepare', 'accounting.entry.approve', 'projects.access_all'] } } });
    const accountant = async (who: Actor) => { await db.rolePermission.createMany({ data: rights.map(row => ({ roleId: who.role.id, permissionId: row.id })) }); return { auth: (await sessions.resolve(who.issued.sessionToken))! }; };
    const [maker, reviewer] = [await accountant(porn), await accountant(nancy)], payment = await db.hrPayrollPayment.findFirstOrThrow({ where: { companyId: company.id }, orderBy: { id: 'asc' } }), monthStart = new Date(payment.paidOn.toISOString().slice(0, 7) + '-01');
    const [payCost, payBank] = await Promise.all([['PAY', 'EXPENSE'], ['BANK', 'ASSET']].map(([code, accountType]) => db.glAccount.create({ data: { companyId: company.id, code: code!, name: code!, accountType: accountType! } })));
    const period = await db.glPeriod.create({ data: { companyId: company.id, startDate: monthStart, endDate: new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 0)) } }), rule = randomUUID(), sheet = randomUUID();
    await ledger.proposeRule(maker, { id: rule, kind: 'SALARY_PAID', effectiveFrom: monthStart, debitAccountId: payCost!.id, creditAccountId: payBank!.id, reference: 'Synthetic' });
    await ledger.decideRule(reviewer, rule, { accept: true, reason: null, digest: null });
    const page = await ledger.period(maker.auth, period.id), transfers = (await app.get(PayrollBankTransfers, { strict: false }).list(db as any, company.id, period.endDate)).filter(row => row.paidOn >= monthStart);
    assert.ok(transfers.length > 0); assert.deepEqual(page.movements.map(m => [m.kind, m.amount.toFixed(2), m.status]).sort(), transfers.map(t => ['SALARY_PAID', t.amount.toFixed(2), 'READY']).sort());
    assert.ok(page.movements.every(m => /^Salaries \d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d$/.test(m.detail) && m.project === null));
    await ledger.prepare(maker, period.id, { id: sheet, digest: page.digest! });
    assert.ok((await ledger.decide(reviewer, sheet, { accept: true, reason: null, digest: page.digest })).movements.every(m => m.status === 'POSTED'));
    assert.deepEqual((await ledger.period(maker.auth, period.id)).movements.filter(m => personal.has(m.sourceId)), []);

    // F6-02: a salary transferred late explains the line of an earlier checked month, under the same transfer identity.
    const approved = await db.hrPayrollRun.findUniqueOrThrow({ where: { id: secondRun.id } });
    await call('/runs/' + secondRun.id + '/pay', nancy, { ...key(), expectedVersion: approved.version, payments: [pay(office, '100.00', '2026-03-02')] });
    let february = await bank('', preparer, { bankName: 'Synthetic Bank', accountNumber: '9876543210', month: '2026-02', openingBalance: '100.00', closingBalance: '0.00' });
    const spent = (explanation: string | null) => ({ date: '2026-02-27', direction: 'OUTBOUND', amount: '100.00', reference: null, description: null, explanation, paymentIds: [] });
    const filed = () => ({ expectedVersion: february.version, openingBalance: '100.00', closingBalance: '0.00' });
    february = await bank('/' + february.id + '/save', preparer, { ...filed(), lines: [spent(null)] });
    // F6-03: a salary amount that is not the transfer total cannot be sent for checking, however it was written.
    const draftView = (await (await fetch(base + '/finance/bank-reconciliations/' + february.id, { headers: { cookie: 'erp_session=' + preparer.issued.sessionToken } })).json() as any).data;
    assert.deepEqual(draftView.latePayments, []);
    const marchList = (await app.get(PayrollBankTransfers, { strict: false }).list(db as any, company.id, new Date('2026-03-31'))).filter(row => row.paidOn >= new Date('2026-03-01'));
    assert.equal(marchList.length, 1);
    let april = await bank('', preparer, { bankName: 'Synthetic Bank', accountNumber: '5555555555', month: '2026-03', openingBalance: '1.00', closingBalance: '0.00' });
    april = await bank('/' + april.id + '/save', preparer, { expectedVersion: april.version, openingBalance: '1.00', closingBalance: '0.00', lines: [{ ...spent(null), date: '2026-03-03', amount: '1.00' }] });
    await db.$executeRaw`INSERT INTO bank_statement_salaries VALUES (${marchList[0]!.id}::uuid, ${company.id}::uuid, ${april.id}::uuid, 1, 1.00)`;
    await bank('/' + april.id + '/submit', preparer, { expectedVersion: april.version }, 409);
    await bank('/' + april.id + '/cancel', preparer, { expectedVersion: april.version, reason: 'Synthetic' });
    february = await bank('/' + february.id + '/save', preparer, { ...filed(), lines: [spent('Salary recorded in March')] });
    february = await bank('/' + february.id + '/submit', preparer, { expectedVersion: february.version }); february = await bank('/' + february.id + '/check', checker, { expectedVersion: february.version });
    const offered = february.latePayments.length ? february.latePayments : (await (await fetch(base + '/finance/bank-reconciliations/' + february.id, { headers: { cookie: 'erp_session=' + preparer.issued.sessionToken } })).json() as any).data.latePayments;
    assert.deepEqual(offered.map((row: any) => [row.paymentNumber, row.amount, personal.has(row.id)]), [['Salaries', '100', false]]);
    february = await bank('/' + february.id + '/late-payments', preparer, { paymentId: offered[0].id, lineNumber: 1, note: 'Recorded in March' });
    assert.deepEqual(february.lines[0].latePayments.map((x: any) => x.payment.id), [offered[0].id]);
    await db.rolePermission.deleteMany({ where: { role: { companyId: company.id }, permission: { permissionCode: { startsWith: 'accounting.entry.' } } } });
    console.log('PAYROLL_NATIVE_PASS');
  } finally { await app.close(); }
});
