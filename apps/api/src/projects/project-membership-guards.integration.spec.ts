import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { Prisma } from '@prisma/client';

import { storeCoverToday } from '../authorization/store-cover';
import { materialRequestFixture } from '../inventory/material-request-test-fixture';
import { receivingFixture } from '../inventory/receiving-test-fixture';
import { PrismaService } from '../prisma/prisma.service';

const DAY = 86_400_000;
// These two are right as they are; see the migration's own explanation.
const ALREADY_DATED = ['guard_equipment_custody_loan', 'xp_authority_row_company'];

test('database guards end Project Team access after its last day', async (t) => {
  const db = new PrismaService();
  await db.$connect();
  try {
    const f = await receivingFixture(db);
    const member = await db.projectMember.findFirstOrThrow({ where: { projectId: f.project.id, employeeId: f.pm.employee.id } });
    const grant = async (codes: string[]) => {
      const rows = await db.permission.findMany({ where: { permissionCode: { in: codes } } });
      assert.equal(rows.length, codes.length);
      await db.rolePermission.createMany({ data: rows.map((row) => ({ roleId: f.pm.role.id, permissionId: row.id })), skipDuplicates: true });
    };
    await grant([
      'inventory.receiving.check', 'inventory.transfer.view', 'cost.forecast.manage', 'inventory.material_plan.view',
      'budget.quantity.view', 'inventory.issue.view',
    ]);
    const allowed = async () => {
      const [row] = await db.$queryRaw<Record<string, boolean>[]>`SELECT
        erp_receiving_actor(${f.pm.user.id}::uuid, ${f.company.id}::uuid, ${f.project.id}::uuid, 'inventory.receiving.check') AS receiving,
        erp_transfer_project_actor(${f.pm.user.id}::uuid, ${f.company.id}::uuid, ${f.project.id}::uuid, 'inventory.transfer.view') AS transfer,
        erp_mpi_scope(${f.pm.user.id}::uuid, ${f.company.id}::uuid, ${f.project.id}::uuid, 'inventory.material_plan.view') AS plan,
        erp_cost_forecast_manage_authorized(${f.company.id}::uuid, ${f.project.id}::uuid, ${f.pm.user.id}::uuid) AS forecast`;
      return row;
    };
    const every = (value: boolean) => ({ receiving: value, transfer: value, plan: value, forecast: value });
    const today = storeCoverToday();
    const [yesterday, tomorrow] = [new Date(today.getTime() - DAY), new Date(today.getTime() + DAY)];
    const set = (data: { endDate?: Date | null; isActive?: boolean }) => db.projectMember.update({ where: { id: member.id }, data });

    await t.test('the last day still counts, the day after does not, and an active row alone is not enough', async () => {
      for (const [endDate, expected] of [[null, true], [today, true], [tomorrow, true], [yesterday, false]] as const) {
        await set({ endDate });
        assert.deepEqual(await allowed(), every(expected), String(endDate));
      }
      await set({ endDate: tomorrow, isActive: false });
      assert.deepEqual(await allowed(), every(false), 'an inactive row gives nothing, whatever its date');
      await set({ endDate: yesterday, isActive: true });
      // A second current role on the same Project keeps access.
      const second = await db.projectMember.create({ data: { projectId: f.project.id, employeeId: f.pm.employee.id, projectRole: 'Second role' } });
      assert.deepEqual(await allowed(), every(true));
      await db.projectMember.delete({ where: { id: second.id } });
      // Access to all Projects never came from the team row.
      await grant(['projects.access_all']);
      assert.deepEqual(await allowed(), every(true));
    });

    await t.test('a record written straight to the database is refused after the last day', async () => {
      class Undo extends Error {}
      // The evidence rules for a whole request run at commit, so each try is rolled back.
      const write = () => db.$transaction(async (tx) => {
        await tx.materialRequest.create({ data: {
          companyId: f.company.id, projectId: f.project.id, warehouseId: f.warehouse.id, requesterEmployeeId: f.pm.employee.id,
          requestDate: today, createdByUserId: f.store.user.id, updatedByUserId: f.store.user.id,
        } });
        throw new Undo();
      });
      await set({ endDate: today });
      await assert.rejects(write(), Undo);
      await set({ endDate: yesterday });
      await assert.rejects(write(), /Material request ownership invalid/);
      assert.equal((await db.projectMember.findUniqueOrThrow({ where: { id: member.id } })).isActive, true, 'the team row itself is untouched');
    });

    await t.test('work begun before midnight on the last day is refused after midnight', async () => {
      // The real guards, with their clock moved so that Thai midnight is about a second away.
      const nearMidnight = (tx: Prisma.TransactionClient, routine: string, clock = 'clock_timestamp()') => tx.$executeRawUnsafe(`DO $$ BEGIN
        EXECUTE replace(pg_get_functiondef('${routine}'::regprocedure), '(clock_timestamp() AT TIME ZONE', '((${clock} + interval ''' ||
          (date_trunc('day', clock_timestamp() AT TIME ZONE 'Asia/Bangkok') + interval '1 day' - (clock_timestamp() AT TIME ZONE 'Asia/Bangkok') - interval '1200 milliseconds')::text || ''') AT TIME ZONE');
      END $$`);
      class Undo extends Error {}
      const cross = (work: (tx: Prisma.TransactionClient, midnight: () => Promise<unknown>) => Promise<void>) => db.$transaction(async (tx) => {
        await work(tx, () => tx.$executeRaw`SELECT pg_sleep(1.6)`);
        throw new Undo();
      }, { timeout: 20_000 });
      const day = storeCoverToday();
      await set({ endDate: day, isActive: true });
      await db.rolePermission.deleteMany({ where: { roleId: f.pm.role.id, permission: { permissionCode: 'projects.access_all' } } });
      const checking = async (tx: Prisma.TransactionClient) => (await tx.$queryRaw<{ ok: boolean }[]>`SELECT
        erp_receiving_actor(${f.pm.user.id}::uuid, ${f.company.id}::uuid, ${f.project.id}::uuid, 'inventory.receiving.check') AS ok`)[0]!.ok;
      const actor = 'erp_receiving_actor(uuid,uuid,uuid,text)';
      await assert.rejects(cross(async (tx, midnight) => {
        await nearMidnight(tx, actor);
        assert.equal(await checking(tx), true); await midnight(); assert.equal(await checking(tx), false);
      }), Undo);
      // The start of the transaction would have kept the access: this check can tell the two apart.
      await assert.rejects(cross(async (tx, midnight) => {
        await nearMidnight(tx, actor, 'now()');
        await midnight(); assert.equal(await checking(tx), true);
      }), Undo);
      const request = (tx: Prisma.TransactionClient) => tx.materialRequest.create({ data: {
        companyId: f.company.id, projectId: f.project.id, warehouseId: f.warehouse.id, requesterEmployeeId: f.pm.employee.id,
        requestDate: day, createdByUserId: f.store.user.id, updatedByUserId: f.store.user.id } });
      const issue = (tx: Prisma.TransactionClient) => tx.materialIssue.create({ data: {
        companyId: f.company.id, projectId: f.project.id, warehouseId: f.warehouse.id, issueNumber: randomUUID().slice(0, 20),
        issueDate: day, issuedToEmployeeId: f.pm.employee.id, createdByUserId: f.store.user.id } });
      for (const [routine, write, refusal] of [
        ['erp_material_request_scope()', request, /Material request ownership invalid/],
        ['enforce_material_issue_scope()', issue, /recipient has left the Project team/],
      ] as const) {
        await assert.rejects(cross(async (tx) => { await nearMidnight(tx, routine); await write(tx); }), Undo);
        await assert.rejects(cross(async (tx, midnight) => { await nearMidnight(tx, routine); await midnight(); await write(tx); }), refusal);
      }
    });

    await t.test('no guard reads the active flag without the last day', async () => {
      const rows = await db.$queryRaw<{ name: string; source: string }[]>`
        SELECT p.proname AS name, p.prosrc AS source FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prosrc ILIKE '%project_members%'`;
      const undated = rows.filter((row) => !ALREADY_DATED.includes(row.name) &&
        (row.source.match(/"?project_members"?/g) ?? []).length !== (row.source.match(/end_date IS NULL OR \w+\.end_date >= \(clock_timestamp\(\) AT TIME ZONE 'Asia\/Bangkok'\)::date/g) ?? []).length);
      assert.deepEqual(undated.map((row) => row.name), []);
      assert.ok(rows.length >= 23);
    });
  } finally {
    await db.$disconnect();
  }
});

test('materials are not issued to someone who has left the Project team, so every issue can be acknowledged', async () => {
  const oldStorage = process.env.STORAGE_ROOT;
  const storage = await mkdtemp(join(tmpdir(), 'left-project-'));
  process.env.STORAGE_ROOT = storage;
  const db = new PrismaService();
  await db.$connect();
  try {
    const f = await materialRequestFixture(db);
    const store = { auth: f.store.auth }, today = storeCoverToday();
    const member = await db.projectMember.findFirstOrThrow({ where: { projectId: f.project.id, employeeId: f.foreman.employee.id } });
    const set = (data: { endDate?: Date | null; isActive?: boolean }) => db.projectMember.update({ where: { id: member.id }, data });
    const input = (issuedToEmployeeId: string | null) => ({ projectId: f.project.id, warehouseId: f.warehouse.id, issueDate: today, issuedToEmployeeId,
      lines: [{ materialId: f.material.id, uomId: f.uom.id, quantity: new Prisma.Decimal(1) }] });
    const left = (error: unknown) => JSON.stringify((error as { getResponse?: () => unknown }).getResponse?.()).includes('MATERIAL_ISSUE_RECIPIENT_LEFT_PROJECT');
    const direct = (issuedToEmployeeId: string) => db.materialIssue.create({ data: { companyId: f.company.id, projectId: f.project.id, warehouseId: f.warehouse.id,
      issueNumber: randomUUID().slice(0, 20), issueDate: today, issuedToEmployeeId, createdByUserId: f.store.user.id } });
    const workflow = 'MR-ISSUE', foreman = f.foreman.employee.id;

    const draft = await f.issues.create(store, input(null));
    const waiting = await f.issues.create(store, input(foreman));
    await f.issues.submit(store, waiting.id, workflow);
    for (const gone of [{ endDate: new Date(today.getTime() - DAY) }, { endDate: null, isActive: false }]) {
      await set({ isActive: true, ...gone });
      await assert.rejects(f.issues.create(store, input(foreman)), left);
      await assert.rejects(f.issues.updateDraft(store, draft.id, { issuedToEmployeeId: foreman }), left);
      await assert.rejects(f.issues.approve({ auth: f.manager.auth }, waiting.id, randomUUID()), left);
      await assert.rejects(direct(foreman), /recipient has left the Project team/);
      await assert.rejects(db.materialIssue.update({ where: { id: draft.id }, data: { issuedToEmployeeId: foreman } }), /recipient has left the Project team/);
      await assert.rejects(db.materialIssue.update({ where: { id: waiting.id }, data: { postedAt: new Date(), postKey: randomUUID(), postedByUserId: f.manager.user.id } }),
        /recipient has left the Project team/);
    }
    assert.equal(await db.stockTransaction.count({ where: { projectId: f.project.id, movementType: 'MATERIAL_ISSUE' } }), 0, 'no stock moved');
    // Someone never on this team is treated as before.
    await f.issues.create(store, input(f.outsider.employee.id));

    // On the last day the whole journey works: issue, approve, link, then the same person acknowledges.
    await set({ endDate: today, isActive: true });
    await f.issues.approve({ auth: f.manager.auth }, waiting.id, randomUUID());
    const posted = await f.issues.get(f.store.auth, waiting.id);
    const request = await f.service.create(store, f.input('1.0000'));
    const document = await f.upload(request.id);
    const version = async () => (await db.materialRequest.findUniqueOrThrow({ where: { id: request.id } })).version;
    const line = await db.materialRequestLine.findFirstOrThrow({ where: { requestId: request.id } });
    await f.service.link(store, request.id, { requestKey: randomUUID(), expectedVersion: await version(), requestLineId: line.id, materialIssueItemId: posted.items[0]!.id, reason: 'Issued' });
    const link = await db.materialRequestIssueLink.findFirstOrThrow({ where: { requestId: request.id } });
    await f.service.acknowledge(store, request.id, { requestKey: randomUUID(), expectedVersion: await version(), issueLinkId: link.id, recipientEmployeeId: foreman,
      issuerEmployeeId: f.store.employee.id, receivedAt: new Date().toISOString(), documentId: document.id, signedEvidenceConfirmed: true, supersedesReceiptId: null, reason: 'Received' });
    assert.equal(await db.materialRequestReceipt.count({ where: { requestId: request.id, recipientEmployeeId: foreman } }), 1);
  } finally {
    await db.$disconnect();
    if (oldStorage === undefined) delete process.env.STORAGE_ROOT; else process.env.STORAGE_ROOT = oldStorage;
    await rm(storage, { recursive: true, force: true });
  }
});
