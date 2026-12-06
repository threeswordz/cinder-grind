import assert from 'node:assert/strict';
import test from 'node:test';
import {resolveXpAwards} from '../xp/xp-award-selection.ts';
const chosen=[{projectId:'A',awardId:'a'},{projectId:'B',awardId:'b'}];
const projects=[{id:'A'},{id:'B'}];
const a={id:'a',supplierId:'S'},b={id:'b',supplierId:'S'};
const read=p=>p==='A'?[a]:[b];
test('single and multi-project drafts preserve all selected same-supplier awards',()=>{
 assert.equal(resolveXpAwards(chosen.slice(0,1),projects,read).valid,true);
 assert.deepEqual(resolveXpAwards(chosen,projects,read),{rows:[a,b],valid:true,supplier:'S'});
});
test('an unconfirmed project list hides stale award details and blocks submit',()=>{
 assert.deepEqual(resolveXpAwards(chosen,undefined,read).rows,[undefined,undefined]);
 assert.equal(resolveXpAwards(chosen,undefined,read).valid,false);
 let queried=[];const result=resolveXpAwards(chosen,[projects[0]],p=>{queried.push(p);return read(p);});
 assert.deepEqual(queried,['A']);assert.deepEqual(result.rows,[a,undefined]);assert.equal(result.valid,false);
});
test('removed or refreshing award data blocks the complete selection',()=>{
 for(const unavailable of [undefined,[]]){
  const result=resolveXpAwards(chosen,projects,p=>p==='A'?[a]:unavailable);
  assert.equal(result.valid,false);assert.deepEqual(result.rows,[a,undefined]);
 }
});
test('supplier changes, mismatched existing order supplier and duplicate awards are blocked',()=>{
 assert.equal(resolveXpAwards(chosen,projects,p=>p==='A'?[a]:[{...b,supplierId:'T'}]).valid,false);
 assert.equal(resolveXpAwards(chosen,projects,read,'T').valid,false);
 assert.equal(resolveXpAwards([chosen[0],chosen[0]],projects,read).valid,false);
});
test('empty selection permits existing draft edits without adding awards',()=>{
 assert.deepEqual(resolveXpAwards([],undefined,()=>undefined,'S'),{rows:[],valid:true,supplier:'S'});
});
