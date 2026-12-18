import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {allowanceMigration,verifyAllowanceMigration} from './hr-allowance-release-contract.mjs';
import {verifyAllowanceHistoricalIncrement,assertAllowanceNewTableHash,allowanceTable} from './hr-allowance-historical.mjs';
const checksum=verifyAllowanceMigration(readFileSync('apps/api/prisma/migrations/'+allowanceMigration+'/migration.sql'));
const columns=['approval_instance_id','ciphertext','company_id','created_at','earned_month','effective_from','effective_through','employee_id','employment_revision_id','id','maker_user_id','scheduled_pay_date','version'];
const data={migration:[{migration_name:allowanceMigration,checksum,finished:true,rolledBack:false}],tables:[{tablename:allowanceTable}],functions:[{proname:'hr_allowance_source_immutable'},{proname:'hr_allowance_source_insert_guard'}],columns:columns.map(name=>({name})),triggers:['hr_allowance_source_immutable','hr_allowance_source_insert','hr_allowance_source_no_truncate'].map(name=>({name,enabled:'O'})),count:[{count:'0'}],grants:[{count:'0'}]};
const mock=overrides=>({$queryRawUnsafe:async q=>{
 const key=q.includes('_prisma_migrations')?'migration':q.includes('pg_tables')?'tables':q.includes('pg_proc')?'functions':q.includes('information_schema.columns')?'columns':q.includes('pg_trigger')?'triggers':q.includes('aclexplode')?'grants':'count';
 return Object.hasOwn(overrides,key)?overrides[key]:data[key];
}});
const before={migrations:[{migration_name:'prior',checksum:'c'}]};
test('requires exact installed checksum, empty table, guards and owner-only access',async()=>{
 assert.deepEqual(await verifyAllowanceHistoricalIncrement(mock({}),before,true),{present:true});
 for(const bad of [{migration:[{...data.migration[0],checksum:'bad'}]},{tables:[]},{functions:[]},{columns:data.columns.slice(1)},{triggers:data.triggers.slice(1)},{count:[{count:'1'}]},{grants:[{count:'1'}]}])
  await assert.rejects(verifyAllowanceHistoricalIncrement(mock(bad),before,true));
});
test('predecessor and rollback must have no migration, table or guards',async()=>{
 const absent=mock({migration:[],tables:[],functions:[]});
 assert.deepEqual(await verifyAllowanceHistoricalIncrement(absent,undefined,true),{present:false});
 assert.deepEqual(await verifyAllowanceHistoricalIncrement(absent,before,false),{present:false});
 await assert.rejects(verifyAllowanceHistoricalIncrement(mock({}),before,false));
 await assert.rejects(verifyAllowanceHistoricalIncrement(absent,{migrations:data.migration},false));
});
test('only exact canonically empty allowance addition is allowed',()=>{
 const empty={count:'0',digest:createHash('sha256').update('').digest('hex')};
 assert.doesNotThrow(()=>assertAllowanceNewTableHash({}, {[allowanceTable]:empty},{present:true}));
 assert.throws(()=>assertAllowanceNewTableHash({}, {},{present:true}));
 assert.throws(()=>assertAllowanceNewTableHash({}, {[allowanceTable]:{...empty,count:'1'}},{present:true}));
 assert.throws(()=>assertAllowanceNewTableHash({[allowanceTable]:empty},{[allowanceTable]:empty},{present:true}));
});
