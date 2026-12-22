import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(specifier,context,next){
 if((/\/operational-(close-review|invoice-close|invoice-census)\.ts$/.test(context.parentURL??''))&&['./operational-gl-policy','./ledger-contract','./operational-invoice-close','./operational-invoice-census'].includes(specifier))return next(specifier+'.ts',context);
 return next(specifier,context);
}});
const {buildOperationalCloseReview,closeCommand}=await import('./operational-close-review.ts');const {buildInvoiceCensus}=await import('./operational-invoice-census.ts');hook.deregister();
const close=(scope,payments,journals,handoffs,n,proof,members=[])=>buildOperationalCloseReview(scope,payments,journals,handoffs,n,proof,members,buildInvoiceCensus(scope.companyId,scope.periodId,members.map(m=>({companyId:scope.companyId,projectId:m.projectId,invoiceId:m.invoiceId,kind:m.kind,state:m.kind==='AP'?'APPROVED':'ISSUED',currencyCode:'THB',invoiceDate:scope.from,updatedAt:scope.from+'T00:00:00.000Z',amount:m.amount})),members));
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const scope={companyId:id(1),periodId:id(2),from:'2026-01-01',through:'2026-01-31',closedAt:null};
const p={id:id(3),projectId:id(4)},q={id:id(5),projectId:id(6)};
const j={id:id(7),sourceType:'OPERATIONAL_PAYMENT_APPROVED',sealed:true,projectIds:[p.projectId]};
const handoff=(p,j,amount='0.00')=>({scope:{...scope,projectId:p.projectId,locked:false},rows:[{paymentId:p.id,journalId:j?.id??null,state:j?'POSTED':'NOT_POSTED'}],
 approvedPaymentCount:1,postedPaymentCount:j?1:0,atomicBatchCount:0,bankSettlementVerified:false,periodCloseAuthorized:false,snapshotPin:'a'.repeat(64),totals:{postedInbound:amount,postedOutbound:'0.00'}});
const h=handoff(p,j,'90071992547409.91'),k=handoff(q,null);
test('independent multi-project census rolls exact movements and explicit gaps into held close',()=>{
 const result=close(scope,[p,q],[j],[h,k],1,'facts');
 assert.equal(result.paymentMovement.totalDebit,'90071992547409.91');
 assert.equal(result.counts.projects,2);assert.equal(result.counts.unpostedPayments,1);assert.equal(result.counts.unpostedDrafts,1);
 assert.ok(result.blockers.includes('PAYMENT_POSTING_GAPS'));assert.ok(result.blockers.includes('UNPOSTED_DRAFTS'));assert.equal(result.periodCloseAuthorized,false);
 assert.equal(result.reviewPin,close(scope,[q,p],[j],[k,h],1,'facts').reviewPin);
 assert.notEqual(result.reviewPin,close(scope,[p,q],[j],[h,k],1,'updated').reviewPin);
});
test('missing, orphan, mixed, duplicate or foreign scope cannot produce partial Company report',()=>{
 for(const args of [[[p,q],[j],[h]],[[p],[j],[h,k]],[[p],[{...j,projectIds:[p.projectId,q.projectId]}],[h]],[[p],[{...j,sealed:false}],[h]],[[p,p],[j],[h]],[[p],[j],[{...h,scope:{...h.scope,companyId:id(90)}}]]])
  assert.throws(()=>close(scope,...args,0,'facts'),/HOLD/);
});
test('synthetic or unknown nonpayment journals never enter operational movement, empty is held',()=>{
 const r=close(scope,[],[{...j,sourceType:'OTHER',sealed:false}],[],0,'facts');
 assert.equal(r.paymentMovement.totalDebit,'0.00');assert.equal(r.counts.otherJournals,1);assert.equal(r.counts.unsealedJournals,1);
 assert.ok(r.blockers.includes('OTHER_JOURNAL_SOURCES_NOT_ADMITTED'));assert.equal(r.fullLedgerComplete,false);
});
test('strict review command never accepts authorization, identity or malformed pins',()=>{
 const cmd={companyId:scope.companyId,periodId:scope.periodId,expectedReviewPin:null};
 assert.deepEqual(closeCommand(cmd),cmd);
 for(const raw of [{...cmd,lock:true},{...cmd,expectedReviewPin:'x'},{...cmd,companyId:'foreign'},{}])assert.throws(()=>closeCommand(raw),/INVALID/);
});

test('close rejects inconsistent handoff counts and noncanonical or orphan movements',()=>{
 for(const changed of [{...h,approvedPaymentCount:2},{...h,postedPaymentCount:0},{...h,atomicBatchCount:-1},{...h,atomicBatchCount:2},{...h,totals:{...h.totals,postedInbound:'1.2'}},{...h,totals:{...h.totals,postedInbound:'-1.00'}}])
  assert.throws(()=>close(scope,[p],[j],[changed],0,'facts'),/HOLD/);
 assert.throws(()=>close(scope,[q],[],[{...k,totals:{...k.totals,postedInbound:'1.00'}}],0,'facts'),/HOLD/);
});

test('protected invoice movement requires exact journal census and preserves completeness hold',()=>{
 const inv={id:id(11),sourceType:'OPERATIONAL_INVOICE_ACCRUAL',sealed:true,projectIds:[p.projectId]};
 const m={journalId:inv.id,periodId:scope.periodId,projectId:p.projectId,invoiceId:id(12),kind:'AP',amount:'90071992547409.93',evidencePin:'d'.repeat(64)};
 const r=close(scope,[p],[j,inv],[h],0,'facts',[m]);
 assert.equal(r.counts.invoiceJournals,1);assert.equal(r.counts.otherJournals,0);
 assert.equal(r.invoiceMovement.ap,'90071992547409.93');assert.equal(r.invoiceMovement.totalDebit,r.invoiceMovement.totalCredit);
 assert.equal(r.invoiceMovement.sourceCompletenessVerified,false);assert.ok(r.blockers.includes('INVOICE_POSTING_COMPLETENESS_UNVERIFIED'));
 assert.equal(r.fullLedgerComplete,false);
 for(const rows of [[],[m,m],[{...m,projectId:q.projectId}],[{...m,evidencePin:'x'}]])
  assert.throws(()=>close(scope,[p],[j,inv],[h],0,'facts',rows),/HOLD/);
 assert.notEqual(r.reviewPin,close(scope,[p],[j,inv],[h],0,'facts',[{...m,evidencePin:'e'.repeat(64)}]).reviewPin);
});
