import assert from 'node:assert/strict';
import test from 'node:test';
import {proveXpRestrictedNativeIdentity as prove} from './xp-restricted-native-identity.ts';
const identity='a'.repeat(32),port=55432;
const row=(role='postgres')=>({name:'receiving_'+identity,identity,version:'170011',address:'127.0.0.1',port,databaseOid:'16384',serverStarted:'2026-12-03 12:00:00+00',login:role,effectiveRole:role,primary:true});
const tx=(rows)=>({$queryRaw:async(sql,...args)=>{assert.match(sql.join('?'),/server_version_num/);assert.match(sql.join('?'),/pg_postmaster_start_time/);assert.deepEqual(args,[]);return rows;}});
test('owner and actual restricted login must match the exact native database identity',async()=>{
 const owner=await prove(tx([row()]),identity,port,'postgres');assert.ok(Object.isFrozen(owner));
 const runtime=await prove(tx([row('xp_fixture_runtime')]),identity,port,'xp_fixture_runtime',owner);assert.equal(runtime.login,'xp_fixture_runtime');
});
test('wrong patch version, address, port, database marker, login, effective role or standby denies',async()=>{
 for(const patch of [{version:'170110'},{version:'170010'},{address:'10.0.0.1'},{port:5432},{name:'postgres'},{identity:null},{effectiveRole:'owner'},{login:'owner'},{primary:false},{databaseOid:'0'},{serverStarted:''}])await assert.rejects(prove(tx([{...row(),...patch}]),identity,port,'postgres'),/HOLD/);
});
test('runtime cannot substitute a different cluster startup or database OID with matching name and port',async()=>{
 const owner=await prove(tx([row()]),identity,port,'postgres');
 for(const patch of [{databaseOid:'16385'},{serverStarted:'different'},{login:'postgres'}])await assert.rejects(prove(tx([{...row('xp_fixture_runtime'),...patch}]),identity,port,'xp_fixture_runtime',owner),/HOLD/);
});
test('invalid inputs or ambiguous row proof fail closed',async()=>{
 for(const rows of [[],[row(),row()]])await assert.rejects(prove(tx(rows),identity,port,'postgres'),/HOLD/);
 await assert.rejects(prove(tx([row()]),'bad',port,'postgres'),/HOLD/);await assert.rejects(prove(tx([row()]),identity,0,'postgres'),/HOLD/);
 await assert.rejects(prove(tx([row('xp_fixture_runtime')]),identity,port,'xp_fixture_runtime'),/HOLD/);
});
