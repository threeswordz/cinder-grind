import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test, { after, before } from 'node:test';

import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { ApprovalService } from '../approval/approval.service';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';

let app: INestApplication, base: string, db: PrismaService;
before(async () => {
  process.env.HR_PRIVATE_KEYS = JSON.stringify({ test1: randomBytes(32).toString('base64') });
  process.env.HR_PRIVATE_ACTIVE_KEY_ID = 'test1';
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl(); db = app.get(PrismaService);
});
after(() => app.close());

const values = (extra = {}) => ({ otWorkday: '1.5', workHoliday: '1', otHoliday: '3', ssoEmployeePercent: '5', ssoCompanyPercent: '5', ssoMonthlyCap: '875', ssoComponents: ['BASE'], fundEmployeePercent: '1', fundCompanyPercent: '2', fundComponents: ['BASE'], ...extra });
const figure = (extra = {}) => ({ workedMinutes: null, timeNote: null, time: [], tax: '0', priorSso: null, adjustments: [], ...extra });
const line = (employeeId: string, extra = {}) => ({ employeeId, ...figure(extra) });

/** One synthetic Company: HR prepares, a manager approves rates, finance approves payroll. Every step goes over HTTP. */
async function site() {
  const sessions = app.get(SessionService), tag = randomUUID().slice(0, 8).toUpperCase();
  const company = await db.company.create({ data: { companyCode: 'PRV' + tag, companyName: 'Synthetic payroll review company' } }), companyId = company.id;
  const actor = async (label: string, rights: string[]) => {
    const employee = await db.employee.create({ data: { companyId, employeeCode: label, employeeName: label } });
    const user = await db.user.create({ data: { companyId, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
    const role = await db.role.create({ data: { companyId, roleCode: 'SYN_' + label, roleName: label } });
    await db.rolePermission.createMany({ data: (await db.permission.findMany({ where: { permissionCode: { in: rights.map(x => 'hr.payroll.' + x) } } })).map(p => ({ roleId: role.id, permissionId: p.id })) });
    await db.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
    return { user, role, issued: await sessions.create(user) };
  };
  const hr = await actor('HR', ['view', 'prepare']), manager = await actor('MANAGER', ['view', 'rates']), finance = await actor('FINANCE', ['view', 'approve']), admin = await actor('ADMIN', []);
  for (const who of [hr, manager, finance]) await db.hrCompanyAccess.create({ data: { companyId, userId: who.user.id, category: 'payroll', reasonCode: 'OWNER_APPROVED_SCOPE', updatedByUserId: admin.user.id } });
  type Actor = typeof hr;
  const send = async (path: string, who: Actor, body?: unknown) => {
    const response = await fetch(base + '/hr/payroll/companies/' + companyId + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken },
      ...(body === undefined ? {} : { body: JSON.stringify({ requestId: randomUUID(), ...body as object }) }) });
    return { status: response.status, body: await response.json() as any };
  };
  const call = async (path: string, who: Actor, body?: unknown, status = body === undefined ? 200 : 201) => { const got = await send(path, who, body); assert.equal(got.status, status, path + ' ' + JSON.stringify(got.body).slice(0, 400)); return got.body.data ?? got.body; };
  const employ = (employeeId: string, facts: { payBasis: string; startDate: string; endDate?: string }) => db.$transaction(async tx => {
    const employment = await tx.hrEmployment.upsert({ where: { companyId_employeeId: { companyId, employeeId } }, create: { companyId, employeeId }, update: {} }), version = employment.currentVersion + 1;
    const row = await tx.hrEmploymentRevision.create({ data: { companyId, employmentId: employment.id, version, payBasis: facts.payBasis, employmentForm: 'PERMANENT', siteKind: 'OFFICE', startDate: new Date(facts.startDate), endDate: facts.endDate ? new Date(facts.endDate) : null, ciphertext: '{}', actorUserId: hr.user.id } });
    await tx.hrEmployment.update({ where: { id: employment.id }, data: { currentVersion: version } });
    return row;
  });
  const hire = async (code: string, payBasis = 'MONTHLY', startDate = '2025-01-01') => { const row = await db.employee.create({ data: { companyId, employeeCode: code, employeeName: code } }); await employ(row.id, { payBasis, startDate }); return row.id; };
  const rates = async (employeeId: string, baseRate: string, expectedVersion = 0, effectiveFrom = '2026-01-01') => {
    const row = await call('/employees/' + employeeId + '/rates', hr, { expectedVersion, effectiveFrom, baseRate, position: '0', housingFood: '0', telephone: '0', vehicleCare: '0', fundOpeningEmployee: null, fundOpeningCompany: null });
    await call('/rates/' + row.id + '/decision', manager, { decision: 'APPROVE' }); await call('/rates/' + row.id + '/decision', finance, { decision: 'ACKNOWLEDGE' });
    return row.id as string;
  };
  const settings = async (expectedVersion = 0, extra = {}, effectiveFrom = '2026-01-01') => { const row = await call('/settings', hr, { expectedVersion, effectiveFrom, accountantReference: 'Synthetic letter', values: values(extra) }); await call('/settings/' + row.id + '/decision', finance, { decision: 'APPROVE' }); return row.id as string; };
  /** Submitted attendance for the office, as a new revision of the same batch. */
  const attend = async (employeeId: string, periodStart: string, workDate: string, startMinute: number, endMinute: number, given?: any) => { const work = async (tx: any) => {
    const batch = await tx.hrAttendanceBatch.findFirst({ where: { companyId, scopeKey: 'OFFICE', periodStart: new Date(periodStart) } }) ?? await tx.hrAttendanceBatch.create({ data: { companyId, projectId: null, scopeKey: 'OFFICE', periodStart: new Date(periodStart) } });
    const version = batch.currentVersion + 1, pin = await tx.hrEmploymentRevision.findFirstOrThrow({ where: { employment: { employeeId } }, orderBy: { version: 'desc' } });
    const revision = await tx.hrAttendanceRevision.create({ data: { companyId, batchId: batch.id, version, state: 'SUBMITTED', action: 'OFFICE_SAVE', reason: 'Synthetic', actorUserId: hr.user.id } });
    await tx.hrAttendanceLine.create({ data: { companyId, revisionId: revision.id, employeeId, employmentRevisionId: pin.id, workDate: new Date(workDate), startMinute, endMinute, workType: 'Synthetic' } });
    await tx.hrAttendanceBatch.update({ where: { id: batch.id }, data: { currentVersion: version } });
  }; return given ? work(given) : db.$transaction(work); };
  const payroll = (id: string, version: number) => {
    const run = { id, version, read: (who = hr) => call('/runs/' + id, who), person: async (code: string) => (await run.read()).employees.find((e: any) => e.employeeCode === code),
      step: async (action: string, who: Actor, extra = {}, status = 201) => { const got = await call('/runs/' + id + '/' + action, who, { expectedVersion: run.version, ...extra }, status); if (status === 201) run.version = got.version; return got; },
      pay: (employeeId: string, amount: string, status = 201) => run.step('pay', finance, { payments: [{ employeeId, amount, paidOn: '2026-02-20', reference: 'SYN' }] }, status) };
    return run;
  };
  const start = async (periodStart: string) => { const row = await call('/runs', hr, { periodStart }); return payroll(row.id, row.version); };
  const approve = async (run: ReturnType<typeof payroll>, lines: unknown[]) => { await run.step('save', hr, { lines }); await run.step('review', hr); await run.step('approve', finance); };
  return { companyId, hr, manager, finance, send, call, employ, hire, rates, settings, attend, start, approve };
}

test('payment is complete for one person only when that person has the whole approved amount', async () => {
  const s = await site(), [first, second] = [await s.hire('T1'), await s.hire('T2')];
  await s.rates(first, '30000'); await s.rates(second, '20000'); await s.settings();
  const january = await s.start('2026-01-01');
  await s.approve(january, [line(first), line(second)]);
  const net = (await january.person('T1')).result.net as string, other = (await january.person('T2')).result.net as string;
  assert.deepEqual([net, other], ['14100.00', '9400.00']);
  const states = async () => (await january.read()).employees.map((e: any) => [e.employeeCode, e.paymentState, e.paidTotal, e.outstanding]);
  assert.deepEqual(await states(), [['T1', 'UNPAID', '0.00', net], ['T2', 'UNPAID', '0.00', other]]);

  // T2 is paid in full and T1 in part. Only T2's period can be corrected.
  await january.pay(second, other); await january.pay(first, '4000.00');
  assert.deepEqual(await states(), [['T1', 'PARTIAL', '4000.00', '10100.00'], ['T2', 'PAID', other, '0.00']]);
  assert.equal((await january.read()).state, 'APPROVED');
  const february = await s.start('2026-02-01'), fix = (employeeId: string, extra = {}) => ({ lines: [line(employeeId, { corrections: [{ periodStart: '2026-01-01', note: 'Tax was wrong', ...figure({ tax: '100', ...extra }) }] })] });
  const offered = async (run = february) => (await run.read()).employees.map((e: any) => [e.employeeCode, e.correctable.map((p: any) => p.periodStart), e.unpaidPeriods.map((p: any) => [p.periodStart, p.paid, p.outstanding])]);
  assert.deepEqual(await offered(), [['T1', [], [['2026-01-01', '4000.00', '10100.00']]], ['T2', ['2026-01-01'], []]]);
  assert.equal((await february.step('save', s.hr, fix(first), 409)).code, 'PAYROLL_CORRECTION_INVALID');
  await february.step('save', s.hr, fix(second));

  // One satang short is still not paid; more than the rest is refused; the last satang completes it.
  await january.pay(first, '10099.99');
  assert.equal((await february.step('save', s.hr, fix(first), 409)).code, 'PAYROLL_CORRECTION_INVALID');
  assert.equal((await january.pay(first, '0.02', 409)).code, 'PAYROLL_PAYMENT_EXCEEDS');
  await january.pay(first, '0.01');
  assert.deepEqual([await states(), (await january.read()).state], [[['T1', 'PAID', net, '0.00'], ['T2', 'PAID', other, '0.00']], 'PAID']);
  await february.step('save', s.hr, fix(first));
  assert.equal((await february.person('T1')).result.corrections[0].difference, '-100.00');

  // The corrected amount counts as paid only after the payroll that carries it is paid to the same person.
  await february.step('review', s.hr); await february.step('approve', s.finance);
  const half = await s.start('2026-02-16');
  assert.deepEqual((await offered(half)).map((x: any) => x[1]), [[], []]);
  await february.pay(second, (await february.person('T2')).result.net);
  assert.deepEqual((await offered(half)).map((x: any) => x[1]), [[], ['2026-02-01', '2026-01-01']]);
});

test('approval refuses a reviewed payroll once any of its inputs changed, until it is reviewed again', async () => {
  const s = await site(), office = await s.hire('T1'), worker = await s.hire('T2', 'DAILY');
  await s.rates(office, '30000'); await s.rates(worker, '400'); await s.settings();
  await s.attend(worker, '2026-01-01', '2026-01-05', 480, 960);
  const run = await s.start('2026-01-01'), given = [line(office), line(worker, { workedMinutes: 960, timeNote: 'Paper time sheet' })];
  await run.step('save', s.hr, { lines: given }); await run.step('review', s.hr);
  const refused = async (codes: string[]) => {
    const seen = await run.read(s.finance);
    assert.deepEqual([seen.state, seen.employees.filter((e: any) => e.problems.length).map((e: any) => e.employeeCode)], ['REVIEWED', codes]);
    const answer = await run.step('approve', s.finance, {}, 409);
    assert.equal(answer.code, 'PAYROLL_REVIEW_STALE'); for (const code of codes) assert.ok(answer.detail.includes(code));
    assert.equal((await db.hrPayrollRun.findUniqueOrThrow({ where: { id: run.id } })).state, 'REVIEWED');
  };
  // Going back alone is not enough: the figures are calculated again and reviewed again.
  const renew = async (lines: unknown[] = []) => { await run.step('return', s.finance, { reason: 'Records changed' }); await run.step('review', s.hr, {}, 409); await run.step('save', s.hr, { lines }); await run.step('review', s.hr); };

  // Attendance: the note already explained a difference, and the total stays the same, yet the reviewed record was replaced.
  await s.attend(worker, '2026-01-01', '2026-01-06', 480, 960);
  await refused(['T2']); await renew();

  // Approved leave: asking changes nothing; approving it does.
  const approvals = app.get(ApprovalService), sessions = app.get(SessionService), role = s.manager.role, entityType = 'HR_WORK_REQUEST_REVISION', workflowCode = 'SYN_REQUEST';
  await db.approvalWorkflow.create({ data: { companyId: s.companyId, workflowCode, workflowName: 'Synthetic', entityType, steps: { create: { stepNo: 1, stepName: 'Synthetic', stepRoles: { create: { roleId: role.id } } } } } });
  const requestId = randomUUID(), id = randomUUID(), pin = await db.hrEmploymentRevision.findFirstOrThrow({ where: { employment: { employeeId: office } } });
  const instance = await db.$transaction(async tx => {
    await tx.hrWorkRequest.create({ data: { id: requestId, companyId: s.companyId, employeeId: office, kind: 'LEAVE' } });
    const started = await approvals.start({ companyId: s.companyId, workflowCode, entityType, entityId: id }, tx);
    await tx.hrWorkRequestRevision.create({ data: { id, companyId: s.companyId, requestId, version: 1, operation: 'REQUEST', employmentRevisionId: pin.id, makerUserId: s.hr.user.id, approvalInstanceId: started.id, leaveType: 'ANNUAL', reason: 'Synthetic' } });
    await tx.hrWorkRequestDay.create({ data: { companyId: s.companyId, revisionId: id, workDate: new Date('2026-01-07'), leavePortion: 'FULL_DAY' } });
    await tx.hrWorkRequest.update({ where: { id: requestId }, data: { currentVersion: 1 } });
    return started;
  });
  assert.ok((await run.read(s.finance)).employees.every((e: any) => !e.problems.length));
  await approvals.approve(instance.id, (await sessions.resolve(s.manager.issued.sessionToken))!, s.hr.user.id);
  await refused(['T1']); await renew([line(office, { time: [{ date: '2026-01-07', kind: 'PAID_LEAVE', minutes: 480 }] })]);

  // Pay rates, accountant settings, employment and a new person.
  await s.rates(office, '31000', 1); await refused(['T1']); await renew();
  await s.settings(1, { ssoMonthlyCap: '900' }); await refused(['T1', 'T2']); await renew();
  await s.employ(office, { payBasis: 'MONTHLY', startDate: '2025-01-01', endDate: '2026-01-10' }); await refused(['T1']); await renew();
  const joined = await s.hire('T3', 'MONTHLY', '2026-01-12'); await refused(['T3']);
  await s.rates(joined, '15000'); await renew([line(joined)]);

  // Attendance saved while the payroll is being approved: one of the two loses, never both succeed on different facts.
  let release = () => {}; const held = new Promise<void>(resolve => { release = resolve; });
  let written = () => {}; const ready = new Promise<void>(resolve => { written = resolve; });
  const late = db.$transaction(async tx => { await s.attend(worker, '2026-01-01', '2026-01-08', 480, 900, tx); written(); await held; }, { isolationLevel: 'Serializable', timeout: 20000 }).then(() => true, () => false);
  await ready;
  const approving = s.send('/runs/' + run.id + '/approve', s.finance, { expectedVersion: run.version });
  await Promise.race([approving, new Promise(resolve => setTimeout(resolve, 1500))]); release();
  const [saved, answer] = await Promise.all([late, approving]);
  assert.notEqual(saved, answer.status === 201, 'attendance saved=' + saved + ' approval=' + answer.status);
  if (saved) { await refused(['T2']); await renew(); await run.step('approve', s.finance); }
  assert.equal((await run.read()).state, 'APPROVED');
});

test('a correction uses the employment, rates and settings its period was approved on', async () => {
  const s = await site(), person = await s.hire('T1'), oldRates = await s.rates(person, '30000'), oldSetting = await s.settings();
  const january = await s.start('2026-01-01');
  await s.approve(january, [line(person, { tax: '100', time: [{ date: '2026-01-05', kind: 'LATE', minutes: 30 }] })]);
  const paid = (await january.person('T1')).result; await january.pay(person, paid.net);
  const pinned = await db.hrEmploymentRevision.findFirstOrThrow({ where: { employment: { employeeId: person } } });

  // Employed again from February as a daily worker, with new rates and settings also dated back to January.
  await s.employ(person, { payBasis: 'DAILY', startDate: '2026-02-01', endDate: '2026-06-30' });
  await s.rates(person, '900', 1); await s.settings(1, { ssoEmployeePercent: '3', fundEmployeePercent: '4' });
  const february = await s.start('2026-02-01'), fix = (extra = {}) => ({ lines: [line(person, { workedMinutes: 480, timeNote: 'One day', corrections: [{ periodStart: '2026-01-01', note: 'Synthetic', ...figure({ tax: '100', ...extra }) }] })] });
  assert.equal((await february.person('T1')).correctable[0].daily, false);
  await february.step('save', s.hr, fix({ time: [{ date: '2026-01-05', kind: 'LATE', minutes: 30 }] }));
  assert.deepEqual((await february.person('T1')).problems, ['CORRECTION_NO_CHANGE']);
  // Without the lateness only that deduction, and what is taken as a share of basic pay, comes back at the January rates.
  await february.step('save', s.hr, fix());
  const row = await february.person('T1'), after = row.result.corrections[0].after;
  assert.deepEqual(after.lines, [{ code: 'BASE', amount: '15000.00' }, { code: 'SSO', amount: '-750.00' }, { code: 'FUND', amount: '-150.00' }, { code: 'TAX', amount: '-100.00' }]);
  assert.deepEqual([row.result.corrections[0].before.net, after.net], [paid.net, '14000.00']);
  assert.equal(row.result.lines.find((l: any) => l.code === 'BASE').amount, '900.00', 'the new period uses the new employment and rates');

  // The records used are kept with the correction.
  const { HrPrivateCrypto } = await import('../hr/hr-private-crypto');
  const stored = await db.hrPayrollLine.findFirstOrThrow({ where: { runId: february.id }, orderBy: { version: 'desc' } });
  const { pins } = JSON.parse(new HrPrivateCrypto().open(stored.ciphertext, { companyId: s.companyId, employeeId: person, category: 'payroll-line', recordId: stored.id, version: stored.version }).toString('utf8'));
  assert.deepEqual(pins.corrections.map((c: any) => [c.profileId, c.settingId, c.employmentRevisionId]), [[oldRates, oldSetting, pinned.id]]);
  assert.notEqual(pins.employmentRevisionId, pinned.id);

  // A second correction starts from the first one and still uses the January records.
  await february.step('review', s.hr); await february.step('approve', s.finance); await february.pay(person, (await february.person('T1')).result.net);
  const half = await s.start('2026-02-16');
  await half.step('save', s.hr, { lines: [line(person, { workedMinutes: 480, timeNote: 'One day', corrections: [{ periodStart: '2026-01-01', note: 'Again', ...figure({ tax: '40' }) }] })] });
  const again = (await half.person('T1')).result.corrections[0];
  assert.deepEqual([again.before.net, again.after.net, again.changes], ['14000.00', '14060.00', [{ code: 'TAX', amount: '60.00' }]]);
});

test('a backdated rate is paid as a difference only when HR asks for it and finance approves it', async () => {
  const s = await site(), person = await s.hire('T1'), firstRates = await s.rates(person, '30000'); await s.settings();
  const january = await s.start('2026-01-01'); await s.approve(january, [line(person)]);
  await january.pay(person, (await january.person('T1')).result.net);
  const february = await s.start('2026-02-01'), fix = (extra = {}) => ({ lines: [line(person, { corrections: [{ periodStart: '2026-01-01', note: 'New salary from January', ...figure(), ...extra }] })] });
  assert.equal((await february.person('T1')).correctable[0].newRates, false);

  // A raise dated back to January does not change what was paid until HR chooses it.
  const newRates = await s.rates(person, '33000', 1);
  assert.equal((await february.person('T1')).correctable[0].newRates, true);
  await february.step('save', s.hr, fix());
  assert.deepEqual((await february.person('T1')).problems, ['CORRECTION_NO_CHANGE']);
  await february.step('save', s.hr, fix({ latestRates: 'yes' }), 422);
  await february.step('save', s.hr, fix({ latestRates: true }));
  const shown = (await february.person('T1')).result, one = shown.corrections[0];
  assert.deepEqual([one.latestRates, one.before.net, one.after.net, one.difference, one.changes], [true, '14100.00', '15510.00', '1410.00', [{ code: 'BASE', amount: '1500.00' }, { code: 'SSO', amount: '-75.00' }, { code: 'FUND', amount: '-15.00' }]]);
  assert.deepEqual(shown.lines.filter((l: any) => l.code.startsWith('CORRECTION')), [{ code: 'CORRECTION', amount: '1500.00' }, { code: 'CORRECTION_SSO', amount: '-75.00' }, { code: 'CORRECTION_FUND', amount: '-15.00' }]);

  // Another rate approved after the review stops the approval.
  await february.step('review', s.hr); await s.rates(person, '36000', 2);
  assert.equal((await february.step('approve', s.finance, {}, 409)).code, 'PAYROLL_REVIEW_STALE');
  await february.step('return', s.finance, { reason: 'Rate changed again' }); await february.step('save', s.hr, { lines: [] });
  assert.equal((await february.person('T1')).result.corrections[0].after.lines[0].amount, '18000.00');
  await february.step('review', s.hr); await february.step('approve', s.finance); await february.pay(person, (await february.person('T1')).result.net);

  // The next correction starts from the rates January now stands on, not from the first ones.
  const half = await s.start('2026-02-16'), again = await half.person('T1');
  assert.deepEqual(again.correctable.map((p: any) => [p.periodStart, p.newRates]), [['2026-02-01', false], ['2026-01-01', false]]);
  await half.step('save', s.hr, { lines: [line(person, { corrections: [{ periodStart: '2026-01-01', note: 'Tax', ...figure({ tax: '10' }) }] })] });
  assert.deepEqual((await half.person('T1')).result.corrections[0].changes, [{ code: 'TAX', amount: '-10.00' }]);
  assert.notEqual(firstRates, newRates);

  // A daily wage is never applied to a period that was paid as a monthly salary.
  await s.employ(person, { payBasis: 'DAILY', startDate: '2025-01-01' }); await s.rates(person, '900', 3);
  assert.equal((await half.person('T1')).correctable[0].newRates, false);
  assert.equal((await half.step('save', s.hr, { lines: [line(person, { corrections: [{ periodStart: '2026-01-01', note: 'x', latestRates: true, ...figure() }] })] }, 409)).code, 'PAYROLL_CORRECTION_BASIS');
});

test('someone who has left can be paid a correction of a paid period, and nothing else', async () => {
  const s = await site(), stays = await s.hire('T1'), leaves = await s.hire('T2', 'DAILY'), ends = await s.hire('T3');
  await s.rates(stays, '30000'); await s.rates(leaves, '400'); await s.rates(ends, '20000'); await s.settings();
  const january = await s.start('2026-01-01'), hours = (workedMinutes: number) => ({ workedMinutes, timeNote: 'Paper time sheet' });
  await s.approve(january, [line(stays), line(leaves, hours(4800)), line(ends)]);
  await s.employ(leaves, { payBasis: 'DAILY', startDate: '2025-01-01', endDate: '2026-01-15' });
  const february = await s.start('2026-02-01'), fix = (minutes: number, extra = {}) => line(leaves, { corrections: [{ periodStart: '2026-01-01', note: 'One day was missed', ...figure(hours(minutes)) }], ...extra });
  assert.deepEqual((await february.read()).left, [], 'not offered before the period is paid');
  assert.equal((await february.step('save', s.hr, { lines: [fix(5280)] }, 409)).code, 'PAYROLL_CORRECTION_INVALID');
  await january.pay(leaves, '3760.00');
  const offered = await february.read();
  assert.deepEqual([offered.employees.map((e: any) => e.employeeCode), offered.left.map((e: any) => [e.employeeCode, e.left, e.correctable.map((p: any) => p.periodStart)])], [['T1', 'T3'], [['T2', true, ['2026-01-01']]]]);

  // Only corrections: no hours, tax or adjustment in a period without employment, and no empty line.
  for (const extra of [hours(480), { tax: '5' }, { adjustments: [{ amount: '10', note: 'x' }] }, { time: [{ date: '2026-02-02', kind: 'PAID_LEAVE', minutes: 480 }] }]) assert.equal((await february.step('save', s.hr, { lines: [fix(5280, extra)] }, 409)).code, 'PAYROLL_LEFT_CORRECTIONS_ONLY');
  assert.equal((await february.step('save', s.hr, { lines: [line(leaves)] }, 409)).code, 'PAYROLL_EMPLOYEE_INVALID');
  await february.step('save', s.hr, { lines: [fix(4320)] });
  assert.deepEqual((await february.person('T2')).problems, ['NEGATIVE_NET'], 'money owed by someone who left is not taken through payroll');
  await february.step('save', s.hr, { lines: [fix(5280)] });
  const row = await february.person('T2');
  assert.deepEqual([row.left, row.problems, row.result.warnings, row.result.net, row.result.lines], [true, [], [], '376.00', [{ code: 'CORRECTION', amount: '400.00' }, { code: 'CORRECTION_SSO', amount: '-20.00' }, { code: 'CORRECTION_FUND', amount: '-4.00' }]]);
  assert.deepEqual((await february.read()).left, []);

  // T3 was calculated and then left before this period. Calculating again clears the line, so the payroll is not stuck.
  await february.step('save', s.hr, { lines: [line(stays), line(ends)] });
  await s.employ(ends, { payBasis: 'MONTHLY', startDate: '2025-01-01', endDate: '2026-01-31' });
  assert.deepEqual((await february.person('T3')).problems, ['OUT_OF_DATE']);
  await february.step('save', s.hr, { lines: [] });
  assert.deepEqual([(await february.person('T3')).problems, (await february.person('T3')).result.net], [[], '0.00']);
  // Employed after all: the empty line's zero tax is not taken as a stated tax.
  await s.employ(ends, { payBasis: 'MONTHLY', startDate: '2025-01-01' }); await february.step('save', s.hr, { lines: [] });
  assert.deepEqual((await february.person('T3')).problems, ['TAX_MISSING']);
  await s.employ(ends, { payBasis: 'MONTHLY', startDate: '2025-01-01', endDate: '2026-01-31' }); await february.step('save', s.hr, { lines: [] });

  await february.step('review', s.hr); await february.step('approve', s.finance);
  const read = (what: string) => s.call('/runs/' + february.id + '/' + what, s.hr);
  assert.deepEqual([(await read('payslips')).slips.map((x: any) => x.employeeCode), (await read('summary')).rows.map((x: any) => [x.employeeCode, x.net])], [['T1', 'T2'], [['T1', '14100.00'], ['T2', '376.00']]]);
  await february.pay(leaves, '376.00');

  // The correction-only period is not itself a paid period to correct; January now stands on the corrected figures.
  const half = await s.start('2026-02-16'), [later] = (await half.read()).left;
  assert.deepEqual([later.employeeCode, later.correctable.map((p: any) => [p.periodStart, p.net, p.input.workedMinutes])], ['T2', [['2026-01-01', '4136.00', 5280]]]);
  assert.equal((await half.step('save', s.hr, { lines: [line(leaves, { corrections: [{ periodStart: '2026-02-01', note: 'x', ...figure() }] })] }, 409)).code, 'PAYROLL_CORRECTION_INVALID');
});

test('a hire recorded after the first half was approved does not block the month', async () => {
  const s = await site(), old = await s.hire('T1'); await s.rates(old, '30000'); await s.settings();
  const first = await s.start('2026-01-01'), second = await s.start('2026-01-16');
  const late = await s.hire('T2', 'MONTHLY', '2026-01-10'); await s.rates(late, '15000', 0, '2026-01-10');
  const stated = { lines: [line(old), line(late, { priorSso: { employee: '0', company: '0' } })] };
  // While the first half is still open nothing can be stated for it.
  await second.step('save', s.hr, stated);
  assert.ok((await second.person('T2')).problems.includes('FIRST_HALF_SSO_UNKNOWN'));
  // It was approved before the hire was recorded, so only HR knows what was already taken.
  await s.employ(late, { payBasis: 'MONTHLY', startDate: '2026-01-16' });
  await s.approve(first, [line(old)]);
  await s.employ(late, { payBasis: 'MONTHLY', startDate: '2026-01-10' });
  await second.step('save', s.hr, stated);
  assert.deepEqual((await second.person('T2')).problems, []);
  await second.step('review', s.hr); await second.step('approve', s.finance);
  assert.equal((await second.step('pay', s.finance, { payments: [{ employeeId: old, amount: '1.00', paidOn: '2026-01-30', reference: 'SYN' }] }, 409)).code, 'PAYROLL_PAYMENT_DATE');
});

test('correcting a first half keeps the month inside the social security limit', async () => {
  const s = await site(), person = await s.hire('T1'); await s.rates(person, '30000'); await s.settings();
  const absent = { time: ['05', '06', '07', '08', '09'].map(d => ({ date: '2026-01-' + d, kind: 'ABSENT', minutes: 480 })) };
  const first = await s.start('2026-01-01'); await s.approve(first, [line(person, absent)]); await first.pay(person, (await first.person('T1')).result.net);
  const second = await s.start('2026-01-16'); await s.approve(second, [line(person)]);
  assert.deepEqual([(await first.person('T1')).result.sso, (await second.person('T1')).result.sso], ['500.00', '375.00']);
  const february = await s.start('2026-02-01'), fix = { lines: [line(person, { corrections: [{ periodStart: '2026-01-01', note: 'Not absent', ...figure() }] })] };
  await february.step('save', s.hr, fix);
  // The second half is not transferred yet, so it cannot be adjusted.
  assert.ok((await february.person('T1')).problems.includes('SECOND_HALF_NOT_TRANSFERRED'));
  await second.pay(person, (await second.person('T1')).result.net);
  await february.step('save', s.hr, { lines: [] });
  const shown = await february.person('T1');
  assert.deepEqual(shown.problems, []);
  assert.deepEqual(shown.result.corrections.map((c: any) => [c.periodStart, c.automatic === true, c.after.sso, c.after.company.sso]), [['2026-01-01', false, '750.00', '750.00'], ['2026-01-16', true, '125.00', '125.00']]);
  assert.deepEqual(shown.result.corrections[1].changes, [{ code: 'SSO', amount: '250.00' }]);
  await february.step('review', s.hr); await february.step('approve', s.finance); await february.pay(person, shown.result.net);
  // Both periods now stand on the corrected figures, and a later correction starts from them.
  const later = await s.start('2026-02-16');
  assert.deepEqual((await later.person('T1')).correctable.map((p: any) => p.periodStart), ['2026-02-01', '2026-01-16', '2026-01-01']);
  await later.step('save', s.hr, { lines: [line(person, { corrections: [{ periodStart: '2026-01-01', note: 'Tax', ...figure({ tax: '10' }) }] })] });
  assert.deepEqual((await later.person('T1')).result.corrections.map((c: any) => c.periodStart), ['2026-01-01']);
});

test('a period with nobody employed cannot be started, and rates reach everyone who still needs them', async () => {
  const s = await site(), stays = await s.hire('T1'), short = await s.hire('T2', 'DAILY', '2026-01-02'), coming = await s.hire('T3', 'MONTHLY', '2099-01-01');
  await s.employ(short, { payBasis: 'DAILY', startDate: '2026-01-02', endDate: '2026-01-09' });
  assert.equal((await s.call('/runs', s.hr, { periodStart: '2024-12-16' }, 409)).code, 'PAYROLL_NO_PEOPLE');
  assert.equal(await db.hrPayrollRun.count({ where: { companyId: s.companyId } }), 0);
  await s.start('2026-01-01');
  const listed = (await s.call('', s.hr)).employees.map((e: any) => e.id);
  for (const id of [stays, short, coming]) assert.ok(listed.includes(id));

  // The welfare fund balance before ERP says up to when it counts and where it comes from.
  const opening = { expectedVersion: 0, effectiveFrom: '2026-01-01', baseRate: '30000', position: '0', housingFood: '0', telephone: '0', vehicleCare: '0', fundOpeningEmployee: '100', fundOpeningCompany: '200' };
  await s.call('/employees/' + stays + '/rates', s.hr, opening, 422);
  await s.call('/employees/' + stays + '/rates', s.hr, { ...opening, fundOpeningAsOf: '2099-01-01', fundOpeningSource: 'Synthetic ledger' }, 422);
  await s.call('/employees/' + stays + '/rates', s.hr, { ...opening, fundOpeningEmployee: null, fundOpeningCompany: null, fundOpeningSource: 'Synthetic ledger' }, 422);
  await s.call('/employees/' + stays + '/rates', s.hr, { ...opening, fundOpeningAsOf: '2025-12-31', fundOpeningSource: 'Synthetic ledger' });
  const stored = (await s.call('', s.hr)).employees.find((e: any) => e.id === stays).profiles[0].rates;
  assert.deepEqual([stored.fundOpeningAsOf, stored.fundOpeningSource], ['2025-12-31', 'Synthetic ledger']);
});
