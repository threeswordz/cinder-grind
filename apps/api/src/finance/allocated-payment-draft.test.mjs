import test from 'node:test';
import assert from 'node:assert/strict';
import {runAllocatedPaymentDraft as run} from './allocated-payment-draft.ts';
function fixture({existing=null,failAt}={}) {
 const calls=[];const committed={draft:existing,allocation:false,audit:false,sequence:0};
 async function transaction(hash='hash') {
  const staged={...committed};
  const step=name=>{calls.push(name);if(failAt===name)throw Error(name);};
  const result=await run(hash,{
   lookup:async()=>{step('lookup');return staged.draft;},conflict:()=>{throw Error('key reused');},
   create:async()=>{step('create');staged.sequence++;return staged.draft={id:'payment',createPayloadHash:hash};},
   reserve:async row=>{step('reserve');assert.equal(row,staged.draft);staged.allocation=true;},
   audit:async row=>{step('audit');assert.equal(row,staged.draft);assert.equal(staged.allocation,true);staged.audit=true;},
   read:async id=>{step('read');assert.equal(id,staged.draft.id);return id;},
  });
  Object.assign(committed,staged);return result;
 }
 return {calls,committed,transaction};
}
test('one successful draft reserves its source and records audit before returning; exact retry does not repeat effects',async()=>{
 const f=fixture();assert.equal(await f.transaction(),'payment');assert.deepEqual(f.calls,['lookup','create','reserve','audit','read']);assert.deepEqual(f.committed,{draft:{id:'payment',createPayloadHash:'hash'},allocation:true,audit:true,sequence:1});
 f.calls.length=0;assert.equal(await f.transaction(),'payment');assert.deepEqual(f.calls,['lookup','read']);assert.equal(f.committed.sequence,1);
});
test('changed payload under a retained key rejects before number allocation or reservation',async()=>{
 const f=fixture({existing:{id:'old',createPayloadHash:'oldhash'}});await assert.rejects(()=>f.transaction(),/key reused/);assert.deepEqual(f.calls,['lookup']);assert.equal(f.committed.sequence,0);
});
test('reservation, audit and final read failures propagate to the caller transaction without committing partial effects',async()=>{
 for(const failAt of ['create','reserve','audit','read']){const f=fixture({failAt});await assert.rejects(()=>f.transaction(),new RegExp(failAt));assert.deepEqual(f.committed,{draft:null,allocation:false,audit:false,sequence:0});}
});
