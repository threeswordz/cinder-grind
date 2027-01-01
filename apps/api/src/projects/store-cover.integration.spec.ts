import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import {
  STORE_COVER_AUDIT_ENTITY, STORE_COVER_ROLE, storeCoverIneligibility, storeCoverLoss, storeCoverToday,
} from '../authorization/store-cover';
import { ProblemDetailsFilter } from '../common/problem-details.filter';
import { PrismaService } from '../prisma/prisma.service';

const DAY = 86_400_000;
const text = (value: Date) => value.toISOString().slice(0, 10);

test('Store cover rules use the Thai date and refuse wider authority', () => {
  assert.equal(text(storeCoverToday(new Date('2026-12-26T16:59:59Z'))), '2026-12-26');
  assert.equal(text(storeCoverToday(new Date('2026-12-26T17:00:00Z'))), '2026-12-27');
  const person = { roleCodes: ['STOREKEEPER'], permissions: ['inventory.issue.create'], hasHomeSite: true, alreadyOnProject: false };
  assert.equal(storeCoverIneligibility(person), null);
  assert.equal(storeCoverIneligibility({ ...person, roleCodes: ['FOREMAN'] }), 'NOT_STOREKEEPER');
  assert.equal(storeCoverIneligibility({ ...person, hasHomeSite: false }), 'NO_HOME_SITE');
  assert.equal(storeCoverIneligibility({ ...person, alreadyOnProject: true }), 'ALREADY_ON_PROJECT');
  for (const code of ['inventory.issue.approve', 'projects.access_all', 'admin.users.manage', 'projects.team.manage', 'subcontracts.physical.decide',
    'inventory.receipt.reverse', 'inventory.transfer.approve',
    // Nothing outside the six Store duties, whatever its action is called.
    'projects.project.edit', 'projects.project.create', 'site.daily_report.create', 'finance.ap.view', 'budget.cost.full_view',
    'procurement.po.create', 'procurement.pr.approve', 'hr.identity.view', 'some.future.permission',
    // Planning stops at submission (D16), and arranging cover is never part of covering (D15).
    'inventory.material_plan.revise', 'inventory.material_plan.approve', 'inventory.material_plan.overage.review', 'inventory.material_plan.overage.approve',
    'inventory.material_plan.prototype.enable', 'projects.team.store_cover']) {
    assert.equal(storeCoverIneligibility({ ...person, permissions: [...person.permissions, code] }), 'HAS_WIDER_AUTHORITY', code);
  }
  for (const code of ['SITE-CLERK', 'PROJECT_ENGINEER', 'PROJECT_MANAGER', 'SYS_ADMIN']) {
    assert.equal(storeCoverIneligibility({ ...person, roleCodes: ['STOREKEEPER', code] }), 'HAS_WIDER_AUTHORITY', code);
  }
  assert.equal(storeCoverIneligibility({ ...person, roleCodes: ['PROTO_STORE_SITE', 'STOREKEEPER'] }), null);
  assert.equal(storeCoverIneligibility({ ...person, permissions: ['inventory.material_plan.create', 'inventory.material_plan.submit'] }), null);
  // SS16 left these without any effect of their own; Store roles still hold them.
  for (const code of ['inventory.issue.reverse', 'inventory.return.reverse', 'inventory.transfer.reverse']) {
    assert.equal(storeCoverIneligibility({ ...person, permissions: [code] }), null, code);
  }
});

test('a running cover keeps only the authority it was arranged with', () => {
  const agreed = { roleCodes: ['PROTO_STORE_SITE', 'STOREKEEPER'], permissions: ['inventory.issue.create', 'inventory.issue.view'] };
  assert.equal(storeCoverLoss(agreed, agreed), null);
  assert.equal(storeCoverLoss(agreed, { roleCodes: ['STOREKEEPER'], permissions: ['inventory.issue.view'] }), null, 'less is still inside');
  assert.equal(storeCoverLoss(agreed, { ...agreed, permissions: [...agreed.permissions, 'inventory.receipt.create'] }), 'AUTHORITY_ADDED');
  assert.equal(storeCoverLoss(agreed, { ...agreed, roleCodes: [...agreed.roleCodes, 'SITE_CLERK'] }), 'HAS_WIDER_AUTHORITY', 'a role can decide without a permission');
  assert.equal(storeCoverLoss(agreed, { ...agreed, permissions: [...agreed.permissions, 'inventory.issue.approve'] }), 'HAS_WIDER_AUTHORITY');
  assert.equal(storeCoverLoss(agreed, { ...agreed, roleCodes: [...agreed.roleCodes, 'PROJECT_MANAGER'] }), 'HAS_WIDER_AUTHORITY');
  assert.equal(storeCoverLoss(agreed, { ...agreed, roleCodes: ['PROTO_STORE_SITE'] }), 'NOT_STOREKEEPER');
  assert.equal(storeCoverLoss(null, agreed), 'AUTHORITY_UNKNOWN');
});

test('SS18 Store cover gives one site only, ends on time and keeps its history', async (t) => {
  const db = new PrismaService();
  await db.$connect();
  const app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ProblemDetailsFilter());
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()) + '/api/v1';
  try {
    const sessions = new SessionService(db);
    const makeCompany = async () => {
      const s = randomUUID().slice(0, 8);
      const company = await db.company.create({ data: { companyCode: 'SC-' + s, companyName: 'Synthetic cover ' + s } });
      const customer = await db.customer.create({ data: { companyId: company.id, customerCode: 'C-' + s, customerName: 'Synthetic customer' } });
      const status = await db.statusDefinition.create({ data: { companyId: company.id, entityType: 'PROJECT', statusCode: 'A-' + s, statusLabel: 'Active' } });
      const project = (code: string) => db.project.create({ data: {
        companyId: company.id, projectCode: code + '-' + s, projectName: code, customerId: customer.id, statusDefinitionId: status.id,
        contractValue: '1.00', plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2027-12-31'),
      } });
      const role = async (roleCode: string, codes: string[]) => {
        for (const permissionCode of codes) await db.permission.upsert({ where: { permissionCode }, update: {}, create: { permissionCode, moduleCode: 'TEST' } });
        return db.role.create({ data: { companyId: company.id, roleCode, roleName: roleCode, rolePermissions: { create: codes.map((permissionCode) => ({ permission: { connect: { permissionCode } } })) } } });
      };
      const person = async (name: string, roleIds: string[], projectIds: string[]) => {
        const employee = await db.employee.create({ data: { companyId: company.id, employeeCode: name + '-' + s, employeeName: name } });
        const user = await db.user.create({ data: { companyId: company.id, employeeId: employee.id, email: name.toLowerCase() + '-' + s + '@example.invalid', displayName: name, passwordHash: 'not-used' } });
        for (const roleId of roleIds) await db.userRole.create({ data: { companyId: company.id, userId: user.id, roleId } });
        for (const projectId of projectIds) await db.projectMember.create({ data: { projectId, employeeId: employee.id, projectRole: 'Site team' } });
        return { employee, user, session: await sessions.create(user) };
      };
      return { company, project, role, person };
    };
    type Person = { session: { sessionToken: string; csrfToken: string } };
    const call = async (who: Person | undefined, path: string, body?: unknown, options: { csrf?: boolean; method?: string } = {}) => {
      const response = await fetch(base + path, {
        method: options.method ?? (body === undefined ? 'GET' : 'POST'),
        headers: {
          ...(who ? { Cookie: 'erp_session=' + who.session.sessionToken } : {}),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(who && options.csrf !== false ? { 'x-csrf-token': who.session.csrfToken } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const raw = await response.text();
      return { status: response.status, body: raw ? JSON.parse(raw) : null };
    };
    const expect = async (status: number, ...args: Parameters<typeof call>) => {
      const result = await call(...args);
      assert.equal(result.status, status, args[1] + ' ' + JSON.stringify(result.body));
      return result.body;
    };

    const own = await makeCompany();
    const [home, site, other] = [await own.project('HOME'), await own.project('SITE'), await own.project('OTHER')];
    const storeRole = await own.role('STOREKEEPER', ['projects.project.view', 'projects.team.view', 'inventory.stock_count.view']);
    const managerRole = await own.role('PROJECT_MANAGER', ['projects.project.view', 'projects.team.view', 'projects.team.store_cover']);
    const approverRole = await own.role('EXTRA-APPROVER', ['inventory.issue.approve']);
    const adminRole = await own.role('TEAM-ADMIN', ['projects.project.view', 'projects.team.view', 'projects.team.manage', 'projects.access_all']);
    const manager = await own.person('Manager', [managerRole.id], [home.id, site.id]);
    const outsideManager = await own.person('OutsideManager', [managerRole.id], [other.id]);
    const store = await own.person('Store', [storeRole.id], [home.id]);
    const siteStore = await own.person('SiteStore', [storeRole.id], [site.id]);
    const approver = await own.person('Approver', [storeRole.id, approverRole.id], [home.id]);
    const editorRole = await own.role('SITE-CLERK-EDIT', ['projects.project.view', 'projects.project.edit']);
    const editor = await own.person('Editor', [storeRole.id, editorRole.id], [home.id]);
    const homeless = await own.person('Homeless', [storeRole.id], []);
    const admin = await own.person('Admin', [adminRole.id], []);
    const foreign = await makeCompany();
    const foreignStore = await foreign.person('ForeignStore', [(await foreign.role('STOREKEEPER', ['projects.project.view'])).id], [(await foreign.project('FHOME')).id]);
    const root = '/projects/' + site.id + '/store-cover';
    const today = storeCoverToday();
    const audits = (id: string) => db.auditLog.findMany({ where: { entityType: STORE_COVER_AUDIT_ENTITY, entityId: id }, orderBy: { occurredAt: 'asc' } });
    const covers = () => db.projectMember.count({ where: { projectRole: STORE_COVER_ROLE, project: { companyId: own.company.id } } });
    const seesSite = async (who: Person, status: number) => {
      await expect(status, who, '/projects/' + site.id);
      await expect(status, who, '/inventory/projects/' + site.id + '/stock-counts');
    };
    let coverId = '';
    const assignmentOf = async () => (await audits(coverId)).filter((row) => row.action === 'ASSIGN').at(-1)!.id;
    const end = async (note?: string) => ({ assignmentId: await assignmentOf(), ...(note ? { note } : {}) });

    await t.test('only the Project Manager of that site can arrange cover', async () => {
      const body = { employeeId: store.employee.id };
      await expect(401, undefined, root);
      await expect(403, manager, root, body, { csrf: false });
      await expect(403, siteStore, root, body);
      await expect(403, siteStore, root + '/candidates');
      await expect(403, outsideManager, root, body);
      await expect(403, admin, root, body);
      await expect(403, store, root);
      await expect(404, foreignStore, '/projects/' + site.id);
      assert.equal(await covers(), 0);
    });
    // Owner decision D15: seeing the Team never arranges cover by itself.
    const actionRight = await db.permission.findUniqueOrThrow({ where: { permissionCode: 'projects.team.store_cover' } });
    const managerRight = { roleId: managerRole.id, permissionId: actionRight.id };
    const withoutRight = async (work: () => Promise<void>) => {
      await db.rolePermission.delete({ where: { roleId_permissionId: managerRight } });
      try { await work(); } finally { await db.rolePermission.create({ data: managerRight }); }
    };
    await t.test('the Project Manager needs the separate cover permission, and the permission alone is not enough', async () => {
      const body = { employeeId: store.employee.id };
      await withoutRight(async () => {
        assert.equal((await expect(200, manager, root)).data.canManage, false);
        await expect(403, manager, root + '/candidates');
        await expect(403, manager, root, body);
      });
      const holderRole = await own.role('COVER-HOLDER', ['projects.project.view', 'projects.team.view', 'projects.team.store_cover']);
      const holder = await own.person('Holder', [holderRole.id], [site.id]);
      assert.equal((await expect(200, holder, root)).data.canManage, false);
      await expect(403, holder, root + '/candidates');
      await expect(403, holder, root, body);
      assert.equal(await covers(), 0);
      // The holder is not a Storekeeper, so the candidate list below is unchanged.
    });
    await t.test('only an eligible Storekeeper from another site is accepted', async () => {
      const list = (await expect(200, manager, root + '/candidates')).data as { id: string; reason: string | null }[];
      const reason = (id: string) => list.find((row) => row.id === id)?.reason;
      assert.equal(reason(store.employee.id), null);
      assert.equal(reason(approver.employee.id), 'HAS_WIDER_AUTHORITY');
      assert.equal(reason(editor.employee.id), 'HAS_WIDER_AUTHORITY');
      assert.equal(reason(homeless.employee.id), 'NO_HOME_SITE');
      assert.equal(reason(siteStore.employee.id), 'ALREADY_ON_PROJECT');
      assert.equal(list.length, 5, 'no manager, administrator or other-Company person is listed');
      for (const person of [approver, editor, homeless, manager, foreignStore]) await expect(422, manager, root, { employeeId: person.employee.id });
      await expect(409, manager, root, { employeeId: siteStore.employee.id });
      await expect(422, manager, root, { employeeId: store.employee.id, endDate: text(new Date(today.getTime() - DAY)) });
      await expect(422, manager, root, { employeeId: store.employee.id, projectRole: 'Project Manager' });
      assert.equal(await covers(), 0);
    });
    await t.test('a second role with Project editing never reaches the site, from the first day or later', async () => {
      const edit = (who: Person, id: string, status: number) => expect(status, who, '/projects/' + id, { projectName: 'Changed by cover' }, { method: 'PATCH' });
      await edit(editor, home.id, 200);
      await edit(editor, site.id, 403);
      await db.projectMember.create({ data: { projectId: site.id, employeeId: editor.employee.id, projectRole: STORE_COVER_ROLE } });
      await edit(editor, site.id, 403);
      const row = await db.projectMember.findFirstOrThrow({ where: { projectId: site.id, employeeId: editor.employee.id } });
      assert.equal(row.isActive, false);
      assert.equal((await db.project.findUniqueOrThrow({ where: { id: site.id } })).projectName, 'SITE');
      await db.projectMember.delete({ where: { id: row.id } });
    });
    await t.test('cover opens that site only and the last day itself is still covered', async () => {
      await seesSite(store, 403);
      // Assigns that arrive together end as one cover; the others are told to reload, never a server error.
      const rivals = await Promise.all([0, 1, 2].map(() => call(manager, root, { employeeId: store.employee.id, endDate: text(today), note: 'Annual leave' })));
      assert.deepEqual(rivals.map((row) => row.status).sort(), [201, 409, 409], JSON.stringify(rivals.map((row) => row.body)));
      coverId = rivals.find((row) => row.status === 201)!.body.data.id;
      await seesSite(store, 200);
      await expect(200, store, '/projects/' + home.id);
      await expect(403, store, '/projects/' + other.id);
      await expect(403, store, root, { employeeId: siteStore.employee.id });
      await expect(409, manager, root, { employeeId: store.employee.id });
      const view = (await expect(200, manager, root)).data;
      assert.equal(view.canManage, true);
      assert.deepEqual(view.active.map((row: { id: string; endDate: string }) => [row.id, row.endDate]), [[coverId, text(today)]]);
      assert.equal((await expect(200, store, root)).data.canManage, false);
      // Ending is the same action. Taking the manager's right away does not end a running cover.
      await withoutRight(async () => {
        await expect(403, manager, root + '/' + coverId + '/end', await end());
        await seesSite(store, 200);
      });
    });
    await t.test('the normal Team form cannot create, extend or rename a cover, but can end it', async () => {
      const team = '/projects/' + site.id + '/members';
      for (const projectRole of [STORE_COVER_ROLE, ' temporary STORE cover ']) await expect(409, admin, team, { employeeId: homeless.employee.id, projectRole });
      for (const body of [{ endDate: null }, { projectRole: 'Site team' }, { isActive: true }, { isActive: false, endDate: null }]) {
        await expect(409, admin, team + '/' + coverId, body, { method: 'PATCH' });
      }
      const ordinary = await db.projectMember.findFirstOrThrow({ where: { projectId: site.id, employeeId: siteStore.employee.id } });
      await expect(409, admin, team + '/' + ordinary.id, { projectRole: STORE_COVER_ROLE }, { method: 'PATCH' });
      const first = await assignmentOf(), stop = { isActive: false, assignmentId: first };
      await expect(409, admin, team + '/' + coverId, { isActive: false }, { method: 'PATCH' });
      // Several at once, and again later: ended once, and shown once in the cover history.
      // PostgreSQL may cancel a competing request whole; nothing of it is saved and it can be sent again.
      const together = await Promise.all([1, 2, 3].map(() => call(admin, team + '/' + coverId, stop, { method: 'PATCH' })));
      assert.ok(together.some((result) => result.status === 200));
      assert.equal((await expect(200, admin, team + '/' + coverId, stop, { method: 'PATCH' })).data.isActive, false);
      await seesSite(store, 403);
      const view = (await expect(200, manager, root)).data;
      assert.deepEqual([view.active, view.history.map((row: { action: string; actorName: string }) => [row.action, row.actorName])], [[], [['END', 'Admin'], ['ASSIGN', 'Manager']]]);
      const next = (await expect(201, manager, root, { employeeId: store.employee.id, endDate: text(today) })).data;
      assert.deepEqual([next.id, next.assignmentId], [coverId, await assignmentOf()]);
      assert.notEqual(next.assignmentId, first);
      assert.equal((await expect(200, manager, root)).data.active[0].assignmentId, next.assignmentId);
      // A late or repeated ending of the first cover leaves the second one running.
      await expect(409, admin, team + '/' + coverId, stop, { method: 'PATCH' });
      await expect(409, manager, root + '/' + coverId + '/end', { assignmentId: first });
      await expect(422, manager, root + '/' + coverId + '/end', {});
      await seesSite(store, 200);
    });
    await t.test('ending cover works at once, only for the right Project, and repeats safely', async () => {
      await expect(404, manager, '/projects/' + home.id + '/store-cover/' + coverId + '/end', await end());
      await expect(403, outsideManager, root + '/' + coverId + '/end', await end());
      const before = (await audits(coverId)).length;
      await expect(201, manager, root + '/' + coverId + '/end', await end('Back early'));
      await expect(201, manager, root + '/' + coverId + '/end', await end());
      assert.equal((await audits(coverId)).length, before + 1);
      await seesSite(store, 403);
      await expect(200, store, '/projects/' + home.id);
    });
    await t.test('after the last day, the first request ends the cover once, even with several at the same time', async () => {
      const expireYesterday = async () => {
        await expect(201, manager, root, { employeeId: store.employee.id, endDate: text(today) });
        await seesSite(store, 200);
        await db.projectMember.update({ where: { id: coverId }, data: { startDate: new Date(today.getTime() - 3 * DAY), endDate: new Date(today.getTime() - DAY) } });
      };
      await expireYesterday();
      const results = await Promise.all(Array.from({ length: 5 }, () => call(store, '/projects/' + site.id)));
      assert.deepEqual(results.map((row) => row.status), Array(5).fill(403));
      let expiries = (await audits(coverId)).filter((row) => row.action === 'EXPIRE');
      assert.equal(expiries.length, 1);
      assert.equal((expiries[0]!.newValues as { automatic?: boolean }).automatic, true);
      // Another person's request settles it too, before they can see it as active.
      await expireYesterday();
      const view = (await expect(200, manager, root)).data;
      assert.deepEqual(view.active, []);
      assert.equal(view.history[0].action, 'EXPIRE');
      assert.equal(view.history[0].actorName, null);
      expiries = (await audits(coverId)).filter((row) => row.action === 'EXPIRE');
      assert.equal(expiries.length, 2);
      assert.equal((await db.projectMember.findUniqueOrThrow({ where: { id: coverId } })).isActive, false);
      await expect(200, store, '/projects/' + home.id);
    });
    await t.test('another Company cannot end it, and an ordinary past end date closes access without changing the row', async () => {
      await expect(201, manager, root, { employeeId: store.employee.id });
      await db.projectMember.update({ where: { id: coverId }, data: { startDate: new Date(today.getTime() - 3 * DAY), endDate: new Date(today.getTime() - DAY) } });
      await call(foreignStore, '/projects');
      assert.equal((await db.projectMember.findUniqueOrThrow({ where: { id: coverId } })).isActive, true);
      await db.projectMember.updateMany({ where: { projectId: site.id, employeeId: siteStore.employee.id }, data: { endDate: new Date('2026-01-02') } });
      await seesSite(siteStore, 403);
      assert.equal((await db.projectMember.findFirstOrThrow({ where: { projectId: site.id, employeeId: siteStore.employee.id } })).isActive, true);
      assert.equal((await db.projectMember.findUniqueOrThrow({ where: { id: coverId } })).isActive, false);
    });
    await t.test('a role change after the cover started ends it at once, whoever makes the change', async () => {
      const [clerkRole, usersAdminRole] = [await own.role('SITE-CLERK', ['site.daily_report.view']), await own.role('USERS-ADMIN', ['admin.users.manage', 'admin.roles.manage', 'admin.permissions.assign'])];
      const usersAdmin = await own.person('UsersAdmin', [usersAdminRole.id], []);
      const storeCodes = ['projects.project.view', 'projects.team.view', 'inventory.stock_count.view'];
      const setRoles = (roleIds: string[]) => expect(200, usersAdmin, '/admin/users/' + store.user.id + '/roles', { roleIds }, { method: 'PUT' });
      const setCodes = (permissionCodes: string[]) => expect(200, usersAdmin, '/admin/roles/' + storeRole.id + '/permissions', { permissionCodes }, { method: 'PUT' });
      const signIn = async () => { store.session = await sessions.create(await db.user.findUniqueOrThrow({ where: { id: store.user.id } })); };
      const arrange = async () => { await signIn(); await expect(201, manager, root, { employeeId: store.employee.id, endDate: text(today) }); await seesSite(store, 200); };
      const ended = async (rule: string) => {
        assert.equal((await db.projectMember.findUniqueOrThrow({ where: { id: coverId } })).isActive, false, rule);
        const last = (await audits(coverId)).at(-1)!;
        assert.deepEqual([last.action, (last.newValues as { rule?: string; automatic?: boolean }).rule, (last.newValues as { automatic?: boolean }).automatic], ['REVOKE', rule, true]);
        await signIn();
        await seesSite(store, 403);
        await expect(200, store, '/projects/' + home.id);
      };
      // The role change itself ends the cover, before anyone signs in again.
      for (const [extra, rule] of [[approverRole.id, 'HAS_WIDER_AUTHORITY'], [managerRole.id, 'HAS_WIDER_AUTHORITY'], [clerkRole.id, 'HAS_WIDER_AUTHORITY']] as const) {
        await arrange();
        await setRoles([storeRole.id, extra]);
        await ended(rule);
        // Taking the role away again does not bring the cover back.
        await setRoles([storeRole.id]); await signIn(); await seesSite(store, 403);
      }
      await arrange(); await setCodes([...storeCodes, 'inventory.issue.approve']); await ended('HAS_WIDER_AUTHORITY'); await setCodes(storeCodes);
      // A further Store duty is allowed for new cover, but was not agreed for this one.
      await arrange(); await setCodes([...storeCodes, 'inventory.receipt.view']); await ended('AUTHORITY_ADDED'); await setCodes(storeCodes);
      // A Storekeeper permission removed only narrows the cover.
      await arrange(); await setCodes(['projects.project.view', 'inventory.stock_count.view']); await signIn(); await seesSite(store, 200);
      await setCodes(storeCodes); await signIn(); await seesSite(store, 200);
      // Without the Storekeeper role there is no cover, also when the whole role is switched off.
      await setRoles([clerkRole.id]); assert.equal((await db.projectMember.findUniqueOrThrow({ where: { id: coverId } })).isActive, false);
      await setRoles([storeRole.id]); await arrange();
      await expect(200, usersAdmin, '/admin/roles/' + storeRole.id, { isActive: false }, { method: 'PATCH' });
      assert.equal(((await audits(coverId)).at(-1)!.newValues as { rule?: string }).rule, 'NOT_STOREKEEPER');
      await expect(200, usersAdmin, '/admin/roles/' + storeRole.id, { isActive: true }, { method: 'PATCH' }); await signIn(); await seesSite(store, 403);

      // A role written by any other route is caught by the next request of anybody, once, even with several at the same time.
      await arrange();
      await db.userRole.create({ data: { companyId: own.company.id, userId: store.user.id, roleId: approverRole.id } });
      const before = (await audits(coverId)).length;
      assert.deepEqual((await Promise.all(Array.from({ length: 5 }, () => call(store, '/projects/' + site.id)))).map((row) => row.status), Array(5).fill(403));
      assert.equal((await audits(coverId)).length, before + 1);
      const view = (await expect(200, manager, root)).data;
      assert.deepEqual([view.active, view.history[0].action, view.history[0].actorName], [[], 'REVOKE', null]);
      await expect(422, manager, root, { employeeId: store.employee.id });
      await db.userRole.deleteMany({ where: { userId: store.user.id, roleId: approverRole.id } });
      // A cover whose agreed authority was never recorded is not trusted.
      await db.projectMember.update({ where: { id: coverId }, data: { isActive: true } });
      await db.projectMember.create({ data: { projectId: other.id, employeeId: store.employee.id, projectRole: STORE_COVER_ROLE } });
      await expect(403, store, '/projects/' + other.id);
      await db.projectMember.deleteMany({ where: { projectId: other.id, employeeId: store.employee.id } });
      await expect(201, manager, root + '/' + coverId + '/end', await end());
    });
    await t.test('an archived Project takes no new cover, but existing cover can still be ended', async () => {
      await expect(201, manager, root, { employeeId: store.employee.id });
      await db.project.update({ where: { id: site.id }, data: { isActive: false } });
      await expect(409, manager, root, { employeeId: homeless.employee.id });
      await expect(201, manager, root + '/' + coverId + '/end', await end());
      assert.equal((await db.projectMember.findUniqueOrThrow({ where: { id: coverId } })).isActive, false);
    });
    assert.equal(await covers(), 1, 'one row per person and site; history is kept in the audit log');
  } finally {
    await app.close();
    await db.$disconnect();
  }
});
