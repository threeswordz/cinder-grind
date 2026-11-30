import assert from 'node:assert/strict';
import test from 'node:test';
import { assertXpRuntimeRole, assertXpRuntimeRoleResult, xpRuntimeRoleChecks, xpRuntimeRoleSql } from './xp-runtime-role-preflight';

const safe = Object.fromEntries(xpRuntimeRoleChecks.map(key=>[key,true]));
test('role admission requires every catalog predicate explicitly true', () => {
  assert.doesNotThrow(()=>assertXpRuntimeRoleResult([safe]));
  for(const key of xpRuntimeRoleChecks) {
    assert.throws(()=>assertXpRuntimeRoleResult([{...safe,[key]:false}]),new RegExp(key));
    assert.throws(()=>assertXpRuntimeRoleResult([{...safe,[key]:undefined}]),new RegExp(key));
  }
  assert.throws(()=>assertXpRuntimeRoleResult([]),/ambiguous/);
  assert.throws(()=>assertXpRuntimeRoleResult([safe,safe]),/ambiguous/);
});
test('actual connection catalog query must return a complete result; connection error propagates', async () => {
  const good = { async $queryRaw<T>(query: unknown): Promise<T> { assert.equal(query,xpRuntimeRoleSql); return [safe] as T; } };
  await assertXpRuntimeRole(good);
  const failure = new Error('connection failure');
  await assert.rejects(assertXpRuntimeRole({async $queryRaw<T>():Promise<T>{throw failure}}), error=>error===failure);
});
