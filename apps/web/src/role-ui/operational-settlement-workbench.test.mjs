import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(specifier,context,next){if(['./operational-gl-policy','./ledger-contract','./settlement-draft-preview'].includes(specifier))return next(specifier+'.ts',context);return next(specifier,context);}});
const {settlementCommand,buildSettlementReview}=await import('../../../api/src/accounting/operational-settlement-review.ts');hook.deregister();
const {pinSettlementCommand,validateSettlementReview,createOperationalSettlementPort}=await import('../accounting/operational-settlement-workbench.ts');
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const scope={companyId:id(1),userId:id(2)},projectId=id(3),periodId=id(4),snapshotPin='a'.repeat(64);
const hscope={companyId:scope.companyId,projectId,periodId,from:'2026-01-01',through:'2026-01-31',locked:true};
const apScope={companyId:scope.companyId,projectId,counterpartyId:id(5),currencyCode:'THB'},arScope={...apScope,counterpartyId:id(6)};
const apInvoice={...apScope,id:id(20),kind:'AP',basis:'APPROVED',basisEvidence:{type:'APPROVAL_REFERENCE',approvalInstanceId:id(30)},amount:'100.00',approvedAllocated:'55.00'};
const arInvoice={...arScope,id:id(21),kind:'AR',basis:'LEGACY_APPROVED',basisEvidence:{type:'APPROVAL_REFERENCE',approvalInstanceId:null},amount:'12.00',approvedAllocated:'5.00'};
const allocation=(n,p,i,kind,amount,s)=>({...s,id:id(n),paymentId:id(p),invoiceId:id(i),kind,amount});
const a1=allocation(41,11,20,'AP','20.00',apScope),a2=allocation(42,12,20,'AP','25.00',apScope),other=allocation(43,99,20,'AP','10.00',apScope),a3=allocation(44,13,21,'AR','5.00',arScope);
const p=(n,kind,amount,posted=false)=>({paymentId:id(n),postingDate:'2026-01-03',direction:kind==='AR'?'INBOUND':'OUTBOUND',kind,amount,state:posted?'POSTED':kind==='OTHER'?'UNSUPPORTED_SOURCE':'NOT_POSTED',journalId:posted?id(n+100):null});
const rows=[p(11,'AP','20.00',true),p(12,'AP','25.00'),p(13,'AR','5.00'),p(14,'OTHER','3.00'),p(15,'AP','2.00')];
const handoff={scope:hscope,snapshotPin,rows,totals:{approvedInbound:'5.00',approvedOutbound:'50.00',postedInbound:'0.00',postedOutbound:'20.00'}};
const close={scope:{companyId:scope.companyId,periodId,from:hscope.from,through:hscope.through,closedAt:'2026-02-01T00:00:00.000Z'},projectReviews:[{projectId,snapshotPin,approvedPayments:5,postedPayments:1}]};
const cmd=pinSettlementCommand(scope,close,projectId,null);
const source=(row,own,all,invoice,s)=>({paymentId:row.paymentId,heldReason:null,source:{payment:{...s,id:row.paymentId,direction:row.direction,state:'APPROVED',cancelledAt:null,amount:row.amount,approvalId:id(31),approvalActionId:id(32),approvalWorkflowId:id(33),approvalStepNo:1,approvedAt:'2026-01-03T00:00:00.000Z',approvalCompletedAt:'2026-01-03T00:00:00.000Z',makerId:id(34),checkerId:id(35)},paymentDate:row.postingDate,byPayment:[own],byInvoice:all,invoices:[invoice]}});
const sources=[source(rows[0],a1,[a1,a2,other],apInvoice,apScope),source(rows[1],a2,[a1,a2,other],apInvoice,apScope),source(rows[2],a3,[a3],arInvoice,arScope),{paymentId:id(14),source:null,heldReason:'UNSUPPORTED_PAYMENT_SOURCE'},{paymentId:id(15),source:null,heldReason:'NO_AP_AR_ALLOCATIONS'}];
const run=(c=cmd,h=handoff,s=sources)=>buildSettlementReview(settlementCommand(c),h,s);
test('distinct invoice totals across approved payments are not double counted; posted and held separate',()=>{
 const r=run();assert.equal(r.reconciledPaymentCount,3);assert.equal(r.heldPaymentCount,2);assert.equal(r.allocationCount,3);assert.equal(r.invoices.length,2);
 assert.deepEqual(r.outbound,{approved:'50.00',reconciled:'45.00',held:'5.00',posted:'20.00',unpostedReconciled:'25.00'});
 const ap=r.invoices.find(i=>i.kind==='AP');assert.equal(ap.periodAllocated,'45.00');assert.equal(ap.otherCurrentApprovedAllocated,'10.00');assert.equal(ap.currentOutstanding,'45.00');assert.equal(ap.postedPeriodAllocated,'20.00');
 assert.equal(r.invoices.find(i=>i.kind==='AR').basis,'LEGACY_APPROVED');assert.equal(r.periodEndBalancesVerified,false);assert.equal(r.bankSettlementVerified,false);
 assert.equal(validateSettlementReview(cmd,close,r).invoices.length,2);
});
test('complete exact recheck detects later approved allocations with unchanged handoff',()=>{
 const r=run();assert.deepEqual(run({...cmd,expectedReviewPin:r.reviewPin}),r);
 const edited=sources.map(s=>s.source?.payment.direction==='OUTBOUND'?{...s,source:{...s.source,byInvoice:[a1,a2,{...other,amount:'10.01'}],invoices:[{...apInvoice,approvedAllocated:'55.01'}]}}:s);
 assert.throws(()=>run({...cmd,expectedReviewPin:r.reviewPin},handoff,edited),/CHANGED/);
 const updated=run(cmd,handoff,edited);assert.equal(updated.invoices[0].currentOutstanding,'44.99');assert.equal(updated.invoices[0].periodAllocated,'45.00');assert.equal(updated.handoffPin,r.handoffPin);
});
test('independent source membership, approval, and proof disagreements fail closed',()=>{
 assert.throws(()=>run(cmd,handoff,sources.slice(1)),/HOLD/);
 assert.throws(()=>run(cmd,handoff,[...sources,{...sources[0]}]),/HOLD/);
 assert.throws(()=>run(cmd,handoff,[{...sources[0],source:null,heldReason:'NO_AP_AR_ALLOCATIONS'},...sources.slice(1)]),/HOLD/);
 assert.throws(()=>run(cmd,handoff,[{...sources[0],source:{...sources[0].source,payment:{...sources[0].source.payment,checkerId:sources[0].source.payment.makerId}}},...sources.slice(1)]),/HOLD/);
 const changed={...sources[1],source:{...sources[1].source,byInvoice:[a1,a2,{...other,amount:'10.01'}],invoices:[{...apInvoice,approvedAllocated:'55.01'}]}};
 assert.throws(()=>run(cmd,handoff,[sources[0],changed,...sources.slice(2)]),/HOLD/);
 assert.throws(()=>run({...cmd,expectedHandoffPin:'b'.repeat(64)}),/CHANGED/);
 assert.throws(()=>run({...cmd,companyId:id(99)}),/HOLD/);
 assert.throws(()=>run(cmd,{...handoff,totals:{...handoff.totals,postedOutbound:'20.01'}}),/HOLD/);
});
test('client rejects invented totals/rows, duplicate allocations, false authority and scope',()=>{
 const r=run();for(const patch of [{bankSettlementVerified:true},{periodEndBalancesVerified:true},{scope:{...r.scope,projectId:id(98)}},{invoices:r.invoices.slice(1)},{invoices:[{...r.invoices[0],currentOutstanding:'44.00'},r.invoices[1]]},{outbound:{...r.outbound,posted:'21.00'}},{payments:[{...r.payments[0],allocations:[...r.payments[0].allocations,...r.payments[0].allocations]},...r.payments.slice(1)]}])assert.throws(()=>validateSettlementReview(cmd,close,{...r,...patch}),/HOLD/);
});
test('identity-bound HTTP review and exact recheck, bounded census',async()=>{
 const r=run(),calls=[],port=createOperationalSettlementPort(async(path,init)=>{calls.push({path,init});return {data:r};},scope);
 await port(scope,close,cmd);await port(scope,close,{...cmd,expectedReviewPin:r.reviewPin});
 assert.equal(calls[0].path,'/accounting/operational/close/allocations/review');assert.equal(calls[0].init.cache,'no-store');assert.deepEqual(JSON.parse(calls[1].init.body),{...cmd,expectedReviewPin:r.reviewPin});
 await assert.rejects(port({...scope,userId:id(99)},close,cmd),/HOLD/);
 assert.throws(()=>pinSettlementCommand(scope,{...close,projectReviews:[{...close.projectReviews[0],approvedPayments:101}]},projectId,null),/HOLD/);
});
