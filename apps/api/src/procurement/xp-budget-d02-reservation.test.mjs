import assert from 'node:assert/strict';
import test from 'node:test';
import {Prisma} from '@prisma/client';
import {enforceD02AfterHeldSubmission as enforce} from '../../dist/procurement/xp-budget-d02-reservation.js';
import {validD02DecisionTransition} from '../../dist/procurement/xp-budget-decision-transition.js';
const D=x=>new Prisma.Decimal(x), dim={wbsId:'w',costCodeId:'mat'};
const now=new Date('2026-12-17T10:00:00.000Z');
const approval=(id,entityType,approvalState)=>({id:'approval-'+id,approvalWorkflowId:'workflow',currentStepNo:1,companyId:'c',entityType,entityId:id,approvalState,completedAt:approvalState==='SUBMITTED'?null:now});
function fixture(){
 const commercial={discountAmount:D(0),freightAmount:D(0),additionalChargeAmount:D(0),vatRatePercent:D(0)};
 const po={...commercial,id:'po',companyId:'c',projectId:'p',scopeKind:'SINGLE_PROJECT',currencyCode:'THB',poNumber:'P1',revisionNo:1,cancelledAt:null,submittedByUserId:'maker',approvalInstance:approval('po','PURCHASE_ORDER','APPROVED')};
 const line={...dim,id:'line',quotationAwardId:'award',amount:D(120),allocationCompanyId:null,allocationProjectId:null};
 po.lines=[line];
 const orders=[po];
 const invoices=[];
 const invoice=(id,state,amount,linked=false,mapping=dim)=>{
  const items=[{...mapping,amount:D(amount),purchaseOrderLine:linked?{...line,purchaseOrder:po}:null,goodsReceiptItem:null}];
  invoices.push({id,state,currencyCode:'THB',totalAmount:D(amount),createdByUserId:'maker',approvedByUserId:null,approvedAt:null,approvalInstance:approval(id,'SUPPLIER_INVOICE',state),items});
 };
 invoice('a','APPROVED',30,true);invoice('b','APPROVED',20);invoice('p','SUBMITTED',15);invoice('l','SUBMITTED',25,true);
 const snapshot={budgets:[{projectId:'p',currencyCode:'THB',lines:[{...dim,amount:'500'},{wbsId:'w',costCodeId:'other',amount:'500'}]}],
 familyHeads:[{poNumber:'P1',orderId:'po',revisionNo:1,cancelled:false}],
 commitments:[{projectId:'p',orderId:'po',quotationAwardId:'award',line:{...dim,amount:'120'}}]};
 const report={baseCurrencyCode:'THB',totals:{revisedBudget:D(1000),actualCost:{total:D(50)},remainingCommitment:{total:D(90)}},
 dimensionBreakdown:[{wbs:{id:'w'},costCode:{id:'mat'},revisedBudget:D(500),actualCost:{total:D(50)},remainingCommitment:{total:D(90)}},
 {wbs:{id:'w'},costCode:{id:'other'},revisedBudget:D(500),actualCost:{total:D(0)},remainingCommitment:{total:D(0)}}]};
 const tx={subcontractAgreement:{count:async()=>0},directCostPosting:{count:async()=>0,findMany:async()=>[]},
 purchaseOrder:{findMany:async({where})=>{assert.deepEqual(where.approvalInstanceId,{not:null});return orders;}},
 supplierInvoice:{findMany:async({where})=>{assert.ok(where.OR);return invoices;}},
 approvalAction:{findMany:async({where})=>[{action:where.action,actionByUserId:'checker',actionAt:now,actionByUser:{companyId:'c'},approvalStep:{approvalWorkflowId:'workflow',stepNo:1,workflow:{companyId:'c',entityType:where.approvalInstanceId==='approval-p'?'SUPPLIER_INVOICE':'PURCHASE_ORDER'}}}]},
 auditLog:{findMany:async({where})=>where.action==='APPROVAL_REJECT'?
  [{actorUserId:'checker',actorUser:{companyId:'c'},occurredAt:now,newValues:{approvalInstanceId:'approval-next',approvalState:'REJECTED'}}]:
  [{actorUserId:'checker',oldValues:{lifecycleState:'SUBMITTED'},newValues:{lifecycleState:'CANCELLED',cancelledAt:now.toISOString(),cancellationReason:'Reviewed'}}]}};
 const amend=(amount,mapping=dim)=>orders.push({...po,id:'next',revisionNo:2,previousRevisionId:'po',approvalInstance:approval('next','PURCHASE_ORDER','SUBMITTED'),lines:[{...line,...mapping,id:'next-line',amount:D(amount)}]});
 return {tx,orders,invoices,invoice,amend,snapshot,report,run:()=>enforce({tx,auth:{companyId:'c'}},snapshot,report,'p')};
}
const error=(code,detail)=>e=>e.getResponse?.().code===code&&e.getResponse?.().detail.includes(detail);
test('canonical actual + remaining plus independent pending; linked invoice covered by commitment',async()=>{const r=await fixture().run();assert.equal(r.exposure,'155');assert.equal(r.pendingReservation,'15');assert.equal(r.runtimeAdmission,false)});
test('reject category excess even when project has capacity; reject project excess independently',async()=>{const f=fixture();f.invoice('over','SUBMITTED',400);await assert.rejects(f.run(),error('XP_BUDGET_D02_LIMIT_EXCEEDED','category'));const g=fixture();g.invoice('over','SUBMITTED',900);await assert.rejects(g.run(),error('XP_BUDGET_D02_LIMIT_EXCEEDED','Project'));});
test('increased revision reserves only increment and linked pending overlap; decrease does not free before approval',async()=>{const f=fixture();f.amend(150);assert.equal((await f.run()).pendingReservation,'45');const g=fixture();g.amend(80);assert.equal((await g.run()).pendingReservation,'15');});
test('only reciprocal retained rejection releases a supplier reservation; hold unmapped and changed amendment category',async()=>{const f=fixture();const p=f.invoices.find(i=>i.id==='p');p.state='REJECTED';await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','approval'));Object.assign(p,{approvalInstance:approval('p','SUPPLIER_INVOICE','REJECTED'),rejectedByUserId:'checker',rejectedAt:now,decidedAt:now});assert.equal((await f.run()).pendingReservation,'0');const g=fixture();g.invoice('unmapped','SUBMITTED',1,false,{wbsId:null,costCodeId:null});await assert.rejects(g.run(),error('XP_BUDGET_D02_SOURCE_HOLD','mapping'));const h=fixture();h.amend(130,{wbsId:'w',costCodeId:'other'});await assert.rejects(h.run(),error('XP_BUDGET_D02_SOURCE_HOLD','lineage'));});
test('rejection or reviewed cancellation releases only the pending amendment, not its approved prior exposure',async()=>{const f=fixture();f.amend(150);assert.equal((await f.run()).pendingReservation,'45');const next=f.orders[1];next.approvalInstance=approval('next','PURCHASE_ORDER','REJECTED');assert.equal((await f.run()).pendingReservation,'15');assert.equal((await f.run()).remainingCommitment,'90');next.approvalInstance=approval('next','PURCHASE_ORDER','CANCELLED');await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','without a cancelled order'));Object.assign(next,{cancelledAt:now,cancelledByUserId:'checker',cancellationReason:'Reviewed'});assert.equal((await f.run()).pendingReservation,'15');assert.equal((await f.run()).remainingCommitment,'90');f.tx.auditLog.findMany=async()=>[];await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','cancellation evidence'));});
test('nonzero commercial extras and unsupported subcontract exposure fail closed',async()=>{const f=fixture();f.orders[0].vatRatePercent=D(7);await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','VAT'));const g=fixture();g.tx.subcontractAgreement.count=async()=>1;await assert.rejects(g.run(),error('XP_BUDGET_D02_SOURCE_HOLD','Subcontract'));});
test('hold inconsistent canonical detail and reciprocal approval evidence',async()=>{const f=fixture();f.report.dimensionBreakdown[0].remainingCommitment.total=D(91);await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','reconcile'));const g=fixture();g.invoices[0].approvalInstance.entityId='other';await assert.rejects(g.run(),error('XP_BUDGET_D02_SOURCE_HOLD','approval'));});


test('actual before/after reservation reader exchanges only the approved amendment commitment',async()=>{
 for(const [amount,expectedPending,expectedRemaining,expectedExposure] of [[150,'45','120','185'],[80,'15','50','115']]){
  const f=fixture();f.amend(amount);const before=await f.run();assert.equal(before.pendingReservation,expectedPending);
  const next=f.orders[1];next.approvalInstance=approval('next','PURCHASE_ORDER','APPROVED');
  f.snapshot.familyHeads[0]={poNumber:'P1',orderId:'next',revisionNo:2,cancelled:false};
  f.snapshot.commitments[0]={projectId:'p',orderId:'next',quotationAwardId:'award',line:{...dim,amount:String(amount)}};
  f.report.totals.remainingCommitment.total=D(expectedRemaining);
  f.report.dimensionBreakdown[0].remainingCommitment.total=D(expectedRemaining);
  const after=await f.run();assert.equal(after.remainingCommitment,expectedRemaining);assert.equal(after.pendingReservation,'15');assert.equal(after.exposure,expectedExposure);
  assert.equal(validD02DecisionTransition([before],[after],'AMENDMENT_APPROVAL'),true);
 }
});

test('approved cancellation releases an unconsumed commitment only with complete reciprocal PUR10 case',async()=>{
 const f=fixture();
 // Independent unconsumed PO; recognized actual remains outside this family.
 f.invoices.splice(0,f.invoices.length);f.invoice('b','APPROVED',20);f.invoice('p','SUBMITTED',15);
 f.report.totals.actualCost.total=D(20);f.report.dimensionBreakdown[0].actualCost.total=D(20);
 f.report.totals.remainingCommitment.total=D(120);f.report.dimensionBreakdown[0].remainingCommitment.total=D(120);
 const before=await f.run();assert.equal(before.exposure,'155');
 const supplierAgreementEvidence='Supplier confirmed withdrawal';
 const reason='PUR10 verified Ben cancellation; supplier evidence: '+supplierAgreementEvidence;
 Object.assign(f.orders[0],{cancelledAt:now,cancelledByUserId:'checker',cancellationReason:reason});
 f.snapshot.familyHeads[0].cancelled=true;f.snapshot.commitments=[];
 f.report.totals.remainingCommitment.total=D(0);f.report.dimensionBreakdown[0].remainingCommitment.total=D(0);
 const audit={actorUserId:'checker',oldValues:{lifecycleState:'APPROVED'},newValues:{lifecycleState:'CANCELLED',cancelledAt:now.toISOString(),cancellationReason:reason}};
 const source={companyId:'c',projectId:'p',orderId:'po',poNumber:'P1',revisionNo:1,caseId:'00000000-0000-4000-8000-000000000001',orderUpdatedAt:now.toISOString(),makerUserId:'jai'};
 const events=[['PROPOSE','jai','PM_PENDING',null,null],['PM_FORWARD','pm','BEN_PENDING','pm',null],['BEN_APPROVE','checker','BEN_APPROVED','pm','checker'],['FINALIZE','checker','FINALIZED','pm','checker']].map(([action,actorUserId,status,pmUserId,benUserId],i)=>({id:'e'+i,action,actorUserId,actorUser:{companyId:'c'},newValues:{...source,status,pmUserId,benUserId,version:i+1,previousEventId:i?'e'+(i-1):null,effect:i===3?'PO_CANCELLED':'NO_PO_CHANGE',...(i===3?{poCancelled:true,financePosted:false,supplierAgreed:true,noDepositOrPenalty:true,noDeliveryOrInvoice:true,supplierAgreementEvidence}:{})}}));
 let caseRows=[];
 f.tx.auditLog.findMany=async({where})=>where.entityType==='PURCHASE_ORDER'?[audit]:caseRows;
 await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','cancellation evidence'));
 caseRows=events;const after=await f.run();assert.equal(after.remainingCommitment,'0');assert.equal(after.recognizedActual,'20');assert.equal(after.pendingReservation,'15');assert.equal(after.exposure,'35');assert.equal(validD02DecisionTransition([before],[after],'CANCELLATION'),true);
 caseRows=events.map((e,i)=>i===3?{...e,newValues:{...e.newValues,projectId:'other'}}:e);
 await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','cancellation evidence'));
});

test('pending amendment reserves against the exact current approved predecessor, not a skipped or foreign source',async()=>{
 for(const edit of [{previousRevisionId:'foreign'},{previousRevisionId:null},{revisionNo:3}]){
  const f=fixture();f.amend(150);Object.assign(f.orders[1],edit);
  await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','predecessor'));
 }
});
test('amendment reservation rejects category excess independently of Project excess, without offsetting its existing approved commitment',async()=>{
 const f=fixture();f.amend(470);await assert.rejects(f.run(),error('XP_BUDGET_D02_LIMIT_EXCEEDED','category'));
 const g=fixture();g.amend(1000);await assert.rejects(g.run(),error('XP_BUDGET_D02_LIMIT_EXCEEDED','Project'));
 const ok=fixture();ok.amend(465);const r=await ok.run();assert.equal(r.remainingCommitment,'90');assert.equal(r.pendingReservation,'360');assert.equal(r.exposure,'500');
});

test('PO rejection may release only with one reciprocal scoped audit bound to the terminal decision',async()=>{
 const correct={actorUserId:'checker',actorUser:{companyId:'c'},occurredAt:now,newValues:{approvalInstanceId:'approval-next',approvalState:'REJECTED'}};
 for(const audits of [[],[correct,correct],[{...correct,actorUserId:'maker'}],[{...correct,actorUser:{companyId:'foreign'}}],
   [{...correct,newValues:{...correct.newValues,approvalInstanceId:'wrong'}}],[{...correct,newValues:{...correct.newValues,approvalState:'APPROVED'}}],
   [{...correct,occurredAt:new Date(now.getTime()-1)}]]){
   const f=fixture();f.amend(150);f.orders[1].approvalInstance=approval('next','PURCHASE_ORDER','REJECTED');
   f.tx.auditLog.findMany=async()=>audits;
   await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','rejection audit'));
 }
});
test('PO rejection accepts the same transaction action/audit timestamp even if completion is later',async()=>{
 const f=fixture();f.amend(150);f.orders[1].approvalInstance={...approval('next','PURCHASE_ORDER','REJECTED'),completedAt:new Date(now.getTime()+1)};
 const evidence=await f.run();assert.equal(evidence.remainingCommitment,'90');assert.equal(evidence.pendingReservation,'15');
});
