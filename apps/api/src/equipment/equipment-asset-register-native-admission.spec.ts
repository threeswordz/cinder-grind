import assert from 'node:assert/strict';
import test from 'node:test';
import { assertAssetFixtureEnvironment, assertAssetFixtureIdentity, type AssetFixtureIdentity } from './equipment-asset-register-native-admission';

const env = { GITHUB_ACTIONS: 'true', M4_NON_PRODUCTION_CONFIRMED: 'YES',
  DATABASE_URL: 'postgresql://fixture:synthetic@localhost:5432/erp_m4_jai_asset?schema=public' };
const row: AssetFixtureIdentity = { database: 'erp_m4_jai_asset', version: '170011',
  owner: true, sameRole: true, replication: 'origin', guardEnabled: true, companies: 0, users: 0 };
const hold = { message: 'JAI_ASSET_DISPOSABLE_DB_ONLY' };
test('fixture guard accepts only the existing CI-specific disposable URL contract', () => {
  assert.doesNotThrow(() => assertAssetFixtureEnvironment(env));
  for (const change of [{ GITHUB_ACTIONS: undefined }, { M4_NON_PRODUCTION_CONFIRMED: 'NO' },
    { NODE_ENV: 'production' }, { DATABASE_URL: undefined }]) {
    assert.throws(() => assertAssetFixtureEnvironment({ ...env, ...change }), hold);
  }
});
test('fixture guard rejects alternate transport, target, schema and connection overrides', () => {
  for (const DATABASE_URL of ['not-a-url', 'https://localhost/erp_m4_jai_asset',
    'postgres://remote.invalid/erp_m4_jai_asset', 'postgres://localhost/construction_erp',
    'postgres://localhost/erp_m4_jai_asset?schema=private',
    'postgres://localhost/erp_m4_jai_asset?schema=public&schema=public',
    'postgres://localhost/erp_m4_jai_asset?host=remote.invalid',
    'postgres://localhost/erp_m4_jai_asset#fragment']) {
    assert.throws(() => assertAssetFixtureEnvironment({ ...env, DATABASE_URL }), hold);
  }
});
test('fixture guard requires exact server identity and original enabled authority trigger', () => {
  assert.doesNotThrow(() => assertAssetFixtureIdentity([row]));
  for (const change of [{ database: 'retained' }, { version: '170010' }, { owner: false },
    { sameRole: false }, { replication: 'replica' }, { guardEnabled: false }]) {
    assert.throws(() => assertAssetFixtureIdentity([{ ...row, ...change }]), hold);
  }
  assert.throws(() => assertAssetFixtureIdentity([]), hold);
  assert.throws(() => assertAssetFixtureIdentity([row, row]), hold);
});
test('fixture guard refuses even one existing Company or User before any fixture write', () => {
  assert.throws(() => assertAssetFixtureIdentity([{ ...row, companies: 1 }]), hold);
  assert.throws(() => assertAssetFixtureIdentity([{ ...row, users: 1 }]), hold);
});
