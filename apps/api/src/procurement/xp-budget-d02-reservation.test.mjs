import assert from 'node:assert/strict';
import test from 'node:test';
import {Prisma} from '@prisma/client';
import {enforceD02AfterHeldSubmission as enforce} from '../../dist/procurement/xp-budget-d02-reservation.js';
const D=x=>new Prisma.Decimal(x), dim={wbsId:'w',costCodeId:'mat'};
const approval=(id,entityType,approvalState)=>({companyId:'c',entityType,entityId:id,approvalState,completedAt:approvalState==='APPROVED'?new Date():null});
function fixture(){
 const commercial={discountAmount:D(0),freightAmount:D(0),additionalChargeAmount:D(0),vatRatePercent:D(0)};
 const po={...commercial,id:'po',companyId:'c',projectId:'p',scopeKind:'SINGLE_PROJECT',currencyCode:'THB',poNumber:'P1',revisionNo:1,cancelledAt:null,approvalInstance:approval('po','PURCHASE_ORDER','APPROVED')};
 const line={...dim,id:'line',quotationAwardId:'award',amount:D(120),allocationCompanyId:null,allocationProjectId:null};
 po.lines=[line];
 const orders=[po];
 const invoices=[];
 const invoice=(id,state,amount,linked=false,mapping=dim)=>{
  const items=[{...mapping,amount:D(amount),purchaseOrderLine:linked?{...line,purchaseOrder:po}:null,goodsReceiptItem:null}];
  invoices.push({id,state,currencyCode:'THB',totalAmount:D(amount),approvalInstance:approval(id,'SUPPLIER_INVOICE',state),items});
 };
 invoice('a','APPROVED',30,true);invoice('b','APPROVED',20);invoice('p','SUBMITTED',15);invoice('l','SUBMITTED',25,true);
 const snapshot={budgets:[{projectId:'p',currencyCode:'THB',lines:[{...dim,amount:'500'},{wbsId:'w',costCodeId:'other',amount:'500'}]}],
 familyHeads:[{poNumber:'P1',orderId:'po',revisionNo:1,cancelled:false}],
 commitments:[{projectId:'p',orderId:'po',quotationAwardId:'award',line:{...dim,amount:'120'}}]};
 const report={baseCurrencyCode:'THB',totals:{revisedBudget:D(1000),actualCost:{total:D(50)},remainingCommitment:{total:D(90)}},
 dimensionBreakdown:[{wbs:{id:'w'},costCode:{id:'mat'},revisedBudget:D(500),actualCost:{total:D(50)},remainingCommitment:{total:D(90)}},
 {wbs:{id:'w'},costCode:{id:'other'},revisedBudget:D(500),actualCost:{total:D(0)},remainingCommitment:{total:D(0)}}]};
 const tx={subcontractAgreement:{count:async()=>0},directCostPosting:{count:async()=>0,findMany:async()=>[]},
 purchaseOrder:{findMany:async({where})=>{assert.deepEqual(where.approvalInstance.is.approvalState.in,['APPROVED','SUBMITTED']);return orders.filter(o=>['APPROVED','SUBMITTED'].includes(o.approvalInstance.approvalState));}},
 supplierInvoice:{findMany:async({where})=>{assert.deepEqual(where.state.in,['APPROVED','SUBMITTED']);return invoices.filter(i=>['APPROVED','SUBMITTED'].includes(i.state));}}};
 const amend=(amount,mapping=dim)=>orders.push({...po,id:'next',revisionNo:2,approvalInstance:approval('next','PURCHASE_ORDER','SUBMITTED'),lines:[{...line,...mapping,id:'next-line',amount:D(amount)}]});
 return {tx,orders,invoices,invoice,amend,snapshot,report,run:()=>enforce({tx,auth:{companyId:'c'}},snapshot,report,'p')};
}
const error=(code,detail)=>e=>e.getResponse?.().code===code&&e.getResponse?.().detail.includes(detail);
test('canonical actual + remaining plus independent pending; linked invoice covered by commitment',async()=>{const r=await fixture().run();assert.equal(r.exposure,'155');assert.equal(r.pendingReservation,'15');assert.equal(r.runtimeAdmission,false)});
test('reject category excess even when project has capacity; reject project excess independently',async()=>{const f=fixture();f.invoice('over','SUBMITTED',400);await assert.rejects(f.run(),error('XP_BUDGET_D02_LIMIT_EXCEEDED','category'));const g=fixture();g.invoice('over','SUBMITTED',900);await assert.rejects(g.run(),error('XP_BUDGET_D02_LIMIT_EXCEEDED','Project'));});
test('increased revision reserves only increment and linked pending overlap; decrease does not free before approval',async()=>{const f=fixture();f.amend(150);assert.equal((await f.run()).pendingReservation,'45');const g=fixture();g.amend(80);assert.equal((await g.run()).pendingReservation,'15');});
test('rejected pending invoice excluded; hold unmapped and changed amendment category',async()=>{const f=fixture();f.invoices.find(i=>i.id==='p').state='REJECTED';assert.equal((await f.run()).pendingReservation,'0');const g=fixture();g.invoice('unmapped','SUBMITTED',1,false,{wbsId:null,costCodeId:null});await assert.rejects(g.run(),error('XP_BUDGET_D02_SOURCE_HOLD','mapping'));const h=fixture();h.amend(130,{wbsId:'w',costCodeId:'other'});await assert.rejects(h.run(),error('XP_BUDGET_D02_SOURCE_HOLD','lineage'));});
test('nonzero commercial extras and unsupported subcontract exposure fail closed',async()=>{const f=fixture();f.orders[0].vatRatePercent=D(7);await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','VAT'));const g=fixture();g.tx.subcontractAgreement.count=async()=>1;await assert.rejects(g.run(),error('XP_BUDGET_D02_SOURCE_HOLD','Subcontract'));});
test('hold inconsistent canonical detail and reciprocal approval evidence',async()=>{const f=fixture();f.report.dimensionBreakdown[0].remainingCommitment.total=D(91);await assert.rejects(f.run(),error('XP_BUDGET_D02_SOURCE_HOLD','reconcile'));const g=fixture();g.invoices[0].approvalInstance.entityId='other';await assert.rejects(g.run(),error('XP_BUDGET_D02_SOURCE_HOLD','approval'));});
