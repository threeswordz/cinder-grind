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

test('login and payment trigger reads and rate-limit DML are mandatory, not grantable', () => {
  assert.throws(()=>assertXpRuntimeRoleResult([{...safe,loginPaymentAccess:false}]),/loginPaymentAccess/);
  const sql=xpRuntimeRoleSql.sql;
  const operations=sql.match(/login_payment_operations\(name, privilege\) AS \(VALUES([\s\S]*?)\n  \),/)?.[1];
  assert.ok(operations);
  const actual=[...operations.matchAll(/\('([a-z_]+)','([A-Z]+)'\)/g)].map(m=>m[1]+':'+m[2]).sort();
  assert.deepEqual(actual,[
    'login_rate_limit_buckets:SELECT','login_rate_limit_buckets:INSERT',
    'login_rate_limit_buckets:UPDATE','login_rate_limit_buckets:DELETE',
    ...['hr_departures','ledger_entries','payment_cheques','payment_plan_instalments','payment_plans',
       'supplier_advance_events','supplier_advances'].map(name=>name+':SELECT'),
  ].sort());
  assert.match(sql,/NOT EXISTS \(SELECT 1 FROM login_payment_oids WHERE oid IS NULL\s+OR NOT pg_catalog.has_table_privilege\(session_user,oid,privilege\)\s+OR pg_catalog.has_table_privilege\(session_user,oid,privilege\|\|' WITH GRANT OPTION'\)\) AS "loginPaymentAccess"/);
});

test('the departure cutoff helper must be executable, never by PUBLIC or with grant option', () => {
  assert.match(xpRuntimeRoleSql.sql, /\('public\.xp_session_effective_expiry\(uuid,uuid,uuid\)',true\)/);
});

test('the commit binding must be executable and its triggers present, with their trigger functions closed', () => {
  const sql = xpRuntimeRoleSql.sql;
  assert.match(sql, /\('public\.xp_access_cutoff_bind\(uuid,uuid,uuid\)',true\)/);
  for (const [table, name] of [['users', 'hr_departure_relink_cap'], ['hr_departures', 'hr_departure_confirm_hold']]) {
    assert.ok(sql.includes(`('public.${name}()',false)`), name);
    assert.ok(sql.includes(`to_regclass('public.${table}'), '${name}', 'public.${name}()'`), name);
  }
});
