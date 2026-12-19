import {assertXpBillingRehearsalEvidence} from './xp-billing-release-contract.mjs';
import test from 'node:test';
import {stripHrAllowanceSchema} from './hr-allowance-release-contract.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {stripXpBillingSchema,verifyXpBillingMigrationSource,verifyXpBillingCandidateSource,xpBillingPredecessor,xpBillingMigrationBlobs} from './xp-billing-release-contract.mjs';
import {classifySchema} from './schema-contract.mjs';
import {GROUPS} from './ci-parallel-rehearsals.mjs';
const path='apps/api/prisma/schema.prisma';
const schemaAt=ref=>execFileSync('git',['show',ref+':'+path],{encoding:'utf8'});
const before=schemaAt(xpBillingPredecessor),after=stripHrAllowanceSchema(readFileSync(path,'utf8')).text;
test('exact outer layer projects back to original historical bytes and composes with every frozen predecessor',()=>{
 assert.deepEqual(stripXpBillingSchema(after),{text:before,present:true});
 assert.equal(classifySchema(before,after),'migration-aware-xp-billing-schema');
 assert.equal(classifySchema(after,after),'migration-aware-sql-only');
 for(const {previous} of GROUPS.flat()){
  const old=schemaAt(previous);
  const oldMode=classifySchema(old,before);
  assert.equal(classifySchema(old,after),'migration-aware-xp-billing-'+oldMode.slice('migration-aware-'.length));
 }
});
test('removal, changed XP model, legacy drift and partial addition fail closed',()=>{
 for(const invalid of [after.replace('model XpRootCheck {','model AlteredRootCheck {'),after.replace('model Company {','model AlteredCompany {'),after.replace('ClientBillingIssuance[]','ClientBillingIssuance?')])assert.throws(()=>stripXpBillingSchema(invalid));
 assert.throws(()=>classifySchema(after,before));
});
test('exact new migration inventory and historical blob preservation; no native admission',()=>{
 const names=Object.keys(xpBillingMigrationBlobs);
 assert.deepEqual(verifyXpBillingCandidateSource(),{sourceContract:'PASS',historicalPreservation:false,releaseAdmission:false,migrations:40});
 assert.throws(()=>verifyXpBillingMigrationSource(names.slice(1),true));
 assert.throws(()=>verifyXpBillingMigrationSource(names,false));
 assert.throws(()=>verifyXpBillingMigrationSource([...names,names[0]],true));
 assert.throws(()=>verifyXpBillingMigrationSource(names,true,()=>Buffer.from('changed')));
});

test('XP/billing rehearsal evidence requires installed history, rollback and restricted HTTP on the exact tree',()=>{
 const tree='a'.repeat(40);
 const xpBilling={releaseTree:tree,historicalPreservation:'PASS',rollbackPreservation:'PASS',restrictedRuntimeAcceptance:'PASS'};
 const migrationNames=Object.keys(xpBillingMigrationBlobs);
 assert.doesNotThrow(()=>assertXpBillingRehearsalEvidence({xpBilling,migrationNames},tree,true));
 assert.throws(()=>assertXpBillingRehearsalEvidence({migrationNames},tree,true),/receipt/);
 assert.throws(()=>assertXpBillingRehearsalEvidence({xpBilling,migrationNames:migrationNames.slice(1)},tree,true),/Incomplete/);
 assert.throws(()=>assertXpBillingRehearsalEvidence({xpBilling,migrationNames},'b'.repeat(40),true),/receipt/);
 for(const key of ['historicalPreservation','rollbackPreservation','restrictedRuntimeAcceptance']){
  assert.throws(()=>assertXpBillingRehearsalEvidence({xpBilling:{...xpBilling,[key]:'HOLD'},migrationNames},tree,true),/receipt/);
 }
 assert.throws(()=>assertXpBillingRehearsalEvidence({xpBilling,migrationNames},tree,false),/Unexpected/);
});
