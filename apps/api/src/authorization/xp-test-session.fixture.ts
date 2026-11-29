// Integration-test fixture only: use exclusively with synthetic disposable
// test Companies/users. Never call from runtime routes or retained/Production DB.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';

export async function persistXpTestSession(prisma: PrismaService, auth: AuthenticatedUserContext) {
  const permissionCodes = [...new Set(auth.permissions)];
  const permissions = await prisma.permission.findMany({ where: { permissionCode: { in: permissionCodes } } });
  assert.equal(permissions.length, permissionCodes.length, 'Test permission catalog must already be seeded');
  const roleCode = 'XP_TEST_' + randomUUID();
  const role = await prisma.role.create({ data: {
    companyId: auth.companyId, roleCode, roleName: 'Synthetic XP integration test',
  }});
  await prisma.userRole.create({ data: { companyId: auth.companyId, userId: auth.userId, roleId: role.id } });
  await prisma.rolePermission.createMany({ data: permissions.map(p => ({ roleId: role.id, permissionId: p.id })) });
  await prisma.userSession.create({ data: {
    id: auth.sessionId, userId: auth.userId, tokenHash: randomBytes(32).toString('hex'),
    csrfTokenHash: auth.csrfTokenHash, expiresAt: new Date(Date.now() + 3_600_000),
  }});
  return { ...auth, roleCodes: [roleCode] };
}
