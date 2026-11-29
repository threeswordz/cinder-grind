import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {frozenPredecessor,successorRuntime,migrationBlobs,assertExactSuccessorDelta,stripExactSuccessorSchema} from './successor-release-preflight.mjs';
const path='apps/api/prisma/schema.prisma';
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trimEnd();
const before=git('show',frozenPredecessor+':'+path),after=git('show',successorRuntime+':'+path);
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
assert.equal(classifySchema(before,after),'migration-aware-hr-accounting-successor-schema');
assert.throws(()=>classifySchema(after,before));
for(const entry of GROUPS.flat()){
 const old=git('show',entry.previous+':'+path);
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
