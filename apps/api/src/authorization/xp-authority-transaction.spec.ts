import assert from 'node:assert/strict';
import test from 'node:test';

import { AuthenticatedUserContext } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { withXpAuthorityRead } from './xp-authority-transaction';

const request: AuthenticatedUserContext = {
  sessionId: '00000000-0000-0000-0000-000000000001',
  userId: '00000000-0000-0000-0000-000000000002',
  companyId: '00000000-0000-0000-0000-000000000003',
  email: 'synthetic@example.invalid',
  displayName: 'Synthetic',
  roleCodes: ['CHECKER', 'REMOVED'],
  permissions: ['receiving.check', 'projects.access_all'],
  csrfTokenHash: 'synthetic',
};

function fixture() {
  const order: string[] = [];
  const session = {
    revokedAt: null as Date | null,
    expiresAt: new Date(Date.now() + 60_000),
    user: {
      id: request.userId,
      companyId: request.companyId,
      isActive: true,
      email: request.email,
      displayName: request.displayName,
      company: { id: request.companyId, isActive: true },
      employee: { id: 'synthetic-employee', companyId: request.companyId, isActive: true },
      userRoles: [{
        companyId: request.companyId,
        role: {
          companyId: request.companyId,
          isActive: true,
          roleCode: 'CHECKER',
          rolePermissions: [
            { permission: { permissionCode: 'receiving.check' } },
            { permission: { permissionCode: 'new.permission' } },
          ],
        },
      }, {
        companyId: request.companyId,
        role: {
          companyId: request.companyId,
          isActive: true,
          roleCode: 'NEW_ROLE',
          rolePermissions: [],
        },
      }],
    },
  };
  let fenceError: Error | undefined;
  let epochRows: { epoch: bigint }[] = [{ epoch: 3n }];
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray, cid: string) => {
      order.push('fence');
      assert.match(sql.join('?'), /xp_authority_epoch_shared/);
      assert.equal(cid, request.companyId);
      if (fenceError) throw fenceError;
      return epochRows;
    },
    userSession: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        order.push('resolve');
        assert.equal(where.id, request.sessionId);
        return session;
      },
    },
  };
  const prisma = {
    $transaction: async <T>(
      callback: (client: typeof tx) => Promise<T>,
      options: { isolationLevel: string },
    ) => {
      assert.equal(options.isolationLevel, 'Serializable');
      try {
        const result = await callback(tx);
        order.push('commit');
        return result;
      } catch (error) {
        order.push('rollback');
        throw error;
      }
    },
  } as unknown as PrismaService;
  return {
    prisma, session, tx, order,
    failFence(error: Error) { fenceError = error; },
    omitEpoch() { epochRows = []; },
  };
}

test('fence precedes fresh authority and original capabilities can only narrow', async () => {
  const f = fixture();
  const result = await withXpAuthorityRead(f.prisma, request, async ({ tx, auth, epoch }) => {
    f.order.push('work');
    assert.equal(tx, f.tx);
    assert.equal(epoch, 3n);
    assert.deepEqual(auth.permissions, ['receiving.check']);
    assert.deepEqual(auth.roleCodes, ['CHECKER']);
    assert.equal(auth.userId, request.userId);
    return 'detached';
  });
  assert.equal(result, 'detached');
  assert.deepEqual(f.order, ['fence', 'resolve', 'work', 'commit']);
});

test('denies revoked, expired, inactive, mismatched or cross-company authority before work', async () => {
  const cases: ((f: ReturnType<typeof fixture>) => void)[] = [
    (f) => { f.session.revokedAt = new Date(); },
    (f) => { f.session.expiresAt = new Date(0); },
    (f) => { f.session.user.isActive = false; },
    (f) => { f.session.user.company.isActive = false; },
    (f) => { f.session.user.employee.isActive = false; },
    (f) => { f.session.user.employee.companyId = 'wrong'; },
    (f) => { f.session.user.id = 'wrong'; },
    (f) => { f.session.user.companyId = 'wrong'; },
    (f) => { f.session.user.userRoles[0]!.companyId = 'wrong'; },
    (f) => { f.session.user.userRoles[0]!.role.companyId = 'wrong'; },
  ];
  for (const alter of cases) {
    const f = fixture();
    alter(f);
    await assert.rejects(withXpAuthorityRead(f.prisma, request, async () => {
      assert.fail('Denied authority reached work');
    }), { name: 'ForbiddenException' });
    assert.deepEqual(f.order, ['fence', 'resolve', 'rollback']);
  }
});

test('missing fence fails closed and serialization failure propagates without work or retry', async () => {
  const missing = fixture();
  missing.omitEpoch();
  await assert.rejects(withXpAuthorityRead(missing.prisma, request, async () => {
    assert.fail('Missing fence reached work');
  }), { name: 'ForbiddenException' });
  assert.deepEqual(missing.order, ['fence', 'rollback']);
  const stale = fixture();
  const conflict = Object.assign(new Error('serialization failure'), { code: '40001' });
  stale.failFence(conflict);
  await assert.rejects(withXpAuthorityRead(stale.prisma, request, async () => {
    assert.fail('Stale fence reached work');
  }), (error) => error === conflict);
  assert.deepEqual(stale.order, ['fence', 'rollback']);
});

test('wall-clock expiry before returning work forces transaction rollback', async (t) => {
  const f = fixture();
  const now = Date.now();
  f.session.expiresAt = new Date(now + 1_000);
  const clock = t.mock.method(Date, 'now', () => now);
  await assert.rejects(withXpAuthorityRead(f.prisma, request, async () => {
    f.order.push('work');
    clock.mock.mockImplementation(() => now + 1_000);
    return 'must not escape';
  }), { name: 'ForbiddenException' });
  assert.deepEqual(f.order, ['fence', 'resolve', 'work', 'rollback']);
});
