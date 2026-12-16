import assert from 'node:assert/strict';
import test from 'node:test';
import {checkXpWriterInventory as check,gitBlob} from './xp-budget-writer-inventory.mjs';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const path='apps/api/src/procurement/example.ts',bytes=Buffer.from('async approve() {}\n');
const manifest=()=>({reviewedBase:'a'.repeat(40),coverageComplete:false,entries:[{path,blob:gitBlob(bytes),category:'core',anchors:['async approve(']}]});
test('reviewed blob identity matches Git hash-object; matching source never claims coverage or admission',()=>{
 assert.equal(gitBlob(bytes),execFileSync('git',['hash-object','--stdin'],{input:bytes,encoding:'utf8'}).trim());
 const r=check(manifest(),()=>bytes);assert.equal(r.reviewedSourceMatch,true);assert.equal(r.coverageComplete,false);assert.equal(r.runtimeAdmission,false);
});
test('changed or missing source and absent reviewed anchor are separately reported',()=>{
 assert.equal(check(manifest(),()=>Buffer.from('changed')).results[0].status,'SOURCE_DRIFT');
 assert.equal(check(manifest(),()=>{throw Error('missing');}).results[0].status,'SOURCE_UNAVAILABLE');
 const m=manifest();m.entries[0].anchors=['async cancel('];assert.equal(check(m,()=>bytes).results[0].status,'ANCHOR_MISSING');
});
test('malformed manifests cannot claim coverage, duplicate paths or traverse filesystem',()=>{
 for(const mutate of [m=>m.coverageComplete=true,m=>m.entries.push(m.entries[0]),m=>m.entries[0].path='../secret',m=>m.entries[0].blob='bad',m=>m.entries[0].category='accepted',m=>m.entries[0].anchors=[]]){const m=manifest();mutate(m);assert.throws(()=>check(m,()=>bytes),/HOLD/);}
});
test('published reviewed inventory includes core and policy-dependent sources and remains explicitly incomplete',()=>{
 const m=JSON.parse(readFileSync(new URL('./xp-budget-writer-inventory.json',import.meta.url),'utf8'));
 const r=check(m,()=>{throw Error('no local repository');});assert.equal(r.results.length,16);assert.equal(r.results.filter(x=>x.category==='core').length,11);assert.equal(r.reviewedSourceMatch,false);assert.equal(r.coverageComplete,false);
});

test('shared approval, cancellation effect, consolidated draft creation and subcontract drafts are explicit reviewed paths',()=>{
 const m=JSON.parse(readFileSync(new URL('./xp-budget-writer-inventory.json',import.meta.url),'utf8'));
 for(const [path,anchors] of [["apps/api/src/approval/approval.service.ts",["async start(","async approve(","async reject(","async cancel(","async returnHrRequest("]],["apps/api/src/procurement/po-reviewed-cancellation-effect.ts",["function applyReviewedPoCancellation("]],["apps/api/src/procurement/xp-po-create.ts",["function createConsolidatedPo("]],["apps/api/src/subcontracts/subcontracts.service.ts",["async createAgreement(","async updateAgreement("]]]){
  const e=m.entries.find(x=>x.path===path);assert.ok(e);assert.equal(e.category,'core');
  assert.ok(anchors.every(a=>e.anchors.includes(a)));
 }
 assert.equal(m.coverageComplete,false);
});
