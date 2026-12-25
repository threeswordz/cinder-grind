import test from 'node:test';
import assert from 'node:assert/strict';
import {createOperationalPaymentPort,paymentCapabilities,pinPaymentChoices,validatePaymentPreview,validatePaymentReceipt} from '../accounting/operational-payment-workbench.ts';
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const scope={companyId:id(1),projectId:id(2),userId:id(3)},choices=[{paymentId:id(4),direction:'OUTBOUND'},{paymentId:id(5),direction:'INBOUND'}],selections=pinPaymentChoices(scope,choices);
const periodId=id(6),hash='a'.repeat(64);
const member=(s,amount,i)=>({...s,periodId,postingDate:'2026-01-03',ruleRevisionId:id(7+i),ruleDigest:hash,reviewPin:'b'.repeat(64),totalDebit:amount,totalCredit:amount,
 sourceEventKey:'OPERATIONAL_PAYMENT:'+s.paymentId,sourceType:'OPERATIONAL_PAYMENT_APPROVED',currencyCode:'THB',bankSettlementVerified:false,
 lines:[{accountId:id(11),projectId:scope.projectId,side:'DEBIT',amount},{accountId:id(12),projectId:scope.projectId,side:'CREDIT',amount}],
 allocationPins:[{allocationId:id(20+i),invoiceId:id(30+i),amount}],invoiceBalances:[{invoiceId:id(30+i),invoiceAmount:amount,selectedPaymentAllocated:amount,otherApprovedAllocated:'0.00',approvedAllocated:amount,outstandingAmount:'0.00'}]});
const payments=[member(selections[0],'11.01',0),member(selections[1],'6.02',1)];
const preview={companyId:scope.companyId,projectId:scope.projectId,periodId,state:'BATCH_READY_FOR_REVIEW',batchReviewPin:hash,totalDebit:'17.03',totalCredit:'17.03',currencyCode:'THB',payments,journalPosted:false,bankSettlementVerified:false};
const receipt={...preview,state:'BATCH_REPLAYED',payments:payments.map((p,i)=>({journalId:id(40+i),paymentId:p.paymentId,sourceEventKey:p.sourceEventKey,state:'REPLAYED',ruleRevisionId:p.ruleRevisionId,ruleDigest:p.ruleDigest,reviewPin:p.reviewPin,periodId,postingDate:p.postingDate,batchReviewPin:hash,bankSettlementVerified:false}))};
test('preview validates exact scope, allocation, amount, account lines and pins before posting',()=>{
 const review=validatePaymentPreview(selections,preview);assert.equal(review.total,'17.03');assert.equal(review.members[0].balances[0].selected,'11.01');
 assert.deepEqual(validatePaymentReceipt(review,receipt).journalIds,[id(40),id(41)]);
 for(const p of [{...preview,bankSettlementVerified:true},{...preview,totalCredit:'17.04'},{...preview,payments:[payments[0],{...payments[1],projectId:id(99)}]},{...preview,payments:[payments[0],{...payments[1],allocationPins:[]}]}])
 assert.throws(()=>validatePaymentPreview(selections,p),/HOLD/);
 assert.throws(()=>validatePaymentReceipt(review,{...receipt,payments:[receipt.payments[0],receipt.payments[0]]}),/HOLD/);
});
test('only exact retained posting command is replayed after lost response; scope changes reject',async()=>{
 const calls=[];let lost=true;
 const port=createOperationalPaymentPort(async(path,options)=>{calls.push({path,body:JSON.parse(options.body)});if(path.endsWith('preview'))return {data:preview};if(lost){lost=false;throw Error('lost');}return {data:receipt};},scope);
 const review=await port.preview(scope,[...choices].reverse());await assert.rejects(port.post(scope,review),/lost/);
 assert.equal((await port.post(scope,review)).replay,true);assert.deepEqual(calls[1],calls[2]);assert.equal(calls[1].body.expectedBatchReviewPin,hash);
 await assert.rejects(port.post({...scope,userId:id(99)},review),/HOLD/);
});
test('read-only capability, duplicate and invalid choices fail closed',()=>{
 const rights=['accounting.operational.preview','finance.payment.view','finance.ap.view','finance.ar.view'];
 assert.deepEqual(paymentCapabilities(rights),{preview:true,post:false});
 assert.equal(paymentCapabilities([...rights,'accounting.operational.post']).post,true);
 assert.throws(()=>pinPaymentChoices(scope,[choices[0],choices[0]]),/HOLD/);
});
