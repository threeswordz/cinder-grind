import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesOwnedMasterFixture, ownedMasterFixtureAddress, type OwnedMasterCreateTarget } from './owned-master-create-fixture';

const target: OwnedMasterCreateTarget = {
  identity: 'a'.repeat(32), companyCode: 'SYN_MASTER', companyId: '11111111-1111-4111-8111-111111111111',
};
const url = 'postgresql://fixture:synthetic@127.0.0.1:5432/data_intake_' + target.identity + '?schema=public';
const env = { NODE_ENV: 'test', DATA_INTAKE_CANONICAL_IMPORT_TEST: 'YES', DATABASE_URL: url, DATA_INTAKE_FIXTURE_DATABASE_URL: url };
test('owned master create requires exact test opt-in, fixture URL and synthetic scope', () => {
  assert.equal(ownedMasterFixtureAddress(target, env), '127.0.0.1');
  for (const change of [
    { NODE_ENV: 'production' }, { DATA_INTAKE_CANONICAL_IMPORT_TEST: 'NO' },
    { DATABASE_URL: url + '#other' }, { DIRECT_URL: 'unused' }, { XP_MIGRATION_DATABASE_URL: 'unused' },
    { DATABASE_URL: 'postgresql://fixture:synthetic@127.0.0.1:5432/retained', DATA_INTAKE_FIXTURE_DATABASE_URL: 'postgresql://fixture:synthetic@127.0.0.1:5432/retained' },
    { DATA_INTAKE_PODMAN_SERVER_ADDR: '8.8.8.8' },
  ]) assert.equal(ownedMasterFixtureAddress(target, { ...env, ...change }), null);
  for (const change of [{ companyCode: 'REAL_COMPANY' }, { identity: 'wrong' }, { companyId: 'wrong' }]) {
    assert.equal(ownedMasterFixtureAddress({ ...target, ...change }, env), null);
  }
});
test('requires exact database marker and independently pinned private Podman address', () => {
  const proof = { db: 'data_intake_' + target.identity, identity: target.identity, address: '127.0.0.1', podman_address: null };
  assert.equal(matchesOwnedMasterFixture(target, '127.0.0.1', [proof]), true);
  assert.equal(matchesOwnedMasterFixture(target, '127.0.0.1', []), false);
  assert.equal(matchesOwnedMasterFixture(target, '127.0.0.1', [proof, proof]), false);
  for (const changed of [{ db: 'retained' }, { identity: 'wrong' }, { address: '127.0.0.2' }]) {
    assert.equal(matchesOwnedMasterFixture(target, '127.0.0.1', [{ ...proof, ...changed }]), false);
  }
  assert.equal(ownedMasterFixtureAddress(target, { ...env, DATA_INTAKE_PODMAN_SERVER_ADDR: '10.0.2.42' }), '10.0.2.42');
  assert.equal(matchesOwnedMasterFixture(target, '10.0.2.42', [{ ...proof, address: '10.0.2.42' }]), false);
  assert.equal(matchesOwnedMasterFixture(target, '10.0.2.42', [{ ...proof, address: '10.0.2.42', podman_address: '10.0.2.42' }]), true);
});
