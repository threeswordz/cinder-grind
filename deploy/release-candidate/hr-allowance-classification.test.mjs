import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {stripBusinessSchema} from './business-functions-release-contract.mjs';
import {stripHrAllowanceSchema,allowancePredecessor} from './hr-allowance-release-contract.mjs';
import {classifySchema} from './schema-contract.mjs';
import {GROUPS} from './ci-parallel-rehearsals.mjs';
const path='apps/api/prisma/schema.prisma';
// The allowance layer itself, then the current schema with the business functions around it.
const current=readFileSync(path,'utf8'),business=stripBusinessSchema(current),candidate=business.text,prior=stripHrAllowanceSchema(candidate);
const schemaAt=ref=>execFileSync('git',['show',ref+':'+path],{encoding:'utf8'});
test('real release classifier recognizes exact allowance predecessor and layers all eight prior rehearsals',()=>{
 assert.equal(business.present,true);
 assert.equal(prior.present,true);
 assert.equal(prior.text,schemaAt(allowancePredecessor));
 assert.equal(classifySchema(prior.text,candidate),'migration-aware-hr-allowance-schema');
 assert.equal(classifySchema(candidate,candidate),'migration-aware-sql-only');
 assert.throws(()=>classifySchema(candidate,prior.text));
 assert.throws(()=>classifySchema(prior.text,candidate+'\n'));
 for(const {previous} of GROUPS.flat()){
  const old=schemaAt(previous),oldMode=classifySchema(old,prior.text);
  assert.equal(classifySchema(old,candidate),'migration-aware-hr-allowance-'+oldMode.slice('migration-aware-'.length));
  assert.equal(classifySchema(old,current),'migration-aware-business-functions-hr-allowance-'+oldMode.slice('migration-aware-'.length));
 }
});
