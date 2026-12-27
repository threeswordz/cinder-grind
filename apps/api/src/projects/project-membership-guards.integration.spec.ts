import assert from 'node:assert/strict';
import test from 'node:test';

import { storeCoverToday } from '../authorization/store-cover';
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

    await t.test('no guard reads the active flag without the last day', async () => {
      const rows = await db.$queryRaw<{ name: string; source: string }[]>`
        SELECT p.proname AS name, p.prosrc AS source FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prosrc ILIKE '%project_members%'`;
      const undated = rows.filter((row) => !ALREADY_DATED.includes(row.name) &&
        (row.source.match(/"?project_members"?/g) ?? []).length !== (row.source.match(/end_date IS NULL OR \w+\.end_date >= \(now\(\) AT TIME ZONE 'Asia\/Bangkok'\)::date/g) ?? []).length);
      assert.deepEqual(undated.map((row) => row.name), []);
      assert.ok(rows.length >= 21);
    });
  } finally {
    await db.$disconnect();
  }
});
