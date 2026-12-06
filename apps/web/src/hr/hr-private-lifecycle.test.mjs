import assert from 'node:assert/strict';
import test from 'node:test';
import {privateMetadataConsistent as consistent,parsePrivateCorrectionReason as reason,privateWriteOutcome as outcome,privateReceiptVersion as receipt} from './hr-private-lifecycle.ts';
test('private metadata accepts only complete ordered versions from the masked current version',()=>{
  assert.equal(consistent(0,[]),true);const rows=[{id:'a',version:1},{id:'b',version:2}];assert.equal(consistent(2,rows),true);
  for(const [version,history] of [[1,rows],[3,rows],[2,[rows[1],rows[0]]],[2,[rows[0],{id:'a',version:2}]],[1,[]],[-1,[]]])assert.equal(consistent(version,history),false);
});
test('audited reason parser admits only a bounded explicit reason, never arbitrary private fields',()=>{
  assert.equal(reason({data:{reason:'Verified synthetic correction'}}),'Verified synthetic correction');
  for(const input of [null,{}, {data:{reason:''}},{data:{reason:'x'.repeat(1001)}},{data:{reason:'ok',accountNumber:'secret'}},{data:{reason:5}},{data:{reason:'ok'},debug:'secret'}])assert.throws(()=>reason(input),/HR_PRIVATE_REASON_INVALID/);
});
test('definite rejection clears draft while ambiguous outcome preserves exact retry identity',()=>{
  for(const n of [401,403,404])assert.equal(outcome(n),'DENIED');for(const n of [400,409,422])assert.equal(outcome(n),'REJECTED');for(const n of [undefined,429,500,503])assert.equal(outcome(n),'UNCERTAIN');
});
test('write receipt must be the immediate successor of the submitted version',()=>{
  assert.doesNotThrow(()=>receipt(0,1));assert.doesNotThrow(()=>receipt(4,5));for(const pair of [[4,4],[4,6],[-1,0],[0.5,1.5]])assert.throws(()=>receipt(...pair),/HR_PRIVATE_RECEIPT_VERSION/);
});
