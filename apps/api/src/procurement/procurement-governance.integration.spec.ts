import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import test from 'node:test';

import { PrismaService } from '../prisma/prisma.service';

test('SYS_ADMIN PR cancellation remediation removes only the legacy technical-role grant', async () => {
  const prisma = new PrismaService();
  await prisma.$connect();

  const suffix = randomUUID().slice(0, 12);
  const rollback = new Error('ROLLBACK_SYNTHETIC_REMEDIATION_FIXTURE');
  const migrationSql = readFileSync(
    resolve(
      process.cwd(),
      'prisma/migrations/20260927154500_v0_3_b_sys_admin_pr_cancel_remediation/migration.sql',
    ),
    'utf8',
  );

  try {
    // Exercise the exact historical SQL on the current migrated schema, but
    // roll back the entire synthetic fixture and its catalog-wide remediation.
    // Do not delete a Company or its mandatory XP authority epoch separately.
    await assert.rejects(
      prisma.$transaction(async (tx) => {
        const permission = await tx.permission.findUniqueOrThrow({
          where: { permissionCode: 'procurement.pr.cancel' },
          select: { id: true },
        });

        const company = await tx.company.create({
          data: {
            companyCode: 'GOV-' + suffix,
            companyName: 'Governance Remediation ' + suffix,
          },
        });

        const systemAdmin = await tx.role.create({
          data: {
            companyId: company.id,
            roleCode: 'SYS_ADMIN',
            roleName: 'System Administrator',
          },
        });
        const procurementManager = await tx.role.create({
          data: {
            companyId: company.id,
            roleCode: 'PROCUREMENT_MANAGER',
            roleName: 'Procurement Manager',
          },
        });

        await tx.rolePermission.createMany({
          data: [
            {
              roleId: systemAdmin.id,
              permissionId: permission.id,
            },
            {
              roleId: procurementManager.id,
              permissionId: permission.id,
            },
          ],
        });

        assert.equal(
          await tx.rolePermission.count({
            where: {
              permissionId: permission.id,
              roleId: { in: [systemAdmin.id, procurementManager.id] },
            },
          }),
          2,
          'Legacy setup must contain both technical and explicit business-role grants before remediation.',
        );

        await tx.$executeRawUnsafe(migrationSql);

        assert.equal(
          await tx.rolePermission.count({
            where: {
              roleId: systemAdmin.id,
              permissionId: permission.id,
            },
          }),
          0,
          'Corrective migration must remove the implicit SYS_ADMIN cancellation grant.',
        );
        assert.equal(
          await tx.rolePermission.count({
            where: {
              roleId: procurementManager.id,
              permissionId: permission.id,
            },
          }),
          1,
          'Corrective migration must preserve explicitly configured business-role cancellation.',
        );
        throw rollback;
      }),
      (error: unknown) => error === rollback,
    );
    assert.equal(await prisma.company.count({ where: { companyCode: 'GOV-' + suffix } }), 0);
  } finally {
    await prisma.$disconnect();
  }
});
