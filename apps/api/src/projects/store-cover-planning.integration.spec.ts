import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { storeCoverToday } from '../authorization/store-cover';
import { ProblemDetailsFilter } from '../common/problem-details.filter';
import { materialPlanFixture } from '../inventory/material-plan-test-fixture';
import { PrismaService } from '../prisma/prisma.service';

// Owner decision D16 (#590 R3-4): a covering Storekeeper who holds material planning may draft and submit, no more.
test('Store cover includes material planning up to submission, at the covered site and only while cover lasts', async () => {
  const db = new PrismaService();
  await db.$connect();
  const app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ProblemDetailsFilter());
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()) + '/api/v1';
  try {
    const f = await materialPlanFixture(db);
    type Actor = typeof f.store;
    const send = async (actor: Actor, path: string, body?: unknown) => {
      const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
        headers: { Cookie: 'erp_session=' + actor.session.sessionToken, 'x-csrf-token': actor.session.csrfToken, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, body: await response.json() as any };
    };
    const call = async (actor: Actor, path: string, status: number, body?: unknown) => {
      const result = await send(actor, path, body);
      assert.equal(result.status, status, path + ' ' + JSON.stringify(result.body).slice(0, 400));
      return result.body.data ?? result.body;
    };
    const planning = ['inventory.material_plan.view', 'inventory.material_plan.create', 'inventory.material_plan.submit', 'budget.quantity.view', 'projects.project.view', 'projects.team.view'];
    const setRole = async (actor: Actor, roleCode: string, codes: string[]) => {
      const rows = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      assert.equal(rows.length, codes.length);
      await db.rolePermission.deleteMany({ where: { roleId: actor.role.id } });
      await db.rolePermission.createMany({ data: rows.map((row) => ({ roleId: actor.role.id, permissionId: row.id })) });
      await db.role.update({ where: { id: actor.role.id }, data: { roleCode } });
    };
    // The covering Storekeeper belongs to the other site; the Project Manager belongs to this one.
    const cover = f.outsider, manager = f.foreman;
    await db.projectMember.create({ data: { projectId: f.unassigned.id, employeeId: cover.employee.id, projectRole: 'Storekeeper' } });
    await setRole(cover, 'STOREKEEPER', planning);
    await setRole(manager, 'PROJECT_MANAGER', ['projects.project.view', 'projects.team.view', 'projects.team.store_cover']);

    await call(cover, '/inventory/material-plans', 403, f.input());
    const today = storeCoverToday().toISOString().slice(0, 10);
    const arranged = await call(manager, '/projects/' + f.project.id + '/store-cover', 201, { employeeId: cover.employee.id, endDate: today });
    const made = await call(cover, '/inventory/material-plans', 201, f.input());
    const row = () => db.materialUsagePlan.findUniqueOrThrow({ where: { id: made.id } });
    await call(cover, '/inventory/material-plans/' + made.id + '/submit', 201, { requestKey: randomUUID(), expectedVersion: (await row()).version });
    const revision = () => db.materialUsagePlanRevision.findFirstOrThrow({ where: { planId: made.id } });
    assert.deepEqual([(await revision()).status, (await revision()).submittedByUserId], ['SUBMITTED', cover.user.id]);
    const decision = { requestKey: randomUUID(), expectedVersion: (await row()).version, decision: 'APPROVE', comment: 'Not allowed' };
    await call(cover, '/inventory/material-plans/' + made.id + '/decision', 403, decision);
    await call(cover, '/inventory/material-plans/' + made.id + '/revisions', 403, { ...f.input(), expectedVersion: decision.expectedVersion });
    // No planning at any other site the person was not given.
    await call(cover, '/inventory/material-plans', 403, { ...f.input(), projectId: (await db.project.create({ data: { companyId: f.company.id, customerId: f.project.customerId, projectCode: 'THIRD', projectName: 'Third site', contractValue: '0', plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2027-01-01') } })).id });
    // The last day passes: nothing more, and what was submitted stays as it was.
    await db.projectMember.update({ where: { id: arranged.id }, data: { startDate: new Date(Date.parse(today) - 2 * 86_400_000), endDate: new Date(Date.parse(today) - 86_400_000) } });
    await call(cover, '/inventory/material-plans', 403, f.input('1.0000', 'PACKAGE-B'));
    assert.equal(await db.materialUsagePlan.count({ where: { companyId: f.company.id } }), 1);
    assert.equal((await revision()).status, 'SUBMITTED');
    console.log('STORE_COVER_PLANNING_NATIVE_PASS');
  } finally {
    await app.close();
    await db.$disconnect();
  }
});
