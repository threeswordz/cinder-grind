import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenException } from '@nestjs/common';
import { MasterDataService } from './master-data.service';
import { parseOwnedMasterCreateRow } from './owned-master-create-row';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedUserContext } from '../auth/auth.types';

const target = { identity: 'a'.repeat(32), companyCode: 'SYN_MASTER', companyId: '11111111-1111-4111-8111-111111111111' };
const active = { companyCode: target.companyCode, isActive: true };
const permissions = ['master.customer.manage', 'master.supplier.manage', 'master.uom.manage', 'master.material.manage'];
const auth: AuthenticatedUserContext = {
  companyId: target.companyId, sessionId: 'session', userId: 'actor', email: 'synthetic@example.invalid',
  displayName: 'Fixture actor', roleCodes: ['SYN_ROLE'], permissions, csrfTokenHash: 'synthetic',
};
const url = 'postgresql://fixture:synthetic@127.0.0.1:5432/data_intake_' + target.identity;
async function withEnv<T>(work: () => Promise<T>): Promise<T> {
  const settings: Record<string, string | undefined> = {
    NODE_ENV: 'test', DATA_INTAKE_CANONICAL_IMPORT_TEST: 'YES', DATABASE_URL: url,
    DATA_INTAKE_FIXTURE_DATABASE_URL: url, DATA_INTAKE_PODMAN_SERVER_ADDR: undefined,
    XP_MIGRATION_DATABASE_URL: undefined, DIRECT_URL: undefined,
  };
  const original = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  const apply = (values: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(values)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  };
  apply(settings);
  try { return await work(); } finally { apply(original); }
}
function fixture(options: { badFixture?: boolean; revoked?: boolean; missingPermission?: string; badUom?: boolean; effectiveExpiry?: Date | null } = {}) {
  const order: string[] = [];
  // The database's answer is earlier than the stored session expiry below, as after a confirmed departure.
  const effectiveExpiry = options.effectiveExpiry === undefined ? new Date(Date.now() + 30_000) : options.effectiveExpiry;
  let wanted = 0;
  const recorded: { entityType: string; companyId: string }[] = [];
  const make = (entityType: string) => async ({ data }: { data: { companyId: string } }) => {
    order.push('create:' + entityType);
    assert.equal(data.companyId, target.companyId);
    return { ...data, id: entityType + '-id', isActive: true };
  };
  const tx = {
    // Only the four statements the authority boundary sends; anything else is refused.
    $queryRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
      const text = sql.join('?');
      if (/CASE WHEN current_database\(\)/.test(text)) {
        order.push('fixture+fence');
        assert.match(text, /xp_authority_epoch_shared/);
        assert.doesNotMatch(text, /xp_authority_epoch_advance/);
        return [{ db: options.badFixture ? 'retained' : 'data_intake_' + target.identity, identity: target.identity,
          address: '127.0.0.1', podman_address: null, epoch: options.badFixture ? null : 0n }];
      }
      if (/public\.xp_session_effective_expiry\(/.test(text)) {
        order.push('expiry');
        assert.deepEqual(values, [target.companyId, auth.userId, auth.sessionId]);
        return [{ expiresAt: effectiveExpiry }];
      }
      if (/transaction_timeout'\) AS armed_ms/.test(text)) {
        order.push('clock');
        // The deadline is the database's effective expiry, not the stored session expiry.
        assert.deepEqual(values, [effectiveExpiry!.getTime()]);
        wanted = effectiveExpiry!.getTime() - Date.now();
        return [{ left_ms: String(wanted), armed_ms: '0', elapsed_ms: '0' }];
      }
      if (/^SELECT set_config\('transaction_timeout', \?, true\)$/.test(text)) {
        order.push('bind');
        assert.deepEqual(values, [String(wanted)]);
        return [];
      }
      throw Error('UNEXPECTED_QUERY');
    },
    userSession: { findUnique: async () => {
      order.push('live');
      return { id: auth.sessionId, csrfTokenHash: auth.csrfTokenHash, revokedAt: options.revoked ? new Date() : null,
        expiresAt: new Date(Date.now() + 60_000), user: { id: auth.userId, companyId: auth.companyId, isActive: true,
          email: auth.email, displayName: auth.displayName, company: { id: auth.companyId, isActive: true }, employee: null,
          userRoles: [{ companyId: auth.companyId, role: { companyId: auth.companyId, isActive: true, roleCode: 'SYN_ROLE',
            rolePermissions: permissions.filter(x => x !== options.missingPermission).map(permissionCode => ({ permission: { permissionCode } })) } }],
        } };
    } },
    company: { findFirst: async ({ where }: { where: Record<string, unknown> }) => {
      order.push('company'); assert.deepEqual(where, { id: target.companyId, companyCode: target.companyCode, isActive: true, baseCurrencyCode: 'THB' });
      return { id: target.companyId };
    } },
    customer: { create: make('CUSTOMER') }, supplier: { create: make('SUPPLIER') },
    unitOfMeasure: {
      create: make('UNIT_OF_MEASURE'),
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        assert.equal(where.companyId, target.companyId); assert.equal(where.isActive, true);
        if (where.uomCode !== undefined) assert.equal(where.uomCode, 'EA');
        return options.badUom ? null : { id: 'uom-id' };
      },
    },
    material: { create: make('MATERIAL') },
  };
  const prisma = { $transaction: async <T>(fn: (client: typeof tx) => Promise<T>, config: { isolationLevel: string }) => {
    assert.equal(config.isolationLevel, 'Serializable');
    try { const result = await fn(tx); order.push('commit'); return result; }
    catch (error) { recorded.length = 0; order.push('rollback'); throw error; }
  } } as unknown as PrismaService;
  const audit = { record: async (event: { entityType: string; auth: AuthenticatedUserContext }, client: unknown) => {
    assert.equal(client, tx); assert.equal(event.auth.companyId, target.companyId);
    assert.equal(event.auth.userId, auth.userId); order.push('audit:' + event.entityType);
    recorded.push({ entityType: event.entityType, companyId: event.auth.companyId });
  } } as unknown as AuditService;
  return { service: new MasterDataService(prisma, audit), tx, order, recorded };
}

test('canonical mapped row rejects unsupported, inactive, foreign, noncanonical and extra fields', () => {
  const row = { ...active, supplierCode: 'S1', supplierName: 'Supplier', shortName: null };
  assert.equal(parseOwnedMasterCreateRow('supplier', row, target.companyCode).kind, 'supplier');
  for (const change of [{ companyCode: 'SYN_FOREIGN' }, { isActive: false }, { supplierCode: 's1' }, { supplierName: ' Supplier ' }, { email: 'extra' }]) {
    assert.throws(() => parseOwnedMasterCreateRow('supplier', { ...row, ...change }, target.companyCode));
  }
  assert.throws(() => parseOwnedMasterCreateRow('employee', active, target.companyCode));
  assert.throws(() => parseOwnedMasterCreateRow('project', active, target.companyCode));
});
test('one fixture-bound shared authority transaction reuses all four canonical audited inserts', () => withEnv(async () => {
  const f = fixture();
  await f.service.withOwnedCanonicalMasterCreateTransaction({ auth }, target, async ({ tx, canonicalCreate }) => {
    assert.equal(tx, f.tx);
    assert.deepEqual(await canonicalCreate('customer', { ...active, customerCode: 'C1', customerName: 'Customer' }), { created: true });
    await canonicalCreate('supplier', { ...active, supplierCode: 'S1', supplierName: 'Supplier', shortName: null });
    await canonicalCreate('uom', { ...active, uomCode: 'EA', uomName: 'Each', decimalPlaces: 0 });
    await canonicalCreate('material', { ...active, materialCode: 'M1', materialName: 'Material', description: null, defaultUomCode: 'EA', materialCategory: null });
  });
  assert.deepEqual(f.order, ['fixture+fence', 'live', 'expiry', 'company', 'create:CUSTOMER', 'audit:CUSTOMER',
    'create:SUPPLIER', 'audit:SUPPLIER', 'create:UNIT_OF_MEASURE', 'audit:UNIT_OF_MEASURE', 'create:MATERIAL', 'audit:MATERIAL', 'clock', 'bind', 'commit']);
  assert.equal(f.recorded.length, 4);
}));
test('bad fixture and revoked session deny before any business write', () => withEnv(async () => {
  for (const options of [{ badFixture: true }, { revoked: true }]) {
    const f = fixture(options);
    await assert.rejects(f.service.withOwnedCanonicalMasterCreateTransaction({ auth }, target, async () => { throw Error('unexpected callback'); }));
    assert.equal(f.recorded.length, 0);
    assert.ok(!f.order.some(x => x.startsWith('create:') || x === 'company'));
    assert.equal(f.order.at(-1), 'rollback');
  }
}));
test('fresh per-kind permission and active scoped UOM guard roll back earlier writes on failure', () => withEnv(async () => {
  for (const options of [{ missingPermission: 'master.material.manage' }, { badUom: true }]) {
    const f = fixture(options);
    await assert.rejects(f.service.withOwnedCanonicalMasterCreateTransaction({ auth }, target, async ({ canonicalCreate }) => {
      await canonicalCreate('supplier', { ...active, supplierCode: 'S1', supplierName: 'Supplier', shortName: null });
      await canonicalCreate('material', { ...active, materialCode: 'M1', materialName: 'Material', description: null, defaultUomCode: 'EA', materialCategory: null });
    }));
    assert.ok(f.order.includes('audit:SUPPLIER'));
    assert.ok(!f.order.includes('create:MATERIAL'));
    assert.equal(f.recorded.length, 0);
    assert.equal(f.order.at(-1), 'rollback');
  }
}));
test('no or past effective session expiry denies before any business write', () => withEnv(async () => {
  for (const effectiveExpiry of [null, new Date(Date.now() - 1_000)]) {
    const f = fixture({ effectiveExpiry });
    await assert.rejects(f.service.withOwnedCanonicalMasterCreateTransaction({ auth }, target, async () => { throw Error('unexpected callback'); }),
      (error: unknown) => error instanceof ForbiddenException && (error.getResponse() as { code?: string }).code === 'XP_AUTHORITY_DENIED');
    assert.deepEqual(f.order, ['fixture+fence', 'live', 'expiry', 'rollback']);
    assert.equal(f.recorded.length, 0);
    await assert.rejects(f.tx.$queryRaw(['SELECT 1'] as unknown as TemplateStringsArray), /UNEXPECTED_QUERY/);
  }
}));
