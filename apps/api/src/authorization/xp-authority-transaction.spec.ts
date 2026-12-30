import assert from 'node:assert/strict';
import test from 'node:test';

import { AuthenticatedUserContext } from '../auth/auth.types';
import { requestContext, setRequestActor } from '../auth/request-actor';
import { PrismaService } from '../prisma/prisma.service';
import { sha256Hex } from '../auth/crypto.util';
import { revokeXpSecurityUsers, withXpAuthorityAdminWrite, withXpAuthorityRead, withXpCheckCredentials } from './xp-authority-transaction';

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

function fixture(fence: 'shared' | 'advance' = 'shared') {
  const order: string[] = [];
  const session = {
    id: request.sessionId,
    csrfTokenHash: request.csrfTokenHash,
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
  // The database clock and the transaction's own time limit, for the commit deadline.
  const clock = { left: undefined as number | undefined, armed: 0, elapsed: 5 }, limits: string[] = [];
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray, cid: string) => {
      // The database answers for the session expiry and departure cutoff; the fixture session has no departure.
      if (sql.join('?').includes('xp_session_effective_expiry')) return [{ expiresAt: session.expiresAt }];
      if (sql.join('?').includes('transaction_timestamp()')) return [{ left_ms: String(clock.left ?? Number(cid) - Date.now()), armed_ms: String(clock.armed), elapsed_ms: String(clock.elapsed) }];
      if (sql.join('?').includes("set_config('transaction_timeout'")) { limits.push(sql.join('?').includes("'0'") ? '0' : cid); return []; }
      order.push('fence');
      assert.ok(sql.join('?').includes('xp_authority_epoch_' + fence));
      assert.equal(cid, request.companyId);
      if (fenceError) throw fenceError;
      return epochRows;
    },
    userSession: {
      findUnique: async ({ where }: { where: { id?: string; tokenHash?: string } }): Promise<typeof session | null> => {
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
    prisma, session, tx, order, clock, limits,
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

test('admin writer advances fence first, revalidates permission, and does not require an Employee', async () => {
  const f = fixture('advance');
  f.session.user.employee.isActive = false;
  f.session.user.userRoles[0]!.role.rolePermissions.push({ permission: { permissionCode: 'admin.users.manage' } });
  const admin = { ...request, permissions: ['admin.users.manage'] };
  await withXpAuthorityAdminWrite(f.prisma, admin, 'admin.users.manage', async ({ auth }) => {
    f.order.push('write');
    assert.deepEqual(auth.permissions, ['admin.users.manage']);
  });
  assert.deepEqual(f.order, ['fence', 'resolve', 'write', 'commit']);
});

test('admin writer denies lost or newly acquired permission before mutations', async () => {
  for (const original of [[], ['admin.users.manage']]) {
    const f = fixture('advance');
    if (!original.length) {
      f.session.user.userRoles[0]!.role.rolePermissions.push({ permission: { permissionCode: 'admin.users.manage' } });
    }
    await assert.rejects(withXpAuthorityAdminWrite(
      f.prisma, { ...request, permissions: original }, 'admin.users.manage',
      async () => { assert.fail('Denied admin reached writer'); },
    ), { name: 'ForbiddenException' });
    assert.deepEqual(f.order, ['fence', 'resolve', 'rollback']);
  }
});

test('security revocation links exact audit ID and invalidates even with zero live sessions', async () => {
  const calls: string[] = [];
  const event = '00000000-0000-4000-8000-000000000010';
  const target = request.userId;
  const tx = {
    user: { findFirst: async ({ where }: { where: { id: string; companyId: string } }) => {
      calls.push('target');
      assert.deepEqual(where, { id: target, companyId: request.companyId });
      return { id: target };
    }},
    userSession: { updateMany: async ({ where }: { where: Record<string, unknown> }) => {
      calls.push('sessions');
      assert.deepEqual(where, { userId: target, revokedAt: null });
      return { count: 0 };
    }},
    $queryRaw: async (query: TemplateStringsArray, ...values: unknown[]) => {
      const sql = query.join('?');
      if (sql.includes('INSERT INTO public.audit_logs')) {
        calls.push('audit');
        assert.match(sql, /'XP_SECURITY_REVOCATION'/);
        assert.match(sql, /transaction_timestamp\(\)/);
        assert.match(sql, /xmin = pg_current_xact_id\(\)::xid/);
        assert.deepEqual(values, [request.companyId, request.userId, target, 'PASSWORD_RESET', null]);
        return [{ id: event, sameTransaction: true, exactTime: true }];
      }
      calls.push('proof');
      assert.match(sql, /xp_check_security_invalidate/);
      assert.deepEqual(values, [request.companyId, target, event]);
      return [{ count: 1n }];
    },
  } as unknown as import('@prisma/client').Prisma.TransactionClient;
  await revokeXpSecurityUsers(tx, request, [target, target], 'PASSWORD_RESET');
  assert.deepEqual(calls, ['target', 'audit', 'sessions', 'proof']);
});

test('security revocation rejects missing or inexact database provenance before session writes', async () => {
  for (const rows of [
    [],
    [{ id: request.userId, sameTransaction: false, exactTime: true }],
    [{ id: request.userId, sameTransaction: true, exactTime: false }],
    [{ id: request.userId, sameTransaction: true, exactTime: true }, { id: request.userId, sameTransaction: true, exactTime: true }],
  ]) {
    let reads = 0;
    const tx = {
      user: { findFirst: async () => ({ id: request.userId }) },
      $queryRaw: async (query: TemplateStringsArray) => {
        reads++;
        assert.match(query.join('?'), /INSERT INTO public.audit_logs/);
        return rows;
      },
      userSession: { updateMany: async () => assert.fail('Invalid provenance reached session writes') },
    } as unknown as import('@prisma/client').Prisma.TransactionClient;
    await assert.rejects(revokeXpSecurityUsers(tx, request, [request.userId], 'PASSWORD_RESET', 'synthetic-correlation'));
    assert.equal(reads, 1);
  }
});

test('isolated CHECK resolves identity and current grants after the Company fence', async () => {
  const f = fixture();
  const credentials = { companyId: request.companyId, sessionToken: 'A'.repeat(43), csrfToken: 'B'.repeat(43) };
  const permissions = ['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view'];
  f.session.user.userRoles[0]!.role.roleCode = 'PROCUREMENT_OFFICER';
  f.session.user.userRoles[0]!.role.rolePermissions = permissions.map(permissionCode => ({permission:{permissionCode}}));
  f.tx.userSession.findUnique = async ({where}) => {
    f.order.push('resolve');
    assert.deepEqual(where, {tokenHash: sha256Hex(credentials.sessionToken)});
    return {...f.session, id: request.sessionId, csrfTokenHash: sha256Hex(credentials.csrfToken)};
  };
  await withXpCheckCredentials(f.prisma, Object.assign({},credentials,{roleCodes:['SYS_ADMIN'],userId:'forged'}), async ({tx, auth, epoch}) => {
    f.order.push('work');
    assert.equal(tx, f.tx);
    assert.equal(epoch, 3n);
    assert.equal(auth.userId, request.userId);
    assert.equal(auth.sessionId, request.sessionId);
    assert.deepEqual(auth.roleCodes,['NEW_ROLE','PROCUREMENT_OFFICER']);
    assert.deepEqual(auth.permissions,[...permissions].sort());
  });
  assert.deepEqual(f.order,['fence','resolve','work','commit']);
});

test('isolated CHECK rejects wrong token, rotated CSRF, wrong Company, revoked or insufficient authority', async () => {
  const credentials = { companyId: request.companyId, sessionToken: 'A'.repeat(43), csrfToken: 'B'.repeat(43) };
  const permissions = ['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view'];
  for (const scenario of ['token','csrf','company','revoked','employee','role','permission','assignment']) {
    const f = fixture();
    f.session.user.userRoles[0]!.role.roleCode = 'PROCUREMENT_OFFICER';
    f.session.user.userRoles[0]!.role.rolePermissions = permissions.map(permissionCode => ({permission:{permissionCode}}));
    if(scenario==='company')f.session.user.companyId='other';
    if(scenario==='revoked')f.session.revokedAt=new Date();
    if(scenario==='employee')f.session.user.employee.isActive=false;
    if(scenario==='role')f.session.user.userRoles[0]!.role.isActive=false;
    if(scenario==='permission')f.session.user.userRoles[0]!.role.rolePermissions.pop();
    if(scenario==='assignment')f.session.user.userRoles[0]!.companyId='other';
    f.tx.userSession.findUnique = async ({where}) => {
      f.order.push('resolve');
      assert.deepEqual(where,{tokenHash:sha256Hex(credentials.sessionToken)});
      return scenario==='token'?null:{...f.session,id:request.sessionId,csrfTokenHash:sha256Hex(scenario==='csrf'?'C'.repeat(43):credentials.csrfToken)};
    };
    await assert.rejects(withXpCheckCredentials(f.prisma,credentials,async()=>assert.fail('Denied CHECK reached work')),{name:'ForbiddenException'},scenario);
    assert.deepEqual(f.order,['fence','resolve','rollback'],scenario);
  }
  const f=fixture();
  await assert.rejects(withXpCheckCredentials(f.prisma,{...credentials,sessionToken:'invalid'},async()=>assert.fail('Malformed CHECK reached work')),{name:'ForbiddenException'});
  assert.deepEqual(f.order,[]);
});

test('a caller outside a request is bound as the last statement; its own request transaction binds instead', async () => {
  const outside = fixture();
  await withXpAuthorityRead(outside.prisma, request, async () => { assert.deepEqual(outside.limits, []); });
  assert.equal(outside.limits.length, 1);
  assert.ok(Number(outside.limits[0]) > 0 && Number(outside.limits[0]) <= 60_000);

  const inRequest = (sessionId: string, run: () => Promise<unknown>) => new Promise<unknown>((resolve, reject) => requestContext(null, null, () => {
    setRequestActor({ companyId: request.companyId, userId: request.userId, sessionId });
    run().then(resolve, reject);
  }));
  const same = fixture();
  await inRequest(request.sessionId, () => withXpAuthorityRead(same.prisma, request, async () => undefined));
  assert.deepEqual(same.limits, []);
  const other = fixture();
  await inRequest('00000000-0000-0000-0000-000000000009', () => withXpAuthorityRead(other.prisma, request, async () => undefined));
  assert.equal(other.limits.length, 1);
});

test('the commit deadline keeps a shorter limit, clears a running timer first, and refuses once passed', async () => {
  const shorter = fixture();
  Object.assign(shorter.clock, { armed: 1_500, elapsed: 400 });
  await withXpAuthorityRead(shorter.prisma, request, async () => undefined);
  assert.deepEqual(shorter.limits, ['0', '1100']);
  const longer = fixture();
  Object.assign(longer.clock, { left: 2_000, armed: 90_000 });
  await withXpAuthorityRead(longer.prisma, request, async () => undefined);
  assert.deepEqual(longer.limits, ['0', '2000']);
  const passed = fixture();
  passed.clock.left = 0;
  await assert.rejects(withXpAuthorityRead(passed.prisma, request, async () => undefined), { name: 'ForbiddenException' });
  assert.deepEqual(passed.order.at(-1), 'rollback');
  assert.deepEqual(passed.limits, []);
});
