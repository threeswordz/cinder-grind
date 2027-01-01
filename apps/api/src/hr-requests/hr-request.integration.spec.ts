import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { PrismaService } from '../prisma/prisma.service';
import { routes } from './hr-request-contract';

test('leave and overtime follow the confirmed approval routes', async () => {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  try {
    const base = await app.getUrl(), db = app.get(PrismaService), sessions = app.get(SessionService), tag = randomUUID().slice(0, 8).toUpperCase();
    const company = await db.company.create({ data: { companyCode: 'REQ' + tag, companyName: 'Synthetic request company' } }), companyId = company.id;
    // Other tests may share this database, so compare rather than expect none. The release contract proves the upgrade grants nothing.
    const othersHolding = () => db.rolePermission.count({ where: { permission: { permissionCode: { startsWith: 'hr.request.' } }, role: { companyId: { not: company.id } } } }), heldBefore = await othersHolding();
    const customer = await db.customer.create({ data: { companyId, customerCode: 'C' + tag, customerName: 'Synthetic client' } });
    const project = (code: string) => db.project.create({ data: { companyId, customerId: customer.id, projectCode: code + tag, projectName: 'Synthetic ' + code, contractValue: '1.00', plannedStartDate: new Date('2025-01-01'), plannedCompletionDate: new Date('2027-01-01') } });
    const site = await project('S1'), elsewhere = await project('S2');
    const person = async (label: string, siteKind: string | null, rights: string[] | null, project: string | null = null) => {
      const employee = await db.employee.create({ data: { companyId, employeeCode: label, employeeName: label } });
      if (project) await db.projectMember.create({ data: { projectId: project, employeeId: employee.id, projectRole: 'Synthetic' } });
      const user = await db.user.create({ data: { companyId, employeeId: employee.id, email: label + tag + '@example.invalid', displayName: label, passwordHash: 'synthetic-not-a-login' } });
      const role = await db.role.create({ data: { companyId, roleCode: 'SYN_' + label, roleName: label } });
      const wanted = (rights ?? []).map(x => 'hr.request.' + x), permissions = await db.permission.findMany({ where: { permissionCode: { in: wanted } } });
      assert.equal(permissions.length, wanted.length);
      await db.rolePermission.createMany({ data: permissions.map(p => ({ roleId: role.id, permissionId: p.id })) });
      await db.userRole.create({ data: { companyId, userId: user.id, roleId: role.id } });
      if (siteKind) await db.$transaction(async tx => {
        const row = await tx.hrEmployment.create({ data: { companyId, employeeId: employee.id } });
        await tx.hrEmploymentRevision.create({ data: { companyId, employmentId: row.id, version: 1, payBasis: 'MONTHLY', employmentForm: 'PERMANENT', siteKind, startDate: new Date('2025-01-01'), ciphertext: '{}', actorUserId: user.id } });
        await tx.hrEmployment.update({ where: { id: row.id }, data: { currentVersion: 1 } });
      });
      return { id: employee.id, user, role, issued: await sessions.create(user) };
    };
    const store = await person('STORE', 'SITE', ['view', 'store', 'self'], site.id), foreman = await person('FOREMAN', 'SITE', ['view', 'self', 'foreman'], site.id), pm = await person('PM', 'SITE', ['view', 'self', 'pm'], site.id);
    const hr = await person('HR', 'OFFICE', ['view', 'self', 'hr']), manager = await person('MANAGER', 'OFFICE', ['view', 'self', 'manager']), finance = await person('FINANCE', 'OFFICE', ['view', 'manager_leave']), office = await person('OFFICE', 'OFFICE', ['view', 'self']);
    const worker = await person('WORKER', 'SITE', null, site.id), away = await person('AWAY', 'SITE', ['view', 'foreman', 'store'], elsewhere.id), plain = await person('PLAIN', 'OFFICE', []);
    type Actor = typeof store;
    const call = async (path: string, who: Actor | null, body?: unknown, status = body === undefined ? 200 : 201) => {
      const response = await fetch(base + '/hr/requests' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...(who ? { cookie: 'erp_session=' + who.issued.sessionToken, 'x-csrf-token': who.issued.csrfToken } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json() as any;
      assert.equal(response.status, status, path + ' ' + JSON.stringify(result).slice(0, 400));
      return result.data ?? result;
    };
    const leave = (employeeId: string, projectId: string | null, date: string, extra = {}) => ({ requestKey: randomUUID(), requestId: null, expectedVersion: 0, operation: 'REQUEST', employeeId, projectId, kind: 'LEAVE', leaveType: 'ANNUAL', reason: 'Synthetic', days: [{ workDate: date, leavePortion: 'FULL_DAY' }], ...extra });
    const overtime = (employeeId: string, projectId: string | null, date: string) => leave(employeeId, projectId, date, { kind: 'OVERTIME', leaveType: null, days: [{ workDate: date, requestedOvertimeMinutes: 90 }] });
    const decide = (id: string, who: Actor, step: number, action = 'APPROVE', extra = {}, status?: number) => call('/' + id + '/decision', who, { requestKey: randomUUID(), expectedVersion: 1, step, action, ...(action === 'APPROVE' ? {} : { reason: 'Synthetic reason' }), ...extra }, status);
    const seen = async (who: Actor, id: string) => (await call('', who)).items.find((item: any) => item.id === id);

    await call('', null, undefined, 401);
    await call('', plain, undefined, 403);
    assert.equal((await call('', store, leave(worker.id, site.id, '2026-01-05'), 422)).code, 'HR_REQUEST_ROUTE_NOT_READY');
    const roleOf = { FOREMAN: foreman, PM: pm, HR: hr, BEN: manager, FINANCE: finance, STORE: store, SELF: office } as const;
    for (const [workflowCode, route] of Object.entries(routes)) await db.approvalWorkflow.create({ data: { companyId, workflowCode, workflowName: 'Synthetic', entityType: 'HR_WORK_REQUEST_REVISION',
      steps: { create: route.checkers.map((checker, i) => ({ stepNo: i + 1, stepName: checker, stepRoles: { create: { roleId: roleOf[checker].role.id } } })) } } });

    // Who may raise what is offered and enforced from the same facts.
    const offered = async (who: Actor) => (await call('', who)).people.map((p: any) => p.employeeCode + ':' + p.options.map((o: any) => o.kind[0]).join(''));
    assert.deepEqual([await offered(store), await offered(foreman), await offered(pm), await offered(office), await offered(manager)], [['STORE:LO', 'WORKER:L'], ['FOREMAN:LO'], ['PM:LO', 'WORKER:O'], ['OFFICE:LO'], ['MANAGER:L']]);
    for (const [who, body] of [[foreman, leave(worker.id, site.id, '2026-01-05')], [store, leave(foreman.id, site.id, '2026-01-05')], [store, overtime(worker.id, site.id, '2026-01-05')], [away, leave(worker.id, site.id, '2026-01-05')], [office, leave(hr.id, null, '2026-01-05')], [pm, leave(pm.id, elsewhere.id, '2026-01-05')]] as const) await call('', who, body, 403);
    await call('', store, leave(worker.id, site.id, '2024-12-31'), 409);

    // Site worker: store, foreman, HR. HR needs the Company grant; order and identity are enforced.
    const first = leave(worker.id, site.id, '2026-01-05'), sent = await call('', store, first);
    assert.deepEqual(await call('', store, first), sent);
    await call('', store, { ...first, reason: 'Different' }, 409);
    assert.equal((await call('', store, leave(worker.id, site.id, '2026-01-05', { leaveType: 'SICK' }), 409)).code, 'HR_REQUEST_OVERLAP');
    await decide(sent.id, hr, 2, 'APPROVE', {}, 404);
    await db.hrCompanyAccess.create({ data: { companyId, userId: hr.user.id, category: 'employment', reasonCode: 'OWNER_APPROVED_SCOPE', updatedByUserId: manager.user.id } });
    await decide(sent.id, hr, 2, 'APPROVE', {}, 409);
    await decide(sent.id, away, 1, 'APPROVE', {}, 404);
    await decide(sent.id, store, 1, 'APPROVE', {}, 404);
    assert.deepEqual([(await seen(foreman, sent.id)).canDecide, (await seen(hr, sent.id)).canDecide, (await seen(store, sent.id)).canDecide, await seen(away, sent.id), await seen(pm, sent.id), await seen(office, sent.id)], [true, false, false, undefined, undefined, undefined]);
    await decide(sent.id, foreman, 1);
    await decide(sent.id, foreman, 1);
    await decide(sent.id, foreman, 1, 'REJECT', {}, 409);
    await decide(sent.id, hr, 2);
    assert.deepEqual([(await seen(store, sent.id)).state, (await seen(store, sent.id)).can], ['APPROVED', ['CORRECTION', 'CANCELLATION']]);

    // A returned change is corrected; the approved version applies until the change is approved; then cancel all of it.
    const next = (version: number, operation: string, date: string) => leave(worker.id, site.id, date, { requestId: sent.id, expectedVersion: version, operation });
    await call('', store, next(1, 'CORRECTION', '2026-01-06'));
    await decide(sent.id, foreman, 1, 'RETURN', { expectedVersion: 2 });
    assert.deepEqual([(await seen(store, sent.id)).can, (await seen(store, sent.id)).approvedVersion], [['RESUBMISSION'], 1]);
    await call('', store, next(2, 'CORRECTION', '2026-01-07'), 409);
    const again = next(2, 'RESUBMISSION', '2026-01-07');
    await call('', store, again); await call('', store, again);
    await decide(sent.id, foreman, 1, 'APPROVE', { expectedVersion: 3 }); await decide(sent.id, hr, 2, 'APPROVE', { expectedVersion: 3 });
    assert.equal((await call('', store, next(3, 'CANCELLATION', '2026-01-08'), 409)).code, 'HR_REQUEST_CANCEL_FACTS');
    await call('', store, next(3, 'CANCELLATION', '2026-01-07'));
    await decide(sent.id, foreman, 1, 'APPROVE', { expectedVersion: 4 }); await decide(sent.id, hr, 2, 'APPROVE', { expectedVersion: 4 });
    assert.deepEqual([(await seen(store, sent.id)).approvedVersion, (await seen(store, sent.id)).can], [null, []]);
    await call('', store, leave(worker.id, site.id, '2026-01-07'));

    // Foreman: self, PM, HR, manager. Office: self, HR, manager. Overtime: PM or self, HR, manager.
    const own = await call('', foreman, leave(foreman.id, site.id, '2026-01-09'));
    await decide(own.id, pm, 1); await decide(own.id, hr, 2); await decide(own.id, manager, 3);
    const extra = await call('', pm, overtime(worker.id, site.id, '2026-01-09'));
    await decide(extra.id, hr, 1); await decide(extra.id, manager, 2);
    const desk = await call('', office, leave(office.id, null, '2026-01-09'));
    await decide(desk.id, hr, 1); await decide(desk.id, manager, 2, 'REJECT');
    assert.deepEqual([(await seen(foreman, own.id)).state, (await seen(pm, extra.id)).state, (await seen(office, desk.id)).state], ['APPROVED', 'APPROVED', 'REJECTED']);
    // Owner decision D19: a Foreman and a Storekeeper send their own overtime: the Project Manager, HR, then the General Manager.
    for (const person of [foreman, store]) await call('', pm, overtime(person.id, site.id, '2026-01-13'), 403);
    const late = overtime(foreman.id, site.id, '2026-01-13'), own2 = await call('', foreman, late);
    assert.deepEqual(await call('', foreman, late), own2);
    await decide(own2.id, foreman, 1, 'APPROVE', {}, 404);
    await decide(own2.id, hr, 2, 'APPROVE', {}, 409);
    await decide(own2.id, away, 1, 'APPROVE', {}, 404);
    // A Project Manager whose assignment has ended decides nothing there.
    const pmAt = { employeeId: pm.id, projectId: site.id };
    await db.projectMember.updateMany({ where: pmAt, data: { endDate: new Date('2026-01-31') } });
    await decide(own2.id, pm, 1, 'APPROVE', {}, 404);
    await db.projectMember.updateMany({ where: pmAt, data: { endDate: null } });
    await decide(own2.id, pm, 1); await decide(own2.id, pm, 1); await decide(own2.id, hr, 2); await decide(own2.id, manager, 3);
    const stock = await call('', store, overtime(store.id, site.id, '2026-01-13'));
    await decide(stock.id, pm, 1); await decide(stock.id, hr, 2); await decide(stock.id, manager, 3);
    assert.deepEqual([(await seen(foreman, own2.id)).state, (await seen(store, stock.id)).state, await seen(store, own2.id), await seen(office, stock.id)], ['APPROVED', 'APPROVED', undefined, undefined]);
    // Someone whose assignment has ended raises nothing there.
    await db.projectMember.updateMany({ where: { employeeId: foreman.id, projectId: site.id }, data: { endDate: new Date('2026-01-31') } });
    await call('', foreman, overtime(foreman.id, site.id, '2026-01-20'), 403);
    await db.projectMember.updateMany({ where: { employeeId: foreman.id, projectId: site.id }, data: { endDate: null } });
    // Overtime the Project Manager raised before the person led a site stays correctable on its own route.
    const before = await call('', pm, overtime(worker.id, site.id, '2026-03-10'));
    await decide(before.id, hr, 1); await decide(before.id, manager, 2);
    const workerUser = await db.user.findFirstOrThrow({ where: { employeeId: worker.id }, select: { userRoles: { select: { roleId: true } } } });
    const granted = await db.permission.findMany({ where: { permissionCode: { in: ['hr.request.view', 'hr.request.self', 'hr.request.foreman'] } } });
    await db.rolePermission.createMany({ data: granted.map(p => ({ roleId: workerUser.userRoles[0]!.roleId, permissionId: p.id })) });
    await call('', pm, leave(worker.id, site.id, '2026-03-10', { kind: 'OVERTIME', leaveType: null, days: [{ workDate: '2026-03-10', requestedOvertimeMinutes: 60 }], requestId: before.id, expectedVersion: 1, operation: 'CORRECTION' }));
    await decide(before.id, hr, 1, 'APPROVE', { expectedVersion: 2 }); await decide(before.id, manager, 2, 'APPROVE', { expectedVersion: 2 });
    await call('', pm, overtime(worker.id, site.id, '2026-03-11'), 403);
    await db.rolePermission.deleteMany({ where: { roleId: workerUser.userRoles[0]!.roleId } });
    // HR's own requests go to the manager alone; a site leader above foreman sends leave to HR, then the manager.
    const hrOwn = await call('', hr, leave(hr.id, null, '2026-01-09')), hrLate = await call('', hr, overtime(hr.id, null, '2026-01-12'));
    await decide(hrOwn.id, hr, 1, 'APPROVE', {}, 404);
    assert.deepEqual([(await seen(hr, hrOwn.id)).canDecide, (await seen(manager, hrOwn.id)).canDecide], [false, true]);
    await decide(hrOwn.id, manager, 1); await decide(hrLate.id, manager, 1);
    const lead = await call('', pm, leave(pm.id, site.id, '2026-01-09'));
    await decide(lead.id, pm, 1, 'APPROVE', {}, 404); await decide(lead.id, manager, 2, 'APPROVE', {}, 409); await decide(lead.id, hr, 1); await decide(lead.id, manager, 2);
    assert.deepEqual([(await seen(hr, hrOwn.id)).state, (await seen(hr, hrLate.id)).state, (await seen(pm, lead.id)).state], ['APPROVED', 'APPROVED', 'APPROVED']);
    const leadLate = await call('', pm, overtime(pm.id, site.id, '2026-01-13'));
    await decide(leadLate.id, hr, 1); await decide(leadLate.id, manager, 2);
    // The manager's own leave goes to the finance approver alone, who sees only those requests.
    const top = await call('', manager, leave(manager.id, null, '2026-01-14'));
    assert.deepEqual([(await call('', finance)).items.map((x: any) => x.id), (await seen(finance, top.id)).canDecide, (await seen(hr, top.id)).canDecide], [[top.id], true, false]);
    await decide(top.id, manager, 1, 'APPROVE', {}, 404); await decide(top.id, hr, 1, 'APPROVE', {}, 404); await decide(top.id, finance, 1);
    assert.deepEqual([(await seen(pm, leadLate.id)).state, (await seen(manager, top.id)).state], ['APPROVED', 'APPROVED']);
    assert.equal((await call('', manager, overtime(manager.id, null, '2026-01-15'), 403)).code, 'HR_REQUEST_ROUTE_UNDECIDED');

    // Reading follows the route and the Project a person holds today, not who once touched the request.
    const ids = async (who: Actor) => ((await call('', who)).items.map((x: any) => x.id) as string[]).sort(), managerSees = await ids(manager);
    assert.deepEqual([sent.id, own.id, extra.id].map(id => managerSees.includes(id)), [false, true, true]);
    const membership = (employeeId: string | { in: string[] }, endDate: Date | null) => db.projectMember.updateMany({ where: { projectId: site.id, employeeId }, data: { endDate } });
    await membership(worker.id, new Date('2026-01-31'));
    assert.deepEqual((await call('', store)).people.find((p: any) => p.id === worker.id).options.map((o: any) => o.projectName.slice(-15)), [' (\u2192 2026-01-31)']);
    await membership({ in: [store.id, foreman.id, pm.id] }, new Date('2026-01-31'));
    assert.deepEqual([await ids(store), await ids(foreman), await ids(pm)], [[stock.id], [own.id, own2.id].sort(), [lead.id, leadLate.id].sort()]);
    await membership({ in: [worker.id, store.id, foreman.id, pm.id] }, null);

    // Balances: own for everyone, all for HR only. Two half-days each count; waiting and rejected leave is not deducted.
    const balances = async (who: Actor, year = 2026) => (await call('/balances?year=' + year, who)).people as any[], left = (row: any) => row.balances?.map((b: any) => [b.kind, b.halfDays, b.usedHalfDays, b.remainingHalfDays]);
    assert.deepEqual([(await balances(foreman)).map(p => p.employeeCode), (await balances(manager)).map(p => p.employeeCode)], [['FOREMAN'], ['MANAGER']]);
    assert.deepEqual(left((await balances(foreman))[0]), [['ANNUAL', 12, 2, 10], ['PERSONAL', 6, 0, 6]]);
    const all = await balances(hr), rowOf = (code: string) => all.find(p => p.employeeCode === code);
    assert.equal(all.length, 10);
    assert.deepEqual([left(rowOf('OFFICE'))[0], rowOf('WORKER').waiting, left(rowOf('WORKER'))[0]], [['ANNUAL', 12, 0, 12], 1, ['ANNUAL', 12, 0, 12]]);
    assert.deepEqual([(await balances(foreman, 2024))[0].status, (await balances(foreman, 2024))[0].balances], ['HELD', null]);
    await call('/balances?year=26', hr, undefined, 422); await call('/balances?year=2026', plain, undefined, 403); await call('/balances?year=2026', null, undefined, 401);

    // Monthly report: HR sees everyone with leave; site roles see their own sites only, without leave; others are refused.
    const sheet = (projectId: string, state: string, periodStart: string, rows: [string, string, number, number][]) => db.$transaction(async tx => {
      const batch = await tx.hrAttendanceBatch.create({ data: { companyId, projectId, scopeKey: projectId, periodStart: new Date(periodStart) } });
      // A site sheet starts as a draft; submitting keeps the same lines.
      for (const [index, step] of (state === 'DRAFT' ? ['DRAFT'] : ['DRAFT', 'SUBMITTED']).entries()) {
      const version = index + 1, revision = await tx.hrAttendanceRevision.create({ data: { companyId, batchId: batch.id, version, state: step, action: index ? 'SUBMIT' : 'CREATE', actorUserId: hr.user.id } });
      for (const [employeeId, date, startMinute, endMinute] of rows) await tx.hrAttendanceLine.create({ data: { companyId, revisionId: revision.id, employeeId, workDate: new Date(date), startMinute, endMinute, workType: 'Synthetic', employmentRevisionId: (await tx.hrEmploymentRevision.findFirstOrThrow({ where: { employment: { employeeId } } })).id } });
      await tx.hrAttendanceBatch.update({ where: { id: batch.id }, data: { currentVersion: version } });
      }
    });
    await sheet(site.id, 'SUBMITTED', '2026-01-01', [[worker.id, '2026-01-05', 480, 720], [worker.id, '2026-01-05', 780, 1020], [worker.id, '2026-01-06', 480, 720]]); await sheet(site.id, 'DRAFT', '2026-01-16', [[worker.id, '2026-01-20', 480, 720]]); await sheet(elsewhere.id, 'SUBMITTED', '2026-01-01', [[away.id, '2026-01-05', 480, 600]]);
    const report = async (who: Actor, month = '2026-01') => call('/report?month=' + month, who), line = (r: any, code: string) => { const x = r.rows.find((p: any) => p.employeeCode === code); return x && [x.days, x.minutes, x.overtimeMinutes, x.leave]; };
    const whole = await report(hr); assert.equal(whole.rows.length, 10); assert.deepEqual([whole.wholeCompany, whole.sheetsWaiting, line(whole, 'WORKER'), line(whole, 'AWAY'), line(whole, 'HR'), line(whole, 'OFFICE')], [true, 1, [2, 720, 90, {}], [1, 120, 0, {}], [0, 0, 90, { ANNUAL: 1 }], [0, 0, 0, {}]]);
    const mine = await report(foreman); assert.deepEqual([mine.wholeCompany, mine.rows.map((r: any) => r.employeeCode), line(mine, 'WORKER'), mine.sheetsWaiting], [false, ['WORKER'], [2, 720, 90, null], 1]); assert.ok(!JSON.stringify(mine).includes('S2' + tag));
    assert.deepEqual((await report(away)).rows.map((r: any) => r.employeeCode), ['AWAY']); assert.equal((await report(hr, '2024-06')).rows.length, 0);
    await call('/report?month=2026-01', office, undefined, 403); await call('/report?month=2026-01', plain, undefined, 403); await call('/report?month=2026-13', hr, undefined, 422); await call('/report?month=2026-01', null, undefined, 401);

    // Two overlapping requests sent together: only one is kept.
    const rivals = await Promise.all([0, 1].map(() => fetch(base + '/hr/requests', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'erp_session=' + office.issued.sessionToken, 'x-csrf-token': office.issued.csrfToken }, body: JSON.stringify(leave(office.id, null, '2026-02-02')) })));
    assert.equal(rivals.filter(r => r.status === 201).length, 1);
    assert.equal(await othersHolding(), heldBefore);
    console.log('HR_REQUEST_NATIVE_PASS');
  } finally { await app.close(); }
});
