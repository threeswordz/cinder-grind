import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { currentMembershipWhere, membershipHasEnded } from '../authorization/project-membership';
import { storeCoverToday } from '../authorization/store-cover';
import { ProblemDetailsFilter } from '../common/problem-details.filter';
import { hrFacts, hrFixture } from '../hr/hr-test-fixture';
import { PrismaService } from '../prisma/prisma.service';

const DAY = 86_400_000;
const text = (value: Date) => value.toISOString().slice(0, 10);

test('the last day still counts and changes over at midnight in Thailand', () => {
  const last = new Date('2026-12-26T00:00:00.000Z');
  assert.equal(membershipHasEnded(last, storeCoverToday(new Date('2026-12-26T16:59:59Z'))), false);
  assert.equal(membershipHasEnded(last, storeCoverToday(new Date('2026-12-26T17:00:00Z'))), true);
  assert.equal(membershipHasEnded(null), false);
  assert.deepEqual(currentMembershipWhere(last), { isActive: true, OR: [{ endDate: null }, { endDate: { gte: last } }] });
});

test('Project Team access ends after its last day', async (t) => {
  const savedKeys = process.env.HR_PRIVATE_KEYS, savedActive = process.env.HR_PRIVATE_ACTIVE_KEY_ID;
  process.env.HR_PRIVATE_KEYS = JSON.stringify({ test1: randomBytes(32).toString('base64') });
  process.env.HR_PRIVATE_ACTIVE_KEY_ID = 'test1';
  const db = new PrismaService();
  await db.$connect();
  const app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ProblemDetailsFilter());
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()) + '/api/v1';
  try {
    const f = await hrFixture(db);
    const { pm, store, foreman, hr } = f.actors;
    type Actor = typeof store;
    const call = async (status: number, who: Actor, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetch(base + path, {
        method,
        headers: {
          Cookie: 'erp_session=' + who.session.sessionToken, 'x-csrf-token': who.session.csrfToken,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const result = await response.json() as { data?: any };
      assert.equal(response.status, status, path + ' ' + JSON.stringify(result));
      return result.data;
    };
    const grant = async (who: Actor, ...codes: string[]) => {
      for (const permissionCode of codes) {
        const permission = await db.permission.findUniqueOrThrow({ where: { permissionCode } });
        await db.rolePermission.create({ data: { roleId: who.role.id, permissionId: permission.id } });
      }
    };
    await grant(pm, 'projects.project.view', 'projects.team.view', 'projects.team.manage');
    await grant(store, 'projects.project.view', 'projects.team.view', 'inventory.stock_count.view',
      'hr.attendance.site.view', 'hr.attendance.site.manage');
    await grant(foreman, 'projects.project.view', 'inventory.material_request.view');

    const today = storeCoverToday(), yesterday = new Date(today.getTime() - DAY);
    const site = '/projects/' + f.project.id, team = site + '/members';
    const member = (who: Actor) => db.projectMember.findFirstOrThrow({ where: { projectId: f.project.id, employeeId: who.employee!.id } });
    const storeRow = await member(store);
    const setLastDay = (endDate: string | null) => call(200, pm, team + '/' + storeRow.id, { endDate }, 'PATCH');
    const sees = async (status: number) => {
      await call(status, store, site);
      await call(status, store, team);
      await call(status, store, '/inventory/projects/' + f.project.id + '/stock-counts');
    };
    // The same person also works on a second Project without an end date.
    await db.projectMember.create({ data: { projectId: f.unassigned.id, employeeId: store.employee!.id, projectRole: 'Second site' } });
    const listed = async () => ((await call(200, store, '/projects')) as { id: string }[]).map((row) => row.id).sort();
    const both = [f.project.id, f.unassigned.id].sort();

    await t.test('the last day itself still gives access', async () => {
      await setLastDay(text(today));
      await sees(200);
      assert.deepEqual(await listed(), both);
      const row = ((await call(200, pm, team)) as { id: string; accessEnded: boolean }[]).find((item) => item.id === storeRow.id);
      assert.equal(row?.accessEnded, false);
    });
    await t.test('the next day that Project closes, also for several requests at once, and the other stays open', async () => {
      await setLastDay(text(yesterday));
      await Promise.all(Array.from({ length: 6 }, () => call(403, store, site)));
      await sees(403);
      assert.deepEqual(await listed(), [f.unassigned.id]);
      await call(200, store, '/projects/' + f.unassigned.id);
      const row = ((await call(200, pm, team)) as { id: string; accessEnded: boolean; isActive: boolean }[]).find((item) => item.id === storeRow.id);
      assert.equal(row?.accessEnded, true);
      assert.equal(row?.isActive, true, 'the date alone decides; no request changes the row');
    });
    await t.test('the change is in the history, and only a team manager on the Project can make it', async () => {
      const entries = await db.auditLog.findMany({ where: { entityType: 'PROJECT_MEMBER', entityId: storeRow.id, action: 'UPDATE' }, orderBy: { occurredAt: 'desc' } });
      assert.equal(entries.length, 2);
      assert.equal(entries[0]!.actorUserId, pm.user.id);
      assert.match(JSON.stringify(entries[0]!.newValues), new RegExp(text(yesterday)));
      await call(403, store, '/projects/' + f.unassigned.id + '/members', { employeeId: f.legacy.id, projectRole: 'Not allowed' });
      await call(403, foreman, team + '/' + storeRow.id, { endDate: null }, 'PATCH');
    });
    await t.test('someone whose access has ended is no longer offered for new site records', async () => {
      const people = async () => ((await call(200, foreman, '/inventory/material-requests/choices?kind=employees&projectId=' + f.project.id)) as { items: { id: string }[] }).items.map((row) => row.id);
      assert.equal((await people()).includes(store.employee!.id), false);
      assert.equal((await people()).includes(foreman.employee!.id), true);
      await setLastDay(null);
      assert.equal((await people()).includes(store.employee!.id), true);
    });
    await t.test('clearing or moving the date gives access back', async () => {
      await sees(200);
      await setLastDay(text(yesterday));
      await sees(403);
      await setLastDay(text(new Date(today.getTime() + DAY)));
      await sees(200);
    });
    await t.test('another active role on the same Project keeps access', async () => {
      await setLastDay(text(yesterday));
      const second = await call(201, pm, team, { employeeId: store.employee!.id, projectRole: 'Second role' }) as { id: string };
      await sees(200);
      await call(200, pm, team + '/' + second.id, { isActive: false }, 'PATCH');
      await sees(403);
    });
    await t.test('access to all Projects is not limited by an end date', async () => {
      await grant(store, 'projects.access_all');
      await call(200, store, site);
      await db.rolePermission.deleteMany({ where: { roleId: store.role.id, permission: { permissionCode: 'projects.access_all' } } });
      await call(403, store, site);
    });
    await t.test('attendance for the final days can still be entered after the last day', async () => {
      await setLastDay(null);
      await call(201, hr, '/hr/companies/' + f.company.id + '/employees/' + f.legacy.id + '/employment',
        { requestId: randomUUID(), expectedVersion: 0, facts: hrFacts({ projectId: f.project.id }) });
      await call(200, pm, team + '/' + f.legacyMember.id, { endDate: '2026-11-20' }, 'PATCH');
      const save = (status: number, workDate: string) => call(status, store, '/hr/projects/' + f.project.id + '/attendance/2026-11-16', {
        requestId: randomUUID(), expectedVersion: 0, action: 'CREATE',
        lines: [{ employeeId: f.legacy.id, workDate, startMinute: 480, endMinute: 720, workType: 'Site work' }],
      });
      await save(404, '2026-11-21');
      await save(201, '2026-11-20');
    });
  } finally {
    await app.close();
    await db.$disconnect();
    if (savedKeys === undefined) delete process.env.HR_PRIVATE_KEYS; else process.env.HR_PRIVATE_KEYS = savedKeys;
    if (savedActive === undefined) delete process.env.HR_PRIVATE_ACTIVE_KEY_ID; else process.env.HR_PRIVATE_ACTIVE_KEY_ID = savedActive;
  }
});
