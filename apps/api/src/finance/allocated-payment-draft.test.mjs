import test from 'node:test';
import assert from 'node:assert/strict';
import {runAllocatedPaymentDraft as run, normalizeSplitDraft} from './allocated-payment-draft.ts';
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

const id=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const target=(n,amount,type='SUPPLIER_INVOICE')=>({targetId:id(n),targetType:type,amount});
test('split draft canonicalizes selected source order and decimal strings without floating point',()=>{
  const a=target('a','1000000000000000.01'),b=target('b','0.09');
  assert.deepEqual(normalizeSplitDraft('1000000000000000.10',[b,a]),[
    {...a,amount:'1000000000000000.01'},b,
  ]);
  assert.deepEqual(normalizeSplitDraft('10',[target('b','4.0'),target('a','6')]),[
    target('a','6.00'),target('b','4.00'),
  ]);
});
test('split draft rejects partial, excess, duplicate, malformed or mixed-target allocations',()=>{
  const a=target('a','1.01'),b=target('b','2.02');
  const valid=[a,b];
  for(const [total,rows] of [
    ['3.02',valid],['3.04',valid],['3.03',[a]],['3.03',[a,{...b,targetId:a.targetId.toUpperCase()}]],
    ['3.03',[a,{...b,targetType:'CLIENT_INVOICE'}]],['3.03',[a,{...b,targetId:'unknown'}]],
    ['3.03',[a,{...b,amount:2.02}]],['3.03',[a,{...b,amount:'2.020'}]],
    ['3.03',[a,{...b,amount:'2e0'}]],['3.03',[a,{...b,companyId:id('c')}]],
    ['3.03',[a,{...b,amount:'0'}]],['3.03',[a,{...b,amount:'-2.02'}]],
    ['10000000000000000.00',valid],[3.03,valid],['3.03',Array(26).fill(a)],
  ])assert.throws(()=>normalizeSplitDraft(total,rows),/PAYMENT_SPLIT_DRAFT_INVALID/);
});
