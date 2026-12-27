import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUserContext } from '../auth/auth.types';
import { AuthorizationService } from '../authorization/authorization.service';
import { ProjectScopeService } from '../authorization/project-scope.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { EquipmentCustodyService } from './equipment-custody.service';
import { EquipmentService } from './equipment.service';

const day = (value: string) => new Date(value + 'T00:00:00.000Z');
const issuedOn = day('2026-11-01');
// 00:30 on 25 November in Thailand, still 24 November in UTC.
const at = new Date('2026-11-24T17:30:00.000Z');

test('PM15 tools not yet returned: every site in scope, nothing outside it, oldest due first', async () => {
  const db = new PrismaService();
  await db.$connect();
  try {
    const suffix = randomUUID().slice(0, 8);
    const company = async (code: string) => {
      const row = await db.company.create({ data: { companyCode: code + suffix, companyName: code } });
      const customer = await db.customer.create({ data: { companyId: row.id, customerCode: code + suffix, customerName: code } });
      const project = (name: string) => db.project.create({ data: { companyId: row.id, customerId: customer.id,
        projectCode: name + '-' + suffix, projectName: name, contractValue: '1000',
        plannedStartDate: day('2026-10-01'), plannedCompletionDate: day('2026-12-31') } });
      const role = await db.role.create({ data: { companyId: row.id, roleCode: 'STOREKEEPER', roleName: 'Store' } });
      for (const permissionCode of ['equipment.custody.view', 'equipment.custody.manage']) {
        const permission = await db.permission.findUniqueOrThrow({ where: { permissionCode } });
        await db.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
      }
      const person = async (name: string) => {
        const employee = await db.employee.create({ data: { companyId: row.id, employeeCode: name + suffix, employeeName: name } });
        const user = await db.user.create({ data: { companyId: row.id, employeeId: employee.id, displayName: name,
          email: name.toLowerCase() + code.toLowerCase() + suffix + '@example.test', passwordHash: 'x' } });
        await db.userRole.create({ data: { companyId: row.id, userId: user.id, roleId: role.id } });
        const session = await db.userSession.create({ data: { userId: user.id, tokenHash: randomUUID(),
          csrfTokenHash: '0'.repeat(64), expiresAt: new Date(Date.now() + 3_600_000) } });
        const auth: AuthenticatedUserContext = { sessionId: session.id, companyId: row.id, userId: user.id,
          email: user.email, displayName: name, roleCodes: ['STOREKEEPER'], csrfTokenHash: '0'.repeat(64),
          permissions: ['equipment.custody.view', 'equipment.custody.manage'] };
        return { employee, auth };
      };
      return { row, project, person };
    };
    const home = await company('HOME'), other = await company('ELSE');
    const [a, b, hidden, closed] = await Promise.all(['A', 'B', 'HIDDEN', 'CLOSED'].map(home.project));
    const foreign = await other.project('FOREIGN');
    assert.ok(a && b && hidden && closed);
    const pm = await home.person('Pm'), all = await home.person('All'), stranger = await other.person('Stranger');
    const join = (projectId: string, employeeId: string) =>
      db.projectMember.create({ data: { projectId, employeeId, projectRole: 'site' } });
    for (const project of [a, b, closed]) await join(project.id, pm.employee.id);
    for (const project of [a, b, hidden, closed]) await join(project.id, all.employee.id);
    await join(foreign.id, stranger.employee.id);

    const access = new ProjectAccessService(db, new ProjectScopeService(new AuthorizationService()));
    const audit = new AuditService(db);
    const equipment = new EquipmentService(db, access, audit);
    const custody = new EquipmentCustodyService(db, access, audit);
    let next = parseInt(suffix.slice(0, 4), 16);
    const makeTool = async (who: typeof all, projectId: string) => {
      const type = await db.equipmentType.findFirst({ where: { companyId: who.auth.companyId } }) ??
        await equipment.createType({ auth: who.auth }, { equipmentTypeCode: 'T' + suffix, equipmentTypeName: 'Tool' });
      next += 1;
      const tool = await equipment.createEquipment({ auth: who.auth }, { equipmentTypeId: type.id,
        equipmentCode: 'CG' + String(next).padStart(5, '0'), equipmentName: 'Drill', operationalStatus: 'AVAILABLE' });
      await equipment.assign({ auth: who.auth }, tool.id, { projectId, assignedFrom: issuedOn });
      return tool;
    };
    const lend = async (who: typeof all, projectId: string, dueOn: string) => {
      const tool = await makeTool(who, projectId);
      const loan = await custody.checkout({ auth: who.auth }, { equipmentId: tool.id, projectId,
        borrowerEmployeeId: who.employee.id, siteLabel: 'Block', issuedOn, dueOn: day(dueOn), conditionOut: 'Good' });
      return { id: loan.id, equipmentId: tool.id, code: tool.equipmentCode };
    };

    const today = await lend(all, a.id, '2026-11-25');
    const late = await lend(all, b.id, '2026-11-24');
    const oldest = await lend(all, a.id, '2026-11-05');
    const later = await lend(all, b.id, '2026-11-26');
    const back = await lend(all, a.id, '2026-11-02');
    await custody.returnLoan({ auth: all.auth }, back.id, { returnedOn: day('2026-11-03'), conditionIn: 'Good' });
    const outOfScope = await lend(all, hidden.id, '2026-11-04');
    await lend(all, closed.id, '2026-11-04');
    await db.project.update({ where: { id: closed.id }, data: { isActive: false } });
    await lend(stranger, foreign.id, '2026-11-04');

    const mine = await custody.open(pm.auth, { page: 1 }, at);
    assert.deepEqual(mine.loans.map((row) => row.id), [oldest.id, late.id, today.id, later.id]);
    assert.deepEqual(mine.loans.map((row) => row.daysOverdue), [20, 1, 0, 0]);
    assert.deepEqual(mine.totals, { open: 4, dueToday: 1, overdue: 2 });
    assert.equal(mine.asOfThailandDate, '2026-11-25');
    assert.equal(mine.loans[0]?.borrowerName, 'All');
    assert.equal(mine.loans[0]?.projectCode, a.projectCode);
    // One minute before midnight in Thailand the same tools are a day less late.
    const before = await custody.open(pm.auth, { page: 1 }, new Date('2026-11-24T16:59:00.000Z'));
    assert.deepEqual(before.totals, { open: 4, dueToday: 1, overdue: 1 });

    const overdue = await custody.open(pm.auth, { page: 1, state: 'OVERDUE' }, at);
    assert.deepEqual([overdue.matching, overdue.loans.map((row) => row.id)], [2, [oldest.id, late.id]]);
    assert.deepEqual(overdue.totals, mine.totals);
    const dueToday = await custody.open(pm.auth, { page: 1, state: 'DUE_TODAY' }, at);
    assert.deepEqual([dueToday.matching, dueToday.loans.map((row) => row.id)], [1, [today.id]]);
    const siteB = await custody.open(pm.auth, { page: 1, projectId: b.id }, at);
    assert.deepEqual([siteB.totals.open, siteB.loans.map((row) => row.id)], [2, [late.id, later.id]]);

    await assert.rejects(custody.open(pm.auth, { page: 1, projectId: hidden.id }, at), ForbiddenException);
    await assert.rejects(custody.open(pm.auth, { page: 1, projectId: foreign.id }, at), NotFoundException);
    assert.ok((await custody.open(all.auth, { page: 1 }, at)).loans.some((row) => row.id === outOfScope.id));

    // Leaving a site removes its tools at once; losing the permission removes the list.
    await db.projectMember.updateMany({ where: { projectId: b.id, employeeId: pm.employee.id }, data: { isActive: false } });
    assert.deepEqual((await custody.open(pm.auth, { page: 1 }, at)).loans.map((row) => row.id), [oldest.id, today.id]);
    await db.projectMember.updateMany({ where: { employeeId: pm.employee.id }, data: { isActive: false } });
    assert.deepEqual((await custody.open(pm.auth, { page: 1 }, at)).totals, { open: 0, dueToday: 0, overdue: 0 });
    await db.userSession.update({ where: { id: pm.auth.sessionId }, data: { revokedAt: new Date() } });
    await assert.rejects(custody.open(pm.auth, { page: 1 }, at), ForbiddenException);

    // More tools than one page: none lost, none repeated, totals still complete.
    for (let i = 0; i < 48; i += 1) await lend(all, a.id, '2026-11-20');
    const first = await custody.open(all.auth, { page: 1 }, at), second = await custody.open(all.auth, { page: 2 }, at);
    assert.deepEqual([first.loans.length, second.loans.length, first.totals.open, second.totals.open], [50, 3, 53, 53]);
    assert.equal(new Set([...first.loans, ...second.loans].map((row) => row.id)).size, 53);

    // 101 newer loans, all returned, must not push an unreturned tool off its site's list.
    const busy = await makeTool(all, a.id);
    for (let i = 0; i < 101; i += 1) {
      const loan = await custody.checkout({ auth: all.auth }, { equipmentId: busy.id, projectId: a.id,
        borrowerEmployeeId: all.employee.id, siteLabel: 'Block', issuedOn: day('2026-11-10'),
        dueOn: day('2026-11-10'), conditionOut: 'Good' });
      await custody.returnLoan({ auth: all.auth }, loan.id, { returnedOn: day('2026-11-10'), conditionIn: 'Good' });
    }
    const site = await custody.list(all.auth, a.id);
    assert.equal(site.length, 100);
    assert.ok(site.some((row) => row.id === oldest.id));

    // A tool on a site beyond the first 200 is still listed, choosable and returnable.
    const customer = await db.customer.findFirstOrThrow({ where: { companyId: home.row.id } });
    await db.project.createMany({ data: Array.from({ length: 205 }, (_, i) => ({ companyId: home.row.id, customerId: customer.id,
      projectCode: 'M' + String(i).padStart(3, '0') + '-' + suffix, projectName: 'Many', contractValue: '1000',
      plannedStartDate: day('2026-10-01'), plannedCompletionDate: day('2026-12-31') })) });
    const many = await db.project.findMany({ where: { companyId: home.row.id, projectName: 'Many' }, orderBy: { projectCode: 'asc' } });
    await db.projectMember.createMany({ data: many.map((project) => ({ projectId: project.id, employeeId: all.employee.id, projectRole: 'site' })) });
    const last = many.at(-1)!, far = await lend(all, last.id, '2026-11-01');
    const choices = await custody.projects(all.auth);
    assert.equal(choices.length, 208); assert.ok(choices.some((row) => row.id === last.id));
    assert.ok(!choices.some((row) => [closed.id, foreign.id].includes(row.id)));
    assert.equal((await custody.open(all.auth, { page: 1 }, at)).loans[0]?.id, far.id);
    assert.deepEqual((await custody.list(all.auth, last.id, far.equipmentId)).map((row) => row.id), [far.id]);
    await custody.returnLoan({ auth: all.auth }, far.id, { returnedOn: day('2026-11-02'), conditionIn: 'Good' });
    assert.equal((await custody.open(all.auth, { page: 1, projectId: last.id }, at)).totals.open, 0);
  } finally { await db.$disconnect(); }
});
