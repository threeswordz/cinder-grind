import assert from 'node:assert/strict';
import test from 'node:test';
import {Prisma} from '@prisma/client';
import {enforceD02AfterHeldSubmission as enforce} from '../../dist/procurement/xp-budget-d02-reservation.js';
import {validD02DecisionTransition} from '../../dist/procurement/xp-budget-decision-transition.js';
const D=x=>new Prisma.Decimal(x), dim={wbsId:'w',costCodeId:'mat'};
const now=new Date('2026-12-17T10:00:00.000Z');
const approval=(id,entityType,approvalState)=>({id:'approval-'+id,approvalWorkflowId:'workflow',currentStepNo:1,companyId:'c',entityType,entityId:id,approvalState,completedAt:approvalState==='SUBMITTED'?null:now});
// Model the reciprocal persisted sources returned by the relation include.
function pinnedAllocation(line){
 const p=line.allocationProjectId,id=line.quotationAwardId;
 return {...line,purchaseRequestLineId:'pr-'+id,rfqId:'rfq-'+id,rfqLineId:'rl-'+id,
  supplierQuotationId:'sq-'+id,supplierQuotationLineId:'sl-'+id,uomId:'u',quantity:D(1),unitPrice:line.amount,
  purchaseRequestLine:{id:'pr-'+id,uomId:'u',quantity:D(10),purchaseRequest:{companyId:'c',projectId:p},
   rfqLines:[{id:'rl-'+id,rfqId:'rfq-'+id,uomId:'u',quantity:D(10),
    rfq:{id:'rfq-'+id,companyId:'c',projectId:p},
    award:{id,rfqLineId:'rl-'+id,rfqId:'rfq-'+id,uomId:'u',quantity:D(10)}}]},
  rfq:{id:'rfq-'+id,companyId:'c',projectId:p},rfqLine:{id:'rl-'+id,rfqId:'rfq-'+id,purchaseRequestLineId:'pr-'+id,uomId:'u',quantity:D(10)},
  supplierQuotation:{id:'sq-'+id,companyId:'c',rfqId:'rfq-'+id,supplierId:'s',currencyCode:'THB'},
  supplierQuotationLine:{id:'sl-'+id,supplierQuotationId:'sq-'+id,rfqLineId:'rl-'+id,uomId:'u',quantity:D(10)},
  quotationAward:{id,supplierId:'s',rfqId:'rfq-'+id,rfqLineId:'rl-'+id,supplierQuotationId:'sq-'+id,supplierQuotationLineId:'sl-'+id,uomId:'u',quantity:D(10)},
  wbs:{projectId:p},costCode:{companyId:'c'}};
}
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
 const snapshot={budgets:[{id:'budget',revisionNo:1,approvalInstanceId:'approval-budget',projectId:'p',currencyCode:'THB',lines:[{id:'budget-line1',...dim,amount:'500'},{id:'budget-line2',wbsId:'w',costCodeId:'other',amount:'500'}]}],
 familyHeads:[{poNumber:'P1',orderId:'po',revisionNo:1,cancelled:false}],
 commitments:[{projectId:'p',orderId:'po',quotationAwardId:'award',line:{...dim,amount:'120'}}]};
 const report={baseCurrencyCode:'THB',totals:{revisedBudget:D(1000),actualCost:{total:D(50)},remainingCommitment:{total:D(90)}},
 dimensionBreakdown:[{wbs:{id:'w'},costCode:{id:'mat'},revisedBudget:D(500),actualCost:{total:D(50)},remainingCommitment:{total:D(90)}},
 {wbs:{id:'w'},costCode:{id:'other'},revisedBudget:D(500),actualCost:{total:D(0)},remainingCommitment:{total:D(0)}}]};
 const budget=snapshot.budgets[0];
 const revision={...budget,submittedAt:now,submittedByUserId:'maker',submittedBy:{companyId:'c'},
   lines:budget.lines.map(l=>({...l,amount:D(l.amount)})),approvalInstance:{...approval('budget','BUDGET_REVISION','APPROVED'),
     workflow:{companyId:'c',entityType:'BUDGET_REVISION'},actions:[{action:'APPROVE',actionByUserId:'checker',actionAt:now,
     actionByUser:{companyId:'c'},approvalStep:{approvalWorkflowId:'workflow',stepNo:1}}]}};
 const budgetAudits=[{action:'SUBMIT',actorUserId:'maker',actorUser:{companyId:'c'},newValues:{projectId:'p',revisionNo:1,approvalInstanceId:'approval-budget',lineCount:2}},
 {action:'APPROVAL_APPROVE',actorUserId:'checker',actorUser:{companyId:'c'},newValues:{approvalInstanceId:'approval-budget',approvalState:'APPROVED'}}];
 const tx={budgetRevision:{findFirst:async()=>revision},subcontractAgreement:{findMany:async()=>[]},directCostPosting:{count:async()=>0,findMany:async()=>[]},
 purchaseOrder:{findMany:async({where,include})=>{
  assert.deepEqual(where.approvalInstanceId,{not:null});
  assert.deepEqual(include.lines.include.purchaseRequestLine.select.rfqLines,{take:1001,select:{
   id:true,rfqId:true,uomId:true,quantity:true,rfq:{select:{id:true,companyId:true,projectId:true}},
   award:{select:{id:true,rfqLineId:true,rfqId:true,uomId:true,quantity:true}}}});
  return orders;}},
 supplierInvoice:{findMany:async({where})=>{assert.ok(where.OR);return invoices;}},
 approvalAction:{findMany:async({where})=>[{action:where.action,actionByUserId:'checker',actionAt:now,actionByUser:{companyId:'c'},approvalStep:{approvalWorkflowId:'workflow',stepNo:1,workflow:{companyId:'c',entityType:where.approvalInstanceId==='approval-p'?'SUPPLIER_INVOICE':'PURCHASE_ORDER'}}}]},
 auditLog:{findMany:async({where})=>where.action==='APPROVAL_REJECT'?
  [{actorUserId:'checker',actorUser:{companyId:'c'},occurredAt:now,newValues:{approvalInstanceId:'approval-next',approvalState:'REJECTED'}}]:
  [{actorUserId:'checker',oldValues:{lifecycleState:'SUBMITTED'},newValues:{lifecycleState:'CANCELLED',cancelledAt:now.toISOString(),cancellationReason:'Reviewed'}}]}};
 const amend=(amount,mapping=dim)=>orders.push({...po,id:'next',revisionNo:2,previousRevisionId:'po',approvalInstance:approval('next','PURCHASE_ORDER','SUBMITTED'),lines:[{...line,...mapping,id:'next-line',amount:D(amount)}]});
 return {tx,orders,invoices,invoice,amend,snapshot,report,revision,budgetAudits,run:()=>enforce({tx:{...tx,auditLog:{findMany:args=>args.where.entityType==='BUDGET_REVISION'?Promise.resolve(budgetAudits):tx.auditLog.findMany(args)}},auth:{companyId:'c'}},snapshot,report,'p')};
}
const error=(code,detail)=>e=>e.getResponse?.().code===code&&e.getResponse?.().detail.includes(detail);
test('canonical actual + remaining plus independent pending; linked invoice covered by commitment',async()=>{const r=await fixture().run();assert.equal(r.exposure,'155');assert.equal(r.pendingReservation,'15');assert.equal(r.runtimeAdmission,false)});
test('reject category excess even when project has capacity; reject project excess independently',async()=>{const f=fixture();f.invoice('over','SUBMITTED',400);await assert.rejects(f.run(),error('XP_BUDGET_D02_LIMIT_EXCEEDED','category'));const g=fixture();g.invoice('over','SUBMITTED',900);await assert.rejects(g.run(),error('XP_BUDGET_D02_LIMIT_EXCEEDED','Project'));});
test('increased revision reserves only increment and linked pending overlap; decrease does not free before approval',async()=>{const f=fixture();f.amend(150);assert.equal((await f.run()).pendingReservation,'45');const g=fixture();g.amend(80);assert.equal((await g.run()).pendingReservation,'15');});
test('only reciprocal retained rejection releases a supplier reservation; hold unmapped and changed amendment category',async()=>{const f=fixture();const p=f.invoices.find(i=>i.id==='p');p.state='REJECTED';await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','approval'));Object.assign(p,{approvalInstance:approval('p','SUPPLIER_INVOICE','REJECTED'),rejectedByUserId:'checker',rejectedAt:now,decidedAt:now});assert.equal((await f.run()).pendingReservation,'0');const g=fixture();g.invoice('unmapped','SUBMITTED',1,false,{wbsId:null,costCodeId:null});await assert.rejects(g.run(),error('XP_BUDGET_D02_SOURCE_HOLD','mapping'));const h=fixture();h.amend(130,{wbsId:'w',costCodeId:'other'});await assert.rejects(h.run(),error('XP_BUDGET_D02_SOURCE_HOLD','lineage'));});
test('rejection or reviewed cancellation releases only the pending amendment, not its approved prior exposure',async()=>{const f=fixture();f.amend(150);assert.equal((await f.run()).pendingReservation,'45');const next=f.orders[1];next.approvalInstance=approval('next','PURCHASE_ORDER','REJECTED');assert.equal((await f.run()).pendingReservation,'15');assert.equal((await f.run()).remainingCommitment,'90');next.approvalInstance=approval('next','PURCHASE_ORDER','CANCELLED');await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','without a cancelled order'));Object.assign(next,{cancelledAt:now,cancelledByUserId:'checker',cancellationReason:'Reviewed'});assert.equal((await f.run()).pendingReservation,'15');assert.equal((await f.run()).remainingCommitment,'90');f.tx.auditLog.findMany=async()=>[];await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','cancellation evidence'));});
test('unsupported subcontract exposure fails closed',async()=>{const g=fixture();g.tx.subcontractAgreement.findMany=async()=>[{id:'unmapped',companyId:'c',projectId:'p',approvalState:'SUBMITTED',versions:[],workOrders:[],variations:[],certifications:[]}];await assert.rejects(g.run(),error('XP_BUDGET_D02_SOURCE_HOLD','Subcontract'));});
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

test('shared PO reserves the exact approved and proposed amounts by project, not the entire header in both projects',async()=>{
 const f=fixture();
 const po=f.orders[0], line=po.lines[0];
 const other={...line,id:'foreign-line',quotationAwardId:'other-award',allocationCompanyId:'c',allocationProjectId:'q',amount:D(70)};
 Object.assign(po,{projectId:null,scopeKind:'CONSOLIDATED',supplierId:'s'});
 Object.assign(line,pinnedAllocation({...line,allocationCompanyId:'c',allocationProjectId:'p'}));po.lines.push(pinnedAllocation(other));
 // The report of p contains only p's line; q's approved budget is in the locked scope.
 f.snapshot.budgets.push({...f.snapshot.budgets[0],projectId:'q'});
 f.snapshot.commitments.push({projectId:'q',orderId:'po',quotationAwardId:'other-award',line:{...dim,amount:'70'}});
 // Linked expense already carries the allocated source pin.
 Object.assign(f.invoices[0].items[0].purchaseOrderLine,{allocationCompanyId:'c',allocationProjectId:'p'});
 Object.assign(f.invoices[3].items[0].purchaseOrderLine,{allocationCompanyId:'c',allocationProjectId:'p'});
 assert.equal((await f.run()).exposure,'155');
 f.orders.push({...po,id:'next',revisionNo:2,previousRevisionId:'po',
   approvalInstance:approval('next','PURCHASE_ORDER','SUBMITTED'),
   lines:[pinnedAllocation({...line,id:'next-line',amount:D(160)}),pinnedAllocation({...other,id:'next-other',amount:D(90)})]});
 assert.equal((await f.run()).exposure,'195');
 // Moving a stable award between Projects must hold instead of releasing capacity.
 f.orders[1].lines[0].allocationProjectId='q';f.orders[1].lines[1].allocationProjectId='p';
 await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','cross-Project'));
 f.orders.pop();f.snapshot.budgets.pop();
 await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','unlocked'));
});

test('shared family refuses foreign allocation or linked expense scope even when total reconciles',async()=>{
 const f=fixture();const po=f.orders[0],line=po.lines[0];
 Object.assign(po,{projectId:null,scopeKind:'CONSOLIDATED',supplierId:'s'});
 Object.assign(line,{allocationCompanyId:'c',allocationProjectId:'p'});
 po.lines.push({...line,id:'other-line',quotationAwardId:'other-award',allocationProjectId:'q',allocationCompanyId:'foreign'});
 f.snapshot.budgets.push({...f.snapshot.budgets[0],projectId:'q'});
 await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','unlocked'));
 po.lines[1].allocationCompanyId='c';po.lines=po.lines.map(pinnedAllocation);
 await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','stable current'));
});

test('a higher approved budget can expand capacity only with exact reciprocal source, checker and audit evidence',async()=>{
 const f=fixture();f.invoice('over','SUBMITTED',400);
 await assert.rejects(f.run(),error('XP_BUDGET_D02_LIMIT_EXCEEDED','category'));
 f.snapshot.budgets[0].lines[0].amount='600';
 f.revision.lines[0].amount=D(600);
 f.report.dimensionBreakdown[0].revisedBudget=D(600);f.report.totals.revisedBudget=D(1100);
 assert.equal((await f.run()).exposure,'555');
 f.revision.revisionNo=2;
 await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','revision ancestry'));
 f.revision.revisionNo=1;f.revision.approvalInstance.actions[0].actionByUserId='maker';
 await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','revision ancestry'));
 f.revision.approvalInstance.actions[0].actionByUserId='checker';f.budgetAudits.pop();
 await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','revision ancestry'));
});

function mappedSubcontract(){
 const source=(id,entityType)=>({id,companyId:'c',projectId:'p',agreementId:'sub',approvalInstanceId:'approval-'+id,approvalInstance:approval(id,entityType,'APPROVED')});
 const wo={...source('wo','SUBCONTRACT_WORK_ORDER'),approvalState:'APPROVED',wbsElementId:'w',costCodeId:'mat',amount:D(100)};
 const pending={...source('cert2','SUBCONTRACT_CERTIFICATION'),state:'SUBMITTED',reversedAt:null,currencyCode:'THB',certifiedGross:D(10),claimId:'claim2',assessmentId:'assess2'};
 const cert={...source('cert1','SUBCONTRACT_CERTIFICATION'),state:'APPROVED',reversedAt:null,currencyCode:'THB',certifiedGross:D(30),claimId:'claim1',assessmentId:'assess1'};
 for(const c of [cert,pending]){
   c.claim={id:c.claimId,companyId:'c',projectId:'p',agreementId:'sub',currencyCode:'THB',lines:[{id:'line-'+c.id,companyId:'c',projectId:'p',agreementId:'sub',claimId:c.claimId,workOrderId:'wo',amount:c.certifiedGross}]};
   c.assessment={id:c.assessmentId,companyId:'c',projectId:'p',agreementId:'sub',claimId:c.claimId,assessedAmount:c.certifiedGross};
 }
 pending.approvalInstance=approval('cert2','SUBCONTRACT_CERTIFICATION','SUBMITTED');
 return {id:'sub',companyId:'c',projectId:'p',approvalState:'APPROVED',cancelledAt:null,currencyCode:'THB',originalValue:D(100),
 versions:[{...source('v','SUBCONTRACT_AGREEMENT'),versionNo:1,currencyCode:'THB',originalValue:D(100),approvalState:'APPROVED'}],workOrders:[wo],variations:[],certifications:[cert,pending]};
}
test('approved fully mapped subcontract contributes actual 30 and remaining 70, and pending certification 10 does not duplicate the commitment',async()=>{
 const f=fixture(),sub=mappedSubcontract();f.tx.subcontractAgreement.findMany=async()=>[sub];
 f.report.totals.actualCost={total:D(80),subcontract:D(30)};
 f.report.totals.remainingCommitment={total:D(160),subcontract:D(70)};
 f.report.dimensionBreakdown.push({wbs:null,costCode:null,revisedBudget:D(0),
   actualCost:{total:D(30),subcontract:D(30)},remainingCommitment:{total:D(70),subcontract:D(70)}});
 const evidence=await f.run();assert.equal(evidence.exposure,'255');assert.equal(evidence.recognizedActual,'80');
 assert.equal(evidence.remainingCommitment,'160');assert.equal(evidence.pendingReservation,'15');
 f.invoice('over','SUBMITTED',246);await assert.rejects(f.run(),error('XP_BUDGET_D02_LIMIT_EXCEEDED','category'));
});
test('subcontract source holds unallocated ceiling, cross-company proof, partial unmapped certification, over-consumption or pending variation',async()=>{
 const {allocateHeldSubcontractExposure:allocate}=await import('../../dist/procurement/xp-budget-subcontract-exposure.js');
 for(const change of [
  a=>a.workOrders[0].amount=D(99),a=>a.versions[0].approvalInstance.entityId='wrong',
  a=>a.certifications[0].claim.lines[0].workOrderId=null,a=>a.certifications[0].claim.lines[0].amount=D(29),
  a=>a.certifications[1].claim.lines[0].companyId='foreign',a=>a.certifications[1].claim.id=a.certifications[0].claim.id,
  a=>{const c=a.certifications[1];c.certifiedGross=D(71);c.assessment.assessedAmount=D(71);c.claim.lines[0].amount=D(71);},
  a=>a.versions[0].approvalState='SUBMITTED',
 ]){const a=mappedSubcontract();change(a);assert.throws(()=>allocate('c','p',[a]),/Subcontract|Conflict/);}
});

test('connected shared PO scope expands transitively before a write and denies missing Project authority',async()=>{
 const {discoverXpBudgetProjectClosure:closure}=await import('../../dist/procurement/xp-budget-project-closure.js');
 const family=(projects)=>({scopeKind:'CONSOLIDATED',projectId:null,lines:projects.map(p=>({allocationCompanyId:'c',allocationProjectId:p}))});
 const rows={A:family(['p','q']),B:family(['q','r'])};
 const tx={purchaseOrder:{findMany:async({where})=>where.OR?
  Object.entries(rows).filter(([,o])=>o.lines.some(l=>where.OR[1].lines.some.allocationProjectId.in.includes(l.allocationProjectId))).map(([poNumber])=>({poNumber})):
  where.poNumber.in.map(n=>rows[n])}};
 const seen=[];assert.deepEqual(await closure({tx,auth:{companyId:'c'}},['p'],async p=>seen.push(p)),['p','q','r']);
 assert.deepEqual(seen,['p','q','r']);
 await assert.rejects(closure({tx,auth:{companyId:'c'}},['p'],async p=>{if(p==='r')throw Error('DENIED');}),/DENIED/);
 rows.B.lines[1].allocationCompanyId='foreign';
 await assert.rejects(closure({tx,auth:{companyId:'c'}},['p'],async()=>{}),/Conflict|Incomplete/);
});


test('held subcontract reader verifies rejected history before excluding mapped usage',async()=>{
 const {readHeldSubcontractExposure:read}=await import('../../dist/procurement/xp-budget-subcontract-exposure.js');
 const f=fixture(),sub=mappedSubcontract(),c=sub.certifications[1];
 Object.assign(c,{state:'REJECTED',createdByUserId:'maker',submittedByUserId:'maker',
  rejectedByUserId:'checker',rejectedAt:now,decidedAt:now,approvedByUserId:null,approvedAt:null,
  approvalInstance:approval(c.id,'SUBCONTRACT_CERTIFICATION','REJECTED')});
 f.tx.subcontractAgreement.findMany=async ({include})=>{
   assert.ok(include.certifications.where.OR[0].state.in.includes('REJECTED'));
   return [sub];
 };
 const act={action:'REJECT',actionByUserId:'checker',actionAt:now,actionByUser:{companyId:'c'},
  approvalStep:{approvalWorkflowId:'workflow',stepNo:1,workflow:{companyId:'c',entityType:'SUBCONTRACT_CERTIFICATION'}}};
 const audit={actorUserId:'checker',actorUser:{companyId:'c'},occurredAt:now,
   newValues:{approvalInstanceId:c.approvalInstance.id,approvalState:'REJECTED'}};
 f.tx.approvalAction.findMany=async()=>[act];f.tx.auditLog.findMany=async()=>[audit];
 const result=await read(f.tx,'c','p'),row=result.get(JSON.stringify(['w','mat']));
 assert.equal(row.actual.toFixed(),'30');assert.equal(row.remaining.toFixed(),'70');
 for(const bad of [[],[audit,audit],[{...audit,newValues:{...audit.newValues,approvalInstanceId:'wrong'}}]]){
   f.tx.auditLog.findMany=async()=>bad;
   await assert.rejects(read(f.tx,'c','p'),error('XP_BUDGET_D02_SOURCE_HOLD','rejection history'));
 }
 // A reversal label on a rejected certification has no approved origin.
 f.tx.auditLog.findMany=async()=>[audit];c.state='REVERSED';c.reversedAt=now;
 await assert.rejects(read(f.tx,'c','p'),error('XP_BUDGET_D02_SOURCE_HOLD','approval source'));
});

const later=new Date(now.getTime()+1000),category=JSON.stringify(['w','mat']);
const releaseAudit=(oldValues,newValues)=>({actorUserId:'releaser',actorUser:{companyId:'c'},oldValues,newValues});
const reversedHeader={state:'REVERSED',reversedByUserId:'releaser',reversedAt:later,reversalReason:'Correct synthetic record',approvedByUserId:'checker',approvedAt:now};
const reversedValues={state:'REVERSED',reason:'Correct synthetic record',reversedAt:later.toISOString()};
async function releaseFixture(agreements,audits,payments=0){
 const {readHeldSubcontractExposure:read}=await import('../../dist/procurement/xp-budget-subcontract-exposure.js');
 const f=fixture(),asked=[];
 f.tx.subcontractAgreement.findMany=async()=>agreements;
 f.tx.auditLog.findMany=async({where})=>{asked.push(where);return audits[where.entityId]??[];};
 f.tx.subcontractPaymentAllocation={count:async()=>payments};
 return {read:()=>read(f.tx,'c','p'),asked};
}
const held=(f,detail)=>assert.rejects(f.read(),error('XP_BUDGET_D02_SOURCE_HOLD',detail));

test('a proven certification reversal returns its amount to the remaining commitment',async()=>{
 const build=()=>{const sub=mappedSubcontract();Object.assign(sub.certifications[0],reversedHeader);return sub;};
 const good=releaseAudit({state:'APPROVED',certifiedGross:'30.00'},reversedValues);
 const f=await releaseFixture([build()],{cert1:[good]}),row=(await f.read()).get(category);
 assert.deepEqual([row.actual.toFixed(),row.remaining.toFixed()],['0','100']);
 assert.deepEqual(f.asked.map(w=>[w.companyId,w.entityType,w.entityId,w.action]),[['c','SUBCONTRACT_CERTIFICATION','cert1','REVERSE']]);
 for(const audits of [[],[good,good],[{...good,actorUserId:'other'}],[{...good,actorUser:{companyId:'foreign'}}],
  [releaseAudit({state:'APPROVED',certifiedGross:'29.00'},reversedValues)],[releaseAudit({state:'SUBMITTED',certifiedGross:'30.00'},reversedValues)],
  [releaseAudit(good.oldValues,{...reversedValues,reason:'Different'})],[releaseAudit(good.oldValues,{...reversedValues,reversedAt:now.toISOString()})],
  [releaseAudit(null,reversedValues)],[releaseAudit([],reversedValues)]])
  await held(await releaseFixture([build()],{cert1:audits}),'reversal history');
 for(const change of [{reversedByUserId:null},{reversalReason:'  '},{approvedByUserId:null},{approvedAt:null},{approvedAt:new Date(later.getTime()+1)}]){
  const sub=build();Object.assign(sub.certifications[0],change);await held(await releaseFixture([sub],{cert1:[good]}),'reversal history');
 }
 const relabelled=build();relabelled.certifications[0].state='APPROVED';
 await held(await releaseFixture([relabelled],{cert1:[good]}),'contradictory certification reversal');
 await held(await releaseFixture([build()],{cert1:[good]},1),'active payment');
});
test('a reversed variation leaves the ceiling only with its own reversal record',async()=>{
 const build=()=>{const sub=mappedSubcontract();sub.variations=[{id:'var',companyId:'c',projectId:'p',agreementId:'sub',currencyCode:'THB',valueDelta:D(20),
  approvalInstanceId:'approval-var',approvalInstance:approval('var','SUBCONTRACT_VARIATION','APPROVED'),...reversedHeader}];return sub;};
 const good=releaseAudit({state:'APPROVED',valueDelta:'20.00',currentCeiling:'120.00'},{...reversedValues,nextCeiling:'100.00'});
 const row=(await (await releaseFixture([build()],{var:[good]})).read()).get(category);
 assert.deepEqual([row.actual.toFixed(),row.remaining.toFixed()],['30','70']);
 await held(await releaseFixture([build()],{}),'reversal history');
 await held(await releaseFixture([build()],{var:[releaseAudit({state:'APPROVED',valueDelta:'19.00'},reversedValues)]}),'reversal history');
 const label=build();label.variations[0].state='APPROVED';await held(await releaseFixture([label],{var:[good]}),'contradictory variation reversal');
 const foreign=build();foreign.variations[0].approvalInstance.companyId='foreign';await held(await releaseFixture([foreign],{var:[good]}),'approval source');
});
test('a cancelled agreement releases its commitment only when proven and unused',async()=>{
 const build=()=>{const sub=mappedSubcontract();return Object.assign(sub,{id:'gone',workOrders:[],certifications:[],approvalState:'CANCELLED',firstApprovedAt:now,
  cancelledAt:later,cancelledByUserId:'releaser',cancellationReason:'Synthetic scope withdrawn',
  versions:[{...sub.versions[0],id:'gone-v',agreementId:'gone',approvalInstanceId:'approval-gone-v',approvalInstance:approval('gone-v','SUBCONTRACT_AGREEMENT','APPROVED')}]});};
 const good=releaseAudit({approvalState:'APPROVED'},{approvalState:'CANCELLED',cancelledAt:later.toISOString(),cancellationReason:'Synthetic scope withdrawn'});
 const row=(await (await releaseFixture([build(),mappedSubcontract()],{gone:[good]})).read()).get(category);
 assert.deepEqual([row.actual.toFixed(),row.remaining.toFixed()],['30','70']);
 await held(await releaseFixture([build()],{}),'cancellation history');
 await held(await releaseFixture([build()],{gone:[{...good,newValues:{...good.newValues,cancellationReason:'Different'}}]}),'cancellation history');
 for(const change of [a=>{a.workOrders=mappedSubcontract().workOrders;},a=>{a.certifications=[mappedSubcontract().certifications[1]];},
  a=>{a.versions[0].approvalState='SUBMITTED';},a=>{a.companyId='foreign';}]){
  const sub=build();change(sub);await held(await releaseFixture([sub],{gone:[good]}),'active usage');
 }
 const none=build();none.versions=[];await held(await releaseFixture([none],{gone:[good]}),'no approved version');
 const label=build();label.approvalState='APPROVED';await held(await releaseFixture([label],{gone:[good]}),'agreement lifecycle');
});

test('a release preview omits only one live approved target and keeps every other hold',async()=>{
 const {readHeldSubcontractRelease:preview}=await import('../../dist/procurement/xp-budget-subcontract-exposure.js');
 const run=(agreements,entityType,id)=>{const f=fixture();f.tx.subcontractAgreement.findMany=async()=>agreements;f.tx.auditLog.findMany=async()=>[];
  return preview(f.tx,'c','p',{entityType,id});};
 const shown=r=>[r.target&&Object.values(r.target).map(v=>v.toFixed()),...['actual','remaining'].map(k=>r.categories.get(category)[k].toFixed())];
 const fails=(agreements,type,id,detail)=>assert.rejects(run(agreements,type,id),error('XP_BUDGET_D02_SOURCE_HOLD',detail));
 assert.deepEqual(shown(await run([mappedSubcontract()],'SUBCONTRACT_CERTIFICATION','cert1')),[['30','0','30'],'0','100']);
 // Not in this Project: nothing is omitted and no target is claimed.
 assert.deepEqual(shown(await run([mappedSubcontract()],'SUBCONTRACT_CERTIFICATION','elsewhere')),[null,'30','70']);
 // A target identifier of another kind never matches.
 assert.deepEqual(shown(await run([mappedSubcontract()],'SUBCONTRACT_VARIATION','cert1')),[null,'30','70']);
 await fails([mappedSubcontract()],'SUBCONTRACT_CERTIFICATION',mappedSubcontract().certifications[1].id,'not a live approved release target');
 const varied=value=>{const sub=mappedSubcontract();sub.variations=[{id:'var',companyId:'c',projectId:'p',agreementId:'sub',currencyCode:'THB',valueDelta:D(value),state:'APPROVED',reversedAt:null,
  approvalInstanceId:'approval-var',approvalInstance:approval('var','SUBCONTRACT_VARIATION','APPROVED')}];return sub;};
 assert.deepEqual(shown(await run([varied(20)],'SUBCONTRACT_VARIATION','var')),[['0','20','0'],'30','70']);
 assert.deepEqual(shown(await run([varied(-20)],'SUBCONTRACT_VARIATION','var')),[['0','0','20'],'30','70']);
 await fails([varied(20)],'SUBCONTRACT_CERTIFICATION','cert1','ceiling is not fully allocated');
 const foreign=varied(20);foreign.variations[0].approvalInstance.companyId='foreign';await fails([foreign],'SUBCONTRACT_VARIATION','var','approval source');
 const spare=()=>{const sub=mappedSubcontract();return Object.assign(sub,{id:'spare',workOrders:[],certifications:[],originalValue:D(50),
  versions:[{...sub.versions[0],id:'spare-v',agreementId:'spare',originalValue:D(50),approvalInstanceId:'approval-spare-v',approvalInstance:approval('spare-v','SUBCONTRACT_AGREEMENT','APPROVED')}]});};
 assert.deepEqual(shown(await run([mappedSubcontract(),spare()],'SUBCONTRACT_AGREEMENT','spare')),[['0','50','0'],'30','70']);
 await fails([mappedSubcontract(),spare()],'SUBCONTRACT_CERTIFICATION','cert1','ceiling is not fully allocated');
 await fails([mappedSubcontract()],'SUBCONTRACT_AGREEMENT','sub','active usage');
});

test('unknown or negative header components and any extra charge are held',async()=>{
 for(const field of ['discountAmount','freightAmount','additionalChargeAmount','vatRatePercent']){
  for(const value of field==='additionalChargeAmount'?[null,D(1),D(-1)]:[null,D(-1)]){
   const f=fixture();f.orders[0][field]=value;
   await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','allocation'));
  }
 }
});
test('an otherwise balanced consolidated reservation cannot consume a foreign or altered retained source',async()=>{
 const f=fixture(),po=f.orders[0],line=po.lines[0];
 Object.assign(po,{projectId:null,scopeKind:'CONSOLIDATED',supplierId:'s'});
 Object.assign(line,pinnedAllocation({...line,allocationCompanyId:'c',allocationProjectId:'p'}));
 po.lines.push(pinnedAllocation({...line,id:'other-line',quotationAwardId:'other-award',allocationProjectId:'q',amount:D(70)}));
 f.snapshot.budgets.push({...f.snapshot.budgets[0],projectId:'q'});
 f.snapshot.commitments.push({projectId:'q',orderId:'po',quotationAwardId:'other-award',line:{...dim,amount:'70'}});
 for(const i of [0,3])Object.assign(f.invoices[i].items[0].purchaseOrderLine,{allocationCompanyId:'c',allocationProjectId:'p'});
 assert.equal((await f.run()).exposure,'155');
 // The entire shared allocation must reconcile, even for the other Project.
 const other=po.lines[1],rfq=other.rfq;
 other.rfq={...rfq,projectId:'p'};
 await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','Retained allocation'));
 other.rfq=rfq;other.unitPrice=D('70.0001');
 await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','Retained allocation'));
});

test('shared reservation requires complete exact split-award evidence for every allocated Project',async()=>{
 const f=fixture(),po=f.orders[0],line=po.lines[0];
 Object.assign(po,{projectId:null,scopeKind:'CONSOLIDATED',supplierId:'s'});
 Object.assign(line,pinnedAllocation({...line,allocationCompanyId:'c',allocationProjectId:'p'}));
 const other=pinnedAllocation({...line,id:'other-line',quotationAwardId:'other-award',allocationProjectId:'q',amount:D(70)});
 po.lines.push(other);
 f.snapshot.budgets.push({...f.snapshot.budgets[0],projectId:'q'});
 f.snapshot.commitments.push({projectId:'q',orderId:'po',quotationAwardId:'other-award',line:{...dim,amount:'70'}});
 for(const i of [0,3])Object.assign(f.invoices[i].items[0].purchaseOrderLine,{allocationCompanyId:'c',allocationProjectId:'p'});
 const demand=other.purchaseRequestLine,rows=demand.rfqLines;
 demand.quantity=D('12.0001');
 const split={id:'split-line',rfqId:'split-rfq',uomId:'u',quantity:D('2.0001'),
  rfq:{id:'split-rfq',companyId:'c',projectId:'q'},
  award:{id:'split-award',rfqLineId:'split-line',rfqId:'split-rfq',uomId:'u',quantity:D('2.0001')}};
 rows.push(split);
 assert.equal((await f.run()).exposure,'155');
 const denied=()=>assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','Retained allocation'));
 demand.quantity=D('12');await denied();demand.quantity=D('12.0001');
 split.rfq.projectId='p';await denied();split.rfq.projectId='q';
 split.rfq.companyId='foreign';await denied();split.rfq.companyId='c';
 delete demand.rfqLines;await denied();
 demand.rfqLines=[];await denied();
 demand.rfqLines=[split];await denied();demand.rfqLines=rows;
 assert.equal((await f.run()).exposure,'155');
});

test('an approved order counts its full cost while the canonical pre-VAT report still reconciles',async()=>{
 // Net 120 - 10 + 20 = 130, plus 10% VAT = 143; approved invoice 30 leaves 113.
 const f=fixture();Object.assign(f.orders[0],{discountAmount:D(10),freightAmount:D(20),vatRatePercent:D(10)});
 const r=await f.run();
 assert.deepEqual([r.recognizedActual,r.remainingCommitment,r.pendingReservation,r.exposure],['50','113','15','178']);
 assert.equal(r.categories.find(c=>c.category===JSON.stringify(['w','mat'])).remainingCommitment,'113');
 f.report.dimensionBreakdown[0].remainingCommitment.total=D(113);f.report.totals.remainingCommitment.total=D(113);
 await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','reconcile'));
});
test('VAT alone can exceed a category limit that the item value fits',async()=>{
 // Exposure is 50 actual + 90 remaining + 15 pending + 345 = 500, exactly the limit.
 const amend=vat=>{const f=fixture();f.amend(465);f.orders[1].vatRatePercent=D(vat);return f;};
 assert.equal((await amend(0).run()).exposure,'500');
 await assert.rejects(amend('0.01').run(),error('XP_BUDGET_D02_LIMIT_EXCEEDED','category'));
});
test('an amendment reserves only its full-cost increase and approval exchanges it exactly',async()=>{
 const f=fixture();f.amend(150);f.orders[0].vatRatePercent=D(7);f.orders[1].vatRatePercent=D(7);
 // 128.40 approved and 160.50 proposed; 30 already invoiced.
 const before=await f.run();assert.deepEqual([before.remainingCommitment,before.pendingReservation,before.exposure],['98.4','47.1','195.5']);
 f.orders[1].approvalInstance=approval('next','PURCHASE_ORDER','APPROVED');
 f.snapshot.familyHeads[0]={poNumber:'P1',orderId:'next',revisionNo:2,cancelled:false};
 f.snapshot.commitments[0]={projectId:'p',orderId:'next',quotationAwardId:'award',line:{...dim,amount:'150'}};
 f.report.totals.remainingCommitment.total=D(120);f.report.dimensionBreakdown[0].remainingCommitment.total=D(120);
 const after=await f.run();assert.deepEqual([after.remainingCommitment,after.pendingReservation,after.exposure],['130.5','15','195.5']);
 assert.equal(validD02DecisionTransition([before],[after],'AMENDMENT_APPROVAL'),true);
});
test('a shared order allocates freight over every Project item, not only the current Project',async()=>{
 const f=fixture(),po=f.orders[0],line=po.lines[0];
 Object.assign(po,{projectId:null,scopeKind:'CONSOLIDATED',supplierId:'s',freightAmount:D(19),vatRatePercent:D(7)});
 Object.assign(line,pinnedAllocation({...line,allocationCompanyId:'c',allocationProjectId:'p'}));
 po.lines.push(pinnedAllocation({...line,id:'other-line',quotationAwardId:'other-award',allocationProjectId:'q',amount:D(70)}));
 f.snapshot.budgets.push({...f.snapshot.budgets[0],projectId:'q'});
 f.snapshot.commitments.push({projectId:'q',orderId:'po',quotationAwardId:'other-award',line:{...dim,amount:'70'}});
 for(const i of [0,3])Object.assign(f.invoices[i].items[0].purchaseOrderLine,{allocationCompanyId:'c',allocationProjectId:'p'});
 // (120 + 12 freight) x 1.07 = 141.24, less the approved 30 invoice.
 const r=await f.run();assert.equal(r.remainingCommitment,'111.24');assert.equal(r.exposure,'176.24');
});
