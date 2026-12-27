import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';

import { AppModule } from '../app.module';
import { SessionService } from '../auth/session.service';
import { ProblemDetailsFilter } from '../common/problem-details.filter';
import { PrismaService } from '../prisma/prisma.service';
import { SITE_CHANGE_ENTITY, SITE_CHANGE_PREPARE, SITE_CHANGE_REVIEW } from './site-change-contract';

const VIEW = ['projects.project.view', 'documents.document.view'];
const codesOf = (roleCode: string) => roleCode === 'STOREKEEPER' ? VIEW
  : roleCode === 'PROJECT_MANAGER' ? [...VIEW, 'inventory.issue.view', SITE_CHANGE_PREPARE, SITE_CHANGE_REVIEW] : [...VIEW, SITE_CHANGE_REVIEW];

test('PM13 change requests follow the approved route and keep their history', async (t) => {
  const db = new PrismaService();
  await db.$connect();
  const app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ProblemDetailsFilter());
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()) + '/api/v1/site-changes';
  try {
    const sessions = new SessionService(db);
    const makeCompany = async () => {
      const s = randomUUID().slice(0, 8);
      const company = await db.company.create({ data: { companyCode: 'CH-' + s, companyName: 'Synthetic change ' + s } });
      const customer = await db.customer.create({ data: { companyId: company.id, customerCode: 'C-' + s, customerName: 'Synthetic customer' } });
      const status = await db.statusDefinition.create({ data: { companyId: company.id, entityType: 'PROJECT', statusCode: 'A-' + s, statusLabel: 'Active' } });
      const type = await db.documentType.create({ data: { companyId: company.id, documentTypeCode: 'DRW-' + s, documentTypeName: 'Drawing' } });
      const project = (code: string) => db.project.create({ data: {
        companyId: company.id, projectCode: code + '-' + s, projectName: code, customerId: customer.id, statusDefinitionId: status.id,
        contractValue: '1.00', plannedStartDate: new Date('2026-01-01'), plannedCompletionDate: new Date('2027-12-31'),
      } });
      const roles = new Map<string, string>();
      const person = async (name: string, roleCodes: string[], projectIds: string[]) => {
        const employee = await db.employee.create({ data: { companyId: company.id, employeeCode: name + '-' + s, employeeName: name } });
        const user = await db.user.create({ data: { companyId: company.id, employeeId: employee.id, email: name.toLowerCase() + '-' + s + '@example.invalid', displayName: name, passwordHash: 'not-used' } });
        for (const roleCode of roleCodes) {
          const key = roleCode;
          if (!roles.has(key)) {
            roles.set(key, (await db.role.create({ data: { companyId: company.id, roleCode, roleName: roleCode, rolePermissions: { create: codesOf(roleCode).map((permissionCode) => ({ permission: { connect: { permissionCode } } })) } } })).id);
          }
          await db.userRole.create({ data: { companyId: company.id, userId: user.id, roleId: roles.get(key)! } });
        }
        for (const projectId of projectIds) await db.projectMember.create({ data: { projectId, employeeId: employee.id, projectRole: 'Team' } });
        return { user, session: await sessions.create(user) };
      };
      const document = (projectId: string, userId: string) => db.document.create({ data: {
        companyId: company.id, documentTypeId: type.id, fileName: 'drawing.pdf', storageProvider: 'LOCAL', storageKey: randomUUID(),
        mimeType: 'application/pdf', fileSizeBytes: 10, uploadedByUserId: userId, checksum: 'a'.repeat(64),
        links: { create: { entityType: 'PROJECT', entityId: projectId, linkedByUserId: userId } },
      } });
      return { company, project, person, document };
    };
    const own = await makeCompany();
    const [site, other] = [await own.project('SITE'), await own.project('OTHER')];
    const manager = await own.person('Manager', ['PROJECT_MANAGER'], [site.id]);
    const outsideManager = await own.person('OutsideManager', ['PROJECT_MANAGER'], [other.id]);
    const purchasing = await own.person('Purchasing', ['PROCUREMENT_OFFICER'], [site.id]);
    const management = await own.person('Management', ['MANAGEMENT'], [site.id]);
    const finance = await own.person('Finance', ['FINANCE_MANAGER'], [site.id]);
    const both = await own.person('Both', ['PROJECT_MANAGER', 'PROCUREMENT_OFFICER', 'MANAGEMENT'], [site.id]);
    const store = await own.person('Store', ['STOREKEEPER'], [site.id]);
    const foreign = await makeCompany();
    const foreignSite = await foreign.project('FSITE');
    const foreignManagement = await foreign.person('ForeignManagement', ['MANAGEMENT'], [foreignSite.id]);
    const drawing = await own.document(site.id, manager.user.id);
    const otherDrawing = await own.document(other.id, outsideManager.user.id);

    type Person = typeof manager;
    const call = async (who: Person | undefined, path: string, body?: unknown, csrf = true) => {
      const response = await fetch(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          ...(who ? { Cookie: 'erp_session=' + who.session.sessionToken } : {}),
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(who && csrf ? { 'x-csrf-token': who.session.csrfToken } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, body: await response.json() as any };
    };
    const expect = async (status: number, ...args: Parameters<typeof call>) => {
      const result = await call(...args);
      assert.equal(result.status, status, args[1] + ' ' + JSON.stringify(result.body));
      return result.body.data ?? result.body;
    };
    const change = {
      kind: 'MATERIAL', title: 'Rebar grade', reason: 'Supplier stock',
      before: { specification: 'SD40', quantity: '10', unitPrice: '20' }, after: { specification: 'SD50', quantity: '10', unitPrice: '21' },
      unit: 'ton', scopeChange: false, safetyImpact: false, exceedsPlan: true, projectVariation: true,
      scheduleImpactDays: 2, scheduleImpact: 'New delivery date', documentIds: [drawing.id],
    };
    const submission = (values: object = {}) => ({ requestId: randomUUID(), projectId: site.id, change: { ...change, ...values } });
    const decide = (who: Person, status: number, row: { id: string; latestEventId: string }, decision = 'APPROVE', note: string | null = decision === 'RETURN' ? 'Clarify' : null) =>
      expect(status, who, '/' + row.id + '/decide', { expectedEventId: row.latestEventId, decision, note });
    const waiting = async (who: Person) => ((await expect(200, who, '')).requests as { id: string }[]).map((row) => row.id);
    const count = () => db.auditLog.count({ where: { companyId: own.company.id, entityType: SITE_CHANGE_ENTITY } });

    await t.test('only the Project Manager of that site can submit, with its own documents', async () => {
      await expect(401, undefined, '', submission());
      await expect(403, manager, '', submission(), false);
      for (const who of [outsideManager, purchasing, management, store]) await expect(403, who, '', submission());
      await expect(422, manager, '', submission({ documentIds: [otherDrawing.id] }));
      await expect(422, manager, '', submission({ documentIds: [randomUUID()] }));
      await expect(422, manager, '', submission({ costDifference: '0' }));
      await expect(422, manager, '', { ...submission(), approved: true });
      assert.equal(await count(), 0);
    });
    await t.test('a Project VO material change goes purchasing, management, finance, and no one decides twice', async () => {
      const body = submission();
      const results = await Promise.all([1, 2, 3].map(() => call(manager, '', body)));
      assert.ok(results.some((row) => row.status === 201), JSON.stringify(results));
      assert.ok(results.every((row) => row.status === 201 || row.status === 409));
      let row = await expect(201, manager, '', body);
      assert.equal(await count(), 1, 'one request, however often it is sent');
      await expect(409, manager, '', { ...body, change: { ...body.change, title: 'Different' } });
      assert.deepEqual([row.status, row.waiting], ['PENDING', ['PURCHASING']]);
      assert.deepEqual(await waiting(purchasing), [row.id]);
      assert.deepEqual(await waiting(management), []);
      await decide(management, 403, row);
      await decide(finance, 403, row);
      await decide(foreignManagement, 404, row);
      row = await decide(purchasing, 201, row);
      assert.deepEqual(row.waiting, ['BUDGET']);
      row = await decide(management, 201, row);
      assert.deepEqual(row.waiting, ['FINANCE']);
      await decide(management, 403, row);
      row = await decide(finance, 201, row);
      assert.deepEqual([row.status, row.waiting], ['APPROVED', []]);
      await decide(finance, 409, row);
      const saved = (await expect(200, manager, '?projectId=' + site.id)).requests[0];
      assert.equal(saved.content.costDifference, '10.00');
      assert.equal(saved.content.evidence, undefined);
      assert.deepEqual(saved.decisions.map((d: { by: string }) => d.by), ['Purchasing', 'Management', 'Finance']);
      assert.equal(saved.files[0].fileName, 'drawing.pdf');
      assert.equal(await db.projectVariation.count({ where: { projectId: site.id } }), 0, 'approval creates no variation');
      assert.equal(await db.budgetRevision.count({ where: { projectId: site.id } }), 0, 'approval changes no budget');
    });
    await t.test('the Owner rules decide who reviews: price, kind and effect of the change', async () => {
      const sameCost = { projectVariation: false, after: { ...change.after, unitPrice: '20' } };
      const method = {
        kind: 'WORK_METHOD', unit: null, projectVariation: false, exceedsPlan: false, costDifference: '0',
        before: { specification: 'Pour by crane' }, after: { specification: 'Pour by pump' },
      };
      // A substitution without a cost increase ends with purchasing.
      let row = await expect(201, manager, '', submission(sameCost));
      await decide(management, 403, row);
      assert.equal((await decide(purchasing, 201, row)).status, 'APPROVED');
      // Any cost increase needs purchasing, management and finance, in that order.
      row = await expect(201, manager, '', submission({ projectVariation: false }));
      await decide(finance, 403, row);
      row = await decide(purchasing, 201, row);
      await decide(finance, 403, row);
      row = await decide(management, 201, row);
      assert.deepEqual([row.status, row.waiting], ['PENDING', ['FINANCE']]);
      assert.equal((await decide(finance, 201, row)).status, 'APPROVED');
      // A work method without cost, scope or safety effect needs a Project Manager of this site, not the one who prepared it.
      row = await expect(201, manager, '', submission(method));
      assert.deepEqual(row.waiting, ['PROJECT']);
      for (const who of [manager, purchasing, management, finance, outsideManager]) await decide(who, 403, row);
      await decide(foreignManagement, 404, row);
      assert.ok((await waiting(both)).includes(row.id));
      assert.equal((await decide(both, 201, row)).status, 'APPROVED');
      row = await expect(201, manager, '', submission({ ...method, costDifference: '500' }));
      assert.deepEqual(row.waiting, ['BUDGET']);
      assert.deepEqual((await decide(management, 201, row)).waiting, ['FINANCE']);
      // A saving needs another Project Manager and finance; either may go first, and neither alone is enough.
      const saving = submission({ ...method, costDifference: '-500' });
      row = await expect(201, manager, '', saving);
      assert.deepEqual(row.waiting, ['PROJECT', 'FINANCE']);
      for (const who of [manager, purchasing, management, outsideManager]) await decide(who, 403, row);
      for (const who of [both, finance]) assert.ok((await waiting(who)).includes(row.id));
      const both1 = await Promise.all([finance, both].map((who) => call(who, '/' + row.id + '/decide', { expectedEventId: row.latestEventId, decision: 'APPROVE', note: null })));
      assert.deepEqual(both1.map((r) => r.status).sort(), [201, 409], 'approvals at the same moment are taken one at a time');
      const [first, second] = both1[0]!.status === 201 ? [finance, both] : [both, finance];
      row = both1.find((r) => r.status === 201)!.body.data;
      assert.deepEqual([row.status, row.waiting], ['PENDING', [first === finance ? 'PROJECT' : 'FINANCE']]);
      assert.ok(!(await waiting(first)).includes(row.id));
      await decide(first, 403, row);
      assert.ok((await waiting(second)).includes(row.id));
      assert.equal((await decide(second, 201, row)).status, 'APPROVED');
      // Returning by one reviewer ends the round for both; the corrected version needs both again.
      row = await expect(201, manager, '', { ...saving, requestId: randomUUID() });
      row = await decide(finance, 201, row);
      row = await decide(both, 201, row, 'RETURN');
      assert.deepEqual([row.status, row.waiting], ['RETURNED', []]);
      row = await expect(201, manager, '/' + row.id + '/revise', { expectedEventId: row.latestEventId, change: saving.change });
      assert.deepEqual(row.waiting, ['PROJECT', 'FINANCE']);
      await expect(201, manager, '/' + row.id + '/withdraw', { expectedEventId: row.latestEventId, note: 'Test complete' });
      // A safety effect needs a reviewer ERP does not have: nothing is saved.
      const before = await count();
      await expect(422, manager, '', submission({ safetyImpact: true }));
      assert.equal(await count(), before);
    });
    await t.test('a preparer who also holds review roles cannot approve their own request', async () => {
      const row = await expect(201, both, '', submission());
      await decide(both, 403, row);
      const next = await decide(purchasing, 201, row);
      await decide(both, 403, next);
      await expect(201, both, '/' + row.id + '/withdraw', { expectedEventId: next.latestEventId, note: 'Not needed' });
    });
    await t.test('a returned request is corrected as a new version and starts the route again', async () => {
      let row = await expect(201, manager, '', submission({ projectVariation: false }));
      const first = row;
      row = await decide(purchasing, 201, row);
      await expect(422, management, '/' + row.id + '/decide', { expectedEventId: row.latestEventId, decision: 'RETURN' });
      row = await decide(management, 201, row, 'RETURN');
      assert.equal(row.status, 'RETURNED');
      assert.deepEqual(await waiting(manager), [row.id]);
      await expect(403, outsideManager, '/' + row.id + '/revise', { expectedEventId: row.latestEventId, change });
      await expect(409, manager, '/' + row.id + '/revise', { expectedEventId: first.latestEventId, change });
      const revision = { expectedEventId: row.latestEventId, change: { ...change, projectVariation: false, title: 'Corrected' } };
      const race = await Promise.all([call(manager, '/' + row.id + '/revise', revision), call(manager, '/' + row.id + '/revise', revision)]);
      assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);
      const saved = (await expect(200, manager, '?projectId=' + site.id)).requests.find((r: { id: string }) => r.id === row.id);
      assert.deepEqual([saved.version, saved.waiting[0], saved.versions.length, saved.decisions.length], [2, 'PURCHASING', 2, 2]);
      assert.equal(saved.versions[0].content.title, 'Rebar grade', 'the first version is kept');
    });
    await t.test('a role without the action can read but never submit, correct, decide or withdraw, also when it is taken away later', async () => {
      const [pending, toReturn] = [await expect(201, manager, '', submission()), await expect(201, manager, '', submission())];
      const returned = await decide(purchasing, 201, toReturn, 'RETURN');
      const saved = await count();
      const without = async (roleCode: string, permissionCode: string, work: () => Promise<void>) => {
        const row = await db.rolePermission.findFirstOrThrow({ where: { role: { companyId: own.company.id, roleCode }, permission: { permissionCode } } });
        await db.rolePermission.delete({ where: { id: row.id } });
        await work();
        await db.rolePermission.create({ data: { roleId: row.roleId, permissionId: row.permissionId } });
      };
      await without('PROJECT_MANAGER', SITE_CHANGE_PREPARE, async () => {
        await expect(403, manager, '', submission());
        await expect(403, manager, '/' + returned.id + '/revise', { expectedEventId: returned.latestEventId, change });
        for (const row of [pending, returned]) await expect(403, manager, '/' + row.id + '/withdraw', { expectedEventId: row.latestEventId, note: 'No' });
        const view = await expect(200, manager, '?projectId=' + site.id);
        assert.equal(view.canSubmit, false);
        assert.ok(view.requests.some((row: { id: string }) => row.id === returned.id), 'reading stays possible');
        assert.ok(view.requests.every((row: { canRevise: boolean; canWithdraw: boolean }) => !row.canRevise && !row.canWithdraw));
        assert.ok(!(await waiting(manager)).includes(returned.id));
      });
      await without('PROCUREMENT_OFFICER', SITE_CHANGE_REVIEW, async () => {
        for (const decision of ['APPROVE', 'RETURN']) await decide(purchasing, 403, pending, decision);
        const row = (await expect(200, purchasing, '?projectId=' + site.id)).requests.find((item: { id: string }) => item.id === pending.id);
        assert.deepEqual([row.waiting, row.canDecide], [['PURCHASING'], false]);
        assert.deepEqual(await waiting(purchasing), []);
      });
      let next = await decide(purchasing, 201, pending);
      await without('MANAGEMENT', SITE_CHANGE_REVIEW, async () => { await decide(management, 403, next); });
      next = await decide(management, 201, next);
      await without('FINANCE_MANAGER', SITE_CHANGE_REVIEW, async () => { await decide(finance, 403, next); });
      const method = { kind: 'WORK_METHOD', unit: null, projectVariation: false, exceedsPlan: false, costDifference: '0', before: { specification: 'A' }, after: { specification: 'B' } };
      const own2 = await expect(201, manager, '', submission(method));
      const second = await own.person('SecondManager', ['PROJECT_MANAGER'], [site.id]);
      await without('PROJECT_MANAGER', SITE_CHANGE_REVIEW, async () => { await decide(second, 403, own2); });
      assert.equal(await count(), saved + 3, 'only the two permitted decisions and the new request were saved');
      assert.equal(await db.rolePermission.count({ where: { permission: { permissionCode: { in: [SITE_CHANGE_PREPARE, SITE_CHANGE_REVIEW] } }, role: { companyId: { notIn: [own.company.id, foreign.company.id] } } } }), 0, 'the migration grants neither action');
      for (const row of [next, returned, own2]) await expect(201, manager, '/' + row.id + '/withdraw', { expectedEventId: row.latestEventId, note: 'Test complete' });
    });
    await t.test('nothing about a document reaches a reader who may not open it, in any version', async () => {
      const secret = await own.document(site.id, manager.user.id);
      await db.document.update({ where: { id: secret.id }, data: { fileName: 'issue-sheet.pdf', checksum: 'c'.repeat(64) } });
      const store1 = await db.warehouse.create({ data: { companyId: own.company.id, projectId: site.id, warehouseCode: 'W1', warehouseName: 'Site store', isSiteWarehouse: true } });
      const sheet = await db.materialIssue.create({ data: { companyId: own.company.id, projectId: site.id, warehouseId: store1.id, issueNumber: 'MI-1', issueDate: new Date('2026-12-01'), createdByUserId: manager.user.id } });
      await db.documentLink.create({ data: { documentId: secret.id, entityType: 'MATERIAL_ISSUE', entityId: sheet.id, linkedByUserId: manager.user.id } });
      let row = await expect(201, manager, '', submission({ documentIds: [drawing.id, secret.id] }));
      const find = async (who: Person) => {
        const text = JSON.stringify(await expect(200, who, '?projectId=' + site.id));
        const item = JSON.parse(text).requests.find((value: { id: string }) => value.id === row.id);
        return { text, files: item.files.map((file: { fileName: string }) => file.fileName).sort(), versions: item.versions.map((version: { files: object[] }) => version.files.length) };
      };
      const hidden = async (who: Person, versions: number[]) => {
        const seen = await find(who);
        for (const value of [secret.id, 'issue-sheet', 'c'.repeat(64), 'a'.repeat(64), 'checksum', 'evidence']) assert.ok(!seen.text.includes(value), value);
        assert.deepEqual([seen.files, seen.versions], [['drawing.pdf'], versions]);
      };
      assert.deepEqual((await find(manager)).files, ['drawing.pdf', 'issue-sheet.pdf']);
      await hidden(purchasing, [1]);
      // Approval still stands on every submitted document, so this reader cannot approve, only return.
      await decide(purchasing, 422, row);
      row = await decide(purchasing, 201, row, 'RETURN');
      row = await expect(201, manager, '/' + row.id + '/revise', { expectedEventId: row.latestEventId, change });
      await hidden(purchasing, [1, 1]);
      assert.deepEqual((await find(manager)).versions, [2, 1]);
      // The preparer loses the source permission after submitting: the first version closes for them too.
      const grant = await db.rolePermission.findFirstOrThrow({ where: { role: { companyId: own.company.id, roleCode: 'PROJECT_MANAGER' }, permission: { permissionCode: 'inventory.issue.view' } } });
      await db.rolePermission.delete({ where: { id: grant.id } });
      await hidden(manager, [1, 1]);
      await expect(201, manager, '/' + row.id + '/withdraw', { expectedEventId: row.latestEventId, note: 'Test complete' });
    });
    await t.test('waiting work is found whatever number of newer requests are finished or not for this person', async () => {
      // Built like saved requests: 510 of each, all newer than the ones that wait.
      const reviewer = await own.person('Waiting', [], [site.id]);
      const { id: roleId } = await db.role.findFirstOrThrow({ where: { companyId: own.company.id, roleCode: 'PROCUREMENT_OFFICER' } });
      await db.userRole.create({ data: { companyId: own.company.id, userId: reviewer.user.id, roleId } });
      const before = await waiting(reviewer);
      const old = await expect(201, manager, '', submission({ title: 'Oldest waiting' }));
      const returned = await decide(purchasing, 201, await expect(201, manager, '', submission({ title: 'Oldest returned' })), 'RETURN');
      const content = ((await db.auditLog.findFirstOrThrow({ where: { entityId: old.id, action: 'SUBMIT' } })).newValues as { content: object }).content;
      const fill = async (actions: { action: string; userId: string; values: object }[]) => {
        const rows = Array.from({ length: 510 }, () => {
          const entityId = randomUUID();
          let previousEventId: string | null = null;
          return actions.map(({ action, userId, values }, index) => {
            const id = randomUUID();
            const row = { id, companyId: own.company.id, entityType: SITE_CHANGE_ENTITY, entityId, action, actorUserId: userId,
              occurredAt: new Date(Date.now() + 1000 + index), newValues: { projectId: site.id, ...values, previousEventId } };
            previousEventId = id;
            return row;
          });
        }).flat();
        await db.auditLog.createMany({ data: rows });
      };
      const sent = (userId: string) => ({ action: 'SUBMIT', userId, values: { content, result: { version: 1, status: 'PENDING', waiting: ['PURCHASING'] } } });
      await Promise.all([
        fill([sent(manager.user.id), { action: 'WITHDRAW', userId: manager.user.id, values: { note: 'Closed', result: { version: 1, status: 'WITHDRAWN', waiting: [] } } }]),
        fill([sent(manager.user.id), { action: 'DECIDE', userId: purchasing.user.id, values: { stage: 'PURCHASING', decision: 'APPROVE', note: null, result: { version: 1, status: 'PENDING', waiting: ['BUDGET'] } } }]),
        fill([sent(both.user.id)]),
      ]);
      // As autovacuum would do; without it PostgreSQL still plans for an empty table.
      await db.$executeRaw`ANALYZE audit_logs`;
      const ask = async (who: Person, query = '') => await expect(200, who, query) as { truncated: boolean; requests: { id: string; status: string }[] };
      const queue = await ask(reviewer);
      assert.deepEqual(queue.requests.slice(0, before.length + 1).map((row) => row.id), [...before, old.id], 'the oldest waiting request comes first');
      assert.deepEqual([queue.requests.length, queue.truncated], [500, true], 'only waiting requests use the limit');
      // Requests this person may not decide use none of the limit either.
      assert.deepEqual((await ask(both)).requests.every((row) => row.status === 'PENDING'), true);
      assert.ok((await waiting(manager)).includes(returned.id), 'a returned request still reaches its preparer');
      const all = await ask(manager, '?projectId=' + site.id);
      assert.ok(all.requests.every((row) => row.status === 'PENDING' || row.status === 'RETURNED'), 'finished requests never hide open ones');
      // Page by page, every request of the Project can be read, open ones first and each once.
      const seen: { id: string; status: string }[] = [];
      let after = '';
      for (let page = 0; page < 10; page += 1) {
        const part = await expect(200, manager, '?projectId=' + site.id + after) as { next: string | null; requests: { id: string; status: string }[] };
        assert.ok(part.requests.length <= 500);
        seen.push(...part.requests);
        if (!part.next) break;
        after = '&after=' + part.next;
      }
      const total = await db.auditLog.count({ where: { companyId: own.company.id, entityType: SITE_CHANGE_ENTITY, action: 'SUBMIT' } });
      assert.deepEqual([seen.length, new Set(seen.map((row) => row.id)).size], [total, total]);
      assert.ok(total > 1530);
      const finished = seen.map((row) => row.status === 'APPROVED' || row.status === 'WITHDRAWN');
      assert.equal(finished.lastIndexOf(false) < finished.indexOf(true), true, 'finished requests come after every open one');
      for (const wrong of ['&after=x', '&after=2.1.' + old.id, '&after=1.1.' + 'z'.repeat(36)]) await expect(422, manager, '?projectId=' + site.id + wrong);
      await expect(422, manager, '?after=1.1.' + old.id);
      await expect(403, outsideManager, '?projectId=' + site.id + after);
      await decide(reviewer, 201, old);
      assert.ok(!(await waiting(reviewer)).includes(old.id));
    });
    await t.test('approval needs the submitted documents; returning does not', async () => {
      const file = await own.document(site.id, manager.user.id);
      const row = await expect(201, manager, '', submission({ documentIds: [file.id] }));
      await db.document.update({ where: { id: file.id }, data: { checksum: 'b'.repeat(64) } });
      await decide(purchasing, 409, row);
      await db.document.update({ where: { id: file.id }, data: { isActive: false } });
      await decide(purchasing, 422, row);
      assert.equal((await decide(purchasing, 201, row, 'RETURN')).status, 'RETURNED');
    });
    await t.test('prices stay with the workflow roles, and lost access ends at once', async () => {
      await expect(403, store, '?projectId=' + site.id);
      await expect(403, outsideManager, '?projectId=' + site.id);
      await expect(404, foreignManagement, '?projectId=' + site.id);
      assert.deepEqual(await waiting(outsideManager), []);
      const row = await expect(201, manager, '', submission());
      await db.projectMember.updateMany({ where: { projectId: site.id, employee: { user: { id: purchasing.user.id } } }, data: { isActive: false } });
      assert.deepEqual(await waiting(purchasing), []);
      await decide(purchasing, 403, row);
      await db.project.update({ where: { id: site.id }, data: { isActive: false } });
      await expect(409, manager, '', submission());
      await expect(201, manager, '/' + row.id + '/withdraw', { expectedEventId: row.latestEventId, note: 'Site closed' });
    });
  } finally {
    await app.close();
    await db.$disconnect();
  }
});
