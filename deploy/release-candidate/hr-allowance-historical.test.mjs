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

test('receiving and FM03 historical snapshots require verified allowance proof in addition to XP and earlier layers',async()=>{
 const {assertHistoricalTables}=await import('./historical-snapshot.mjs');
 const {xpBillingTables}=await import('./xp-billing-historical.mjs');
 const {receivingTables}=await import('./receiving-schema-contract.mjs');
 const {siteIssueTables}=await import('./site-issue-schema-contract.mjs');
 const empty={count:'0',digest:createHash('sha256').update('').digest('hex')};
 const retained={count:'1',digest:'historical-row'};
 const epoch={count:'1',digest:'verified-company-epoch'};
 const prior={companies:retained,role_permissions:retained,audit_logs:retained,
  ...Object.fromEntries(['customer_boq_versions','customer_boq_edits','customer_boq_lines','customer_boq_mappings','customer_boq_replays'].map(name=>[name,empty]))};
 const proof=await verifyAllowanceHistoricalIncrement(mock({}),before,true);
 const xpProof={present:true,epoch};
 for(const siteIssue of [false,true]){
  const upgraded={...prior,...Object.fromEntries([...receivingTables,...(siteIssue?siteIssueTables:[]),...xpBillingTables].map(name=>[name,empty])),
   [xpBillingTables[0]]:epoch,[allowanceTable]:empty};
  const verify=(after,allowance)=>assertHistoricalTables(prior,after,false,false,false,false,false,false,siteIssue,true,false,false,false,false,false,false,false,false,false,false,xpProof,allowance);
  assert.doesNotThrow(()=>verify(upgraded,proof));
  assert.throws(()=>verify(upgraded,undefined),/Unexpected\/partial schema addition/);
  const missing={...upgraded};delete missing[allowanceTable];
  assert.throws(()=>verify(missing,proof),/Exact new HR allowance table required/);
  assert.throws(()=>verify({...upgraded,[allowanceTable]:retained},proof),/New allowance table not empty/);
  assert.throws(()=>verify({...upgraded,role_permissions:{...retained,digest:'changed'}},proof),/Historical business\/approval\/stock\/Finance\/audit rows changed/);
  assert.throws(()=>verify({...upgraded,unexpected_table:empty},proof),/Unexpected\/partial schema addition/);
 }
 // Both actual browser predecessor paths must consume the proof, not merely
 // strip the schema layer or unconditionally allow its table.
 for(const name of ['receiving-predecessor','site-issue-predecessor']){
  const source=readFileSync(new URL('./'+name+'.mjs',import.meta.url),'utf8');
  assert.match(source,/const allowance=stripHrAllowanceSchema\(await readFile/);
  assert.match(source,/await verifyAllowanceHistoricalIncrement\(db,undefined,false\);[\s\S]*?const before=await snapshot\(false\)/);
  assert.match(source,/const allowanceProof=await verifyAllowanceHistoricalIncrement\(db,\{migrations:beforeMigrations\},allowance\.present\)/);
  assert.match(source,/assertHistoricalTables\(before,after,[^;]*xpProof,allowanceProof,business\);/);
  assert.match(source,/await verifyBusinessHistoricalIncrement\(db,undefined,false\);[\s\S]*?const before=await snapshot\(false\)/);
  assert.match(source,/const business=await verifyBusinessHistoricalIncrement\(db,\{migrations:beforeMigrations\},businessPresent\)/);
 }
});
