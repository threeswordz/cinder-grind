import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripHrAllowanceSchema,classifyHrAllowanceUpgrade,verifyAllowanceMigration,verifyAllowanceMigrationSource,assertAllowanceRehearsalEvidence,allowanceMigration,allowanceMigrationBlob} from './hr-allowance-release-contract.mjs';
const candidate=readFileSync(new URL('../../apps/api/prisma/schema.prisma',import.meta.url),'utf8');
const sql=readFileSync(new URL('../../apps/api/prisma/migrations/'+allowanceMigration+'/migration.sql',import.meta.url));
const previous=stripHrAllowanceSchema(candidate).text;
test('exact additive schema reverses to the byte-pinned integrated predecessor',()=>{
 assert.equal(classifyHrAllowanceUpgrade(previous,candidate),'migration-aware-hr-allowance-schema');
 assert.deepEqual(stripHrAllowanceSchema(previous),{text:previous,present:false});
});
test('rejects partial allowance relation, unrelated model drift, and downgrade',()=>{
 for(const changed of [candidate.replace('model HrPayrollAllowanceSource','model UnknownSource'),candidate+'\n',candidate.replace('model Company {','model Other {')])
  assert.throws(()=>classifyHrAllowanceUpgrade(previous,changed));
 assert.throws(()=>classifyHrAllowanceUpgrade(candidate,previous));
 assert.throws(()=>classifyHrAllowanceUpgrade(previous,previous));
});
test('rejects migration edits, including an extra statement',()=>{
 assert.match(verifyAllowanceMigration(sql),/^[a-f0-9]{64}$/);
 assert.throws(()=>verifyAllowanceMigration(Buffer.concat([sql,Buffer.from('\nSELECT 1;')])));
});

test('historical receipt is required and bound to migration, exact tree and rollback',()=>{
 const releaseTree='f'.repeat(40),hrAllowance={releaseTree,migrationBlob:allowanceMigrationBlob,historicalPreservation:'PASS',rollbackAbsence:'PASS'};
 const good={migrationNames:[allowanceMigration],hrAllowance};
 assert.doesNotThrow(()=>assertAllowanceRehearsalEvidence(good,releaseTree,true));
 for(const bad of [{migrationNames:good.migrationNames},{...good,migrationNames:[]},{...good,migrationNames:[allowanceMigration,allowanceMigration]},{...good,hrAllowance:{...hrAllowance,rollbackAbsence:'HOLD'}},{...good,hrAllowance:{...hrAllowance,releaseTree:'a'.repeat(40)}}])assert.throws(()=>assertAllowanceRehearsalEvidence(bad,releaseTree,true));
 assert.throws(()=>assertAllowanceRehearsalEvidence(good,releaseTree,false));
 assert.doesNotThrow(()=>verifyAllowanceMigrationSource([allowanceMigration],true,()=>sql));
 assert.throws(()=>verifyAllowanceMigrationSource([allowanceMigration,allowanceMigration],true,()=>sql));
 assert.throws(()=>verifyAllowanceMigrationSource([allowanceMigration],false));
});
