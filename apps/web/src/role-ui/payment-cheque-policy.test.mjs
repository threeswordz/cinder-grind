import assert from 'node:assert/strict';
import test from 'node:test';
import {actionEvidence,availableChequeActions as actions,chequeActionBody as body,requestKeys} from '../finance/payment-cheque-policy.ts';
const view=['finance.payment.view','finance.cheque.view'],track=[...view,'finance.cheque.track'],form={evidence:{},reason:'',recipientName:'',date:''};
test('cheque actions follow the stage and the separate signer permission',()=>{
 assert.deepEqual(actions('PREPARED',view),[]);
 assert.deepEqual(actions('PREPARED',[...view,'finance.cheque.sign']),['sign']);
 assert.deepEqual(actions('DELIVERED',track),['clear']);
 assert.deepEqual(actions('DELIVERED',[...track,'finance.payment.cancel']),['clear','return','cancel']);
 assert.deepEqual(actions('PREPARED',['finance.cheque.view','finance.cheque.sign']),[]);
 for(const state of ['CLEARED','RETURNED','CANCELLED'])assert.deepEqual(actions(state,[...track,'finance.cheque.sign','finance.payment.cancel']),[]);
});
test('a step cannot be sent until its evidence and details are complete',()=>{
 for(const action of Object.keys(actionEvidence)){
  const evidence=Object.fromEntries(actionEvidence[action].map(k=>[k,'doc'])),full={evidence,reason:' why ',recipientName:' who ',date:'2026-01-05'};
  assert.ok(body(action,2,full));if(action!=='sign')assert.equal(body(action,2,form),null);
  if(actionEvidence[action].length)assert.equal(body(action,2,{...full,evidence:{}}),null);
 }
 assert.equal(body('return',1,{...form,evidence:{RETURN_EVIDENCE:'d'}}),null);
});
test('an unchanged retry reuses its request key and a changed request does not',()=>{
 let n=0;const key=requestKeys(()=>String(++n));
 assert.equal(key('p',{a:1}),'1');assert.equal(key('p',{a:1}),'1');assert.equal(key('p',{a:2}),'2');
});
