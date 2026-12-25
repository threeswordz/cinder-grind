import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
// Resolve exactly the two extensionless TS dependencies used by the production
// CommonJS build; no broad loader behavior or runtime dependency required.
const hook=registerHooks({resolve(specifier,context,next){
  if(context.parentURL?.endsWith('/operational-payment-handoff.ts')&&['./operational-gl-policy','./ledger-contract'].includes(specifier))return next(specifier+'.ts',context);
  return next(specifier,context);
}});
const {buildOperationalPaymentHandoff:handoff}=await import('./operational-payment-handoff.ts');
hook.deregister();
import {PAYMENT_POSTING_SOURCE,operationalPostingBatchPin} from './operational-gl-policy.ts';
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const scope={companyId:id(1),projectId:id(2),periodId:id(3),from:'2026-01-01',through:'2026-01-31',locked:false};
const p={id:id(4),companyId:scope.companyId,projectId:scope.projectId,date:'2026-01-02',currency:'THB',direction:'OUTBOUND',kind:'AP',amount:'90071992547409.91'};
const receipt={...p,id:id(5),kind:'AR',direction:'INBOUND',amount:'6.02'};
const other={...p,id:id(6),kind:'OTHER',amount:'1.03'};
const account=(n,accountType)=>({id:id(n),companyId:scope.companyId,code:'ACCOUNT-'+n,name:'Account '+n,accountType});
const accounts=[account(7,'EXPENSE'),account(8,'ASSET'),account(9,'REVENUE')];
const posting=(payment,n,debit,credit)=>({id:id(n),companyId:scope.companyId,periodId:scope.periodId,eventKey:'OPERATIONAL_PAYMENT:'+payment.id,sourceType:PAYMENT_POSTING_SOURCE,date:payment.date,currency:'THB',sealed:true,ruleRevisionId:id(20),receiptPin:'a'.repeat(64),actorUserId:id(30),batchReviewPin:null,lines:[debit,credit].map((accountId,i)=>({accountId,companyId:scope.companyId,projectId:scope.projectId,lineNo:i+1,side:i?'CREDIT':'DEBIT',amount:payment.amount}))});
const j=posting(p,10,accounts[0].id,accounts[1].id),k=posting(receipt,11,accounts[1].id,accounts[2].id);
test('approved payment census ties exact satang to sealed GL and separates unsupported and unposted',()=>{
 const report=handoff(scope,[p,receipt,other],[j],accounts);
 assert.deepEqual(report.totals,{approvedInbound:'6.02',approvedOutbound:'90071992547410.94',postedInbound:'0.00',postedOutbound:p.amount,notPostedInbound:'6.02',notPostedOutbound:'1.03'});
 assert.deepEqual(report.rows.map(r=>r.state),['POSTED','NOT_POSTED','UNSUPPORTED_SOURCE']);
 assert.equal(report.balance.totalDebit,p.amount);assert.equal(report.profitLoss.expenseMovement,p.amount);
 assert.equal(report.paymentCensusComplete,false);assert.equal(report.periodCloseAuthorized,false);assert.equal(report.fullLedgerComplete,false);assert.equal(report.bankSettlementVerified,false);
});
test('all payment events posted still cannot claim full ledger, closing or statutory report',()=>{
 const report=handoff(scope,[p,receipt],[j,k],accounts);
 assert.equal(report.paymentCensusComplete,true);assert.equal(report.periodCloseAuthorized,false);assert.equal(report.statutoryReport,false);assert.equal(report.balance.totalDebit,'90071992547415.93');assert.equal(report.profitLoss.netIncomeMovement,'-90071992547403.89');
 assert.equal(report.snapshotPin,handoff(scope,[receipt,p],[k,j],[...accounts].reverse()).snapshotPin);
 assert.notEqual(report.snapshotPin,handoff({...scope,locked:true},[p,receipt],[j,k],accounts).snapshotPin);
 assert.notEqual(report.snapshotPin,handoff(scope,[p,receipt],[j,k],accounts.map(a=>({...a,name:'New '+a.name}))).snapshotPin);
});
test('cross scope, time, duplicate, unsealed, orphan, bad receipt, mixed Project and total mismatches fail closed',()=>{
 for(const invalid of [{...j,companyId:id(99)},{...j,periodId:id(99)},{...j,date:'2026-01-03'},{...j,sealed:false},{...j,eventKey:'OPERATIONAL_PAYMENT:'+id(99)},{...j,receiptPin:'abc'},{...j,lines:[j.lines[0],{...j.lines[1],projectId:id(99)}]},{...j,lines:[{...j.lines[0],amount:'1.00'},j.lines[1]]}])assert.throws(()=>handoff(scope,[p],[invalid],accounts),/HOLD/);
 assert.throws(()=>handoff(scope,[p,p],[j],accounts),/HOLD/);
 assert.throws(()=>handoff(scope,[p],[j,{...j,id:id(98)}],accounts),/HOLD/);
 assert.throws(()=>handoff(scope,[{...p,date:'2026-02-01'}],[],accounts),/HOLD/);
 assert.throws(()=>handoff(scope,[{...p,projectId:id(99)}],[],accounts),/HOLD/);
});
test('empty period is explicit zero movements but never authorization',()=>{
 const report=handoff(scope,[],[],[]);assert.equal(report.balance.totalDebit,'0.00');assert.equal(report.profitLoss.netIncomeMovement,'0.00');assert.equal(report.periodCloseAuthorized,false);
});

test('complete atomic settlement batch reconciles its canonical review receipt, actor and exact amounts',()=>{
 const batchPin=operationalPostingBatchPin([
  {selection:{companyId:scope.companyId,projectId:scope.projectId,paymentId:p.id,direction:p.direction},reviewPin:j.receiptPin,periodId:scope.periodId},
  {selection:{companyId:scope.companyId,projectId:scope.projectId,paymentId:receipt.id,direction:receipt.direction},reviewPin:k.receiptPin,periodId:scope.periodId},
 ]);
 const left={...j,batchReviewPin:batchPin},right={...k,batchReviewPin:batchPin};
 const report=handoff(scope,[receipt,p],[right,left],accounts);
 assert.equal(report.atomicBatchCount,1);assert.equal(report.batches[0].batchReviewPin,batchPin);
 assert.equal(report.batches[0].inbound,'6.02');assert.equal(report.batches[0].outbound,p.amount);
 assert.deepEqual(report.batches[0].members.map(r=>r.paymentId),[p.id,receipt.id]);
 assert.equal(report.batches[0].bankSettlementVerified,false);
 assert.equal(report.snapshotPin,handoff(scope,[p,receipt],[left,right],[...accounts].reverse()).snapshotPin);
 assert.notEqual(report.snapshotPin,handoff(scope,[p,receipt],[j,k],accounts).snapshotPin);
 for(const bad of [[left],[left,k],[left,{...right,actorUserId:id(99)}],[left,{...right,receiptPin:'b'.repeat(64)}],[left,{...right,batchReviewPin:'f'.repeat(64)}]])
   assert.throws(()=>handoff(scope,[p,receipt],bad,accounts),/HOLD/);
});
