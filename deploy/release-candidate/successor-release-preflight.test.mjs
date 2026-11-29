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
