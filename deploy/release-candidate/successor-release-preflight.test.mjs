import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {frozenPredecessor,successorRuntime,migrationBlobs,assertExactSuccessorDelta,stripExactSuccessorSchema} from './successor-release-preflight.mjs';
const path='apps/api/prisma/schema.prisma';
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trimEnd();
const schemaAt=ref=>execFileSync('git',['show',ref+':'+path],{encoding:'utf8'});
const before=schemaAt(frozenPredecessor),after=schemaAt(successorRuntime);
assert.deepEqual(assertExactSuccessorDelta(before,after),{models:14,parentFields:20,migrations:7});
assert.deepEqual(assertExactSuccessorDelta(before,readFileSync(path,'utf8')),{models:14,parentFields:20,migrations:7});
for(const [name,blob] of Object.entries(migrationBlobs)){
 const p='apps/api/prisma/migrations/'+name+'/migration.sql';
 assert.equal(git('hash-object',p),blob);
}
assert.throws(()=>stripExactSuccessorSchema(after.replace('model HrActualOvertimeEvidence {','model AlteredEvidence {')));
assert.throws(()=>stripExactSuccessorSchema(after.replace('hrActualOvertimeEvidence HrActualOvertimeEvidence[]','changedEvidence HrActualOvertimeEvidence[]')));
assert.throws(()=>assertExactSuccessorDelta(before,after.replace(/^model Company \{/m,'model AlteredCompany {')));
console.log('SUCCESSOR_EXACT_RELEASE_PREFLIGHT_PASS');

const {classifySchema}=await import('./schema-contract.mjs');
const {assertHistoricalTables}=await import('./historical-snapshot.mjs');
const {GROUPS}=await import('./ci-parallel-rehearsals.mjs');
const {successorTables,successorCatalog,assertSuccessorCatalog,verifySuccessorSourcePins,assertSuccessorReleaseEvidence}=await import('./successor-release-preflight.mjs');
const {createHash}=await import('node:crypto');
assert.equal(stripExactSuccessorSchema(after).text,before);
assert.equal(classifySchema(before,after),'migration-aware-hr-accounting-successor-schema');
assert.throws(()=>classifySchema(after,before));
for(const entry of GROUPS.flat()){
 const old=schemaAt(entry.previous);
 const legacy=classifySchema(old,before);
 assert.equal(classifySchema(old,after),'migration-aware-hr-accounting-successor-'+legacy.slice('migration-aware-'.length));
}
const empty={count:'0',digest:createHash('sha256').update('').digest('hex')};
const prior={companies:{count:'1',digest:'old'},role_permissions:{count:'2',digest:'grants'},...Object.fromEntries(['customer_boq_versions','customer_boq_edits','customer_boq_lines','customer_boq_mappings','customer_boq_replays'].map(n=>[n,empty]))};
const next={...prior,...Object.fromEntries(successorTables.map(n=>[n,empty]))};
const verify=(a,b)=>assertHistoricalTables(a,b,...Array(17).fill(false),true);
verify(prior,next);
assert.throws(()=>verify(prior,prior));
assert.throws(()=>verify(prior,{...next,gl_accounts:{count:'1',digest:'x'}}));
assert.throws(()=>verify(prior,{...next,role_permissions:{count:'3',digest:'new'}}));
assert.throws(()=>verify(prior,{...next,unapproved_table:empty}));
assert.deepEqual(assertSuccessorCatalog(successorCatalog,'0',true),successorCatalog.map(p=>p.id));
assert.throws(()=>assertSuccessorCatalog(successorCatalog,'1',true));
assert.throws(()=>assertSuccessorCatalog(successorCatalog.slice(1),'0',true));
assert.throws(()=>assertSuccessorCatalog(successorCatalog,'0',false));
assert.throws(()=>assertSuccessorCatalog([{...successorCatalog[0],description:'changed'},...successorCatalog.slice(1)],'0',true));
const names=Object.keys(migrationBlobs);
verifySuccessorSourcePins(names,true);
assert.throws(()=>verifySuccessorSourcePins(names.slice(1),true));
assert.throws(()=>verifySuccessorSourcePins(names,false));
assert.throws(()=>verifySuccessorSourcePins(names,true,()=>Buffer.from('changed')));
const evidence={migrationNames:names,hrAccountingSuccessor:{sourceContract:'PASS',historicalPreservation:'PASS',rollbackAbsence:'PASS',migrationBlobs}};
assertSuccessorReleaseEvidence(evidence);
assert.throws(()=>assertSuccessorReleaseEvidence({migrationNames:names}));
assert.throws(()=>assertSuccessorReleaseEvidence({...evidence,migrationNames:names.slice(1)}));
assert.throws(()=>assertSuccessorReleaseEvidence({...evidence,hrAccountingSuccessor:{...evidence.hrAccountingSuccessor,rollbackAbsence:'FAIL'}}));
console.log('SUCCESSOR_HISTORICAL_RELEASE_CONTRACT_PASS');

const {verifySuccessorHistoricalIncrement}=await import('./successor-release-preflight.mjs');
const applied=names.map(migration_name=>({migration_name,checksum:createHash('sha256').update(readFileSync('apps/api/prisma/migrations/'+migration_name+'/migration.sql')).digest('hex')}));
const mock=(history,rows,grants)=>({$queryRawUnsafe:async sql=>sql.includes('"_prisma_migrations"')?history:sql.includes('FROM permissions')?rows:[{n:grants}]});
assert.deepEqual(await verifySuccessorHistoricalIncrement(mock([],[],'0'),undefined,true),{present:false,ids:[]});
assert.deepEqual(await verifySuccessorHistoricalIncrement(mock(applied,successorCatalog,'0'),[],true),{present:true,ids:successorCatalog.map(p=>p.id)});
assert.deepEqual(await verifySuccessorHistoricalIncrement(mock([],[],'0'),[],false),{present:false,ids:[]});
await assert.rejects(verifySuccessorHistoricalIncrement(mock(applied,successorCatalog,'0'),[],false));
await assert.rejects(verifySuccessorHistoricalIncrement(mock(applied.slice(1),successorCatalog,'0'),[],true));
await assert.rejects(verifySuccessorHistoricalIncrement(mock(applied,successorCatalog,'1'),[],true));
await assert.rejects(verifySuccessorHistoricalIncrement(mock([{...applied[0],checksum:'bad'},...applied.slice(1)],successorCatalog,'0'),[],true));
assert.deepEqual(await verifySuccessorHistoricalIncrement(mock(applied,successorCatalog,'9'),applied,false),{present:false,ids:[]});
// The already validated runtime source is exactly preserved for this release-only
// increment. A future runtime change requires a new affected evidence binding.
assert.equal(git('diff','--name-only',successorRuntime,'HEAD','--','apps','packages','deploy/uat','pnpm-lock.yaml'),'');
console.log('SUCCESSOR_RELEASE_BINDING_PASS');
