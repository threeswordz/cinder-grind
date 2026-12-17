import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sqlAnchors,reconcile} from './xp-budget-writer-reconcile.mjs';

test('nested and multiline SQL hazards keep independent one-based anchors',()=>{
 const a=sqlAnchors('CREATE OR REPLACE\nFUNCTION f() RETURNS void\nSECURITY\nDEFINER AS $$\nEXECUTE stmt; EXECUTE other;\nGRANT UPDATE ON t TO PUBLIC;\nALTER TABLE t DISABLE ROW LEVEL SECURITY;\nALTER TABLE t OWNER TO u;');
 assert.deepEqual(a.FUNCTION_DDL,[1]);
 assert.deepEqual(a.SECURITY_DEFINER,[3]);
 assert.deepEqual(a.DYNAMIC_EXECUTION,[5]);
 assert.deepEqual(a.ACL_CHANGE,[6]);
 assert.deepEqual(a.DATA_WRITE,[6]);
 assert.deepEqual(a.POLICY_OR_RLS,[7]);
 assert.deepEqual(a.OWNERSHIP,[8]);
});
test('partial or aliased selections cannot produce a review queue',()=>{
 const row={path:'deploy/test.psql',mode:'100644',type:'blob',blob:'a'.repeat(40)};
 for(const rows of [[],[row],[row,row],[{...row,mode:'120000'}]]){
  assert.throws(()=>reconcile(rows,()=>assert.fail()),/XP_RECONCILIATION_HOLD/);
 }
});
test('published queue preserves every candidate and all SQL including lexical negatives',()=>{
 const q=JSON.parse(readFileSync(new URL('./xp-budget-writer-queue.json',import.meta.url)));
 const a=JSON.parse(readFileSync(new URL('./xp-budget-writer-discovery-api-receipt.json',import.meta.url)));
 assert.equal(q.reviewedCommit,a.reviewedCommit);
 assert.equal(q.runtimeAdmission,false);
 assert.equal(q.coverageComplete,false);
 assert.equal(q.disposition,'ALL_ROWS_REQUIRE_REVIEW');
 assert.equal(new Set(q.sqlQueue.map(e=>e.path)).size,237);
 assert.equal(q.sqlQueue.filter(e=>e.previouslyTargeted).length,41);
 assert.ok(q.sqlQueue.some(e=>!e.signals.length));
 assert.deepEqual(q.apiQueue.map(e=>e.blob),a.candidates.map(e=>e.blob));
 for(const [flag,check] of [['RAW_EXECUTION_CHANNEL','RAW_CALL'],['SHARED_APPROVAL_CALL','APPROVAL_CALLBACK'],['DIRECT_MODEL_MUTATION','DIRECT_WRITER']]){
  assert.deepEqual(q.apiQueue.filter(e=>e.checks.includes(check)).map(e=>e.path),
   a.candidates.filter(e=>e.signals.includes(flag)).map(e=>e.path));
 }
});
