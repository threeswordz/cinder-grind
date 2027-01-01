// Owner-approved BEN03/D02 bounded technical basis, 17 Dec 2026.
// No operational role or admission. This reader runs only within the owned
// fenced submission transaction, AFTER the real command writes SUBMITTED.
// That row is the reservation: any denial rolls the command/audit/replay/
// fence back. Rejected/cancelled rows never qualify; approved spend moves
// into canonical actual/commitment. Unsupported families fail closed.
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CostControlService } from '../cost-control/cost-control.service';
import { sumCostControlDecimals, remainingCostCommitment } from '../cost-control/cost-control.service';
import type { XpAuthorityReadTransaction } from '../authorization/xp-authority-transaction';
import type { readXpBudgetSources } from './xp-budget-source-reader';
import {assertHeldBudgetRevision} from './xp-budget-revision-evidence';
import {readHeldSubcontractExposure} from './xp-budget-subcontract-exposure';
import {poCancellationReleases,poRejectionReleases,supplierRejectionReleases,terminalReservationDecision} from './xp-budget-terminal-reservation';
import {allocateXpOrderCost} from './xp-budget-charge-allocation';
import {validRetainedXpAllocation} from './xp-budget-retained-allocation';
import {validD02ConsolidatedCancellation} from './xp-budget-consolidated-cancellation';

type D = Prisma.Decimal;
type Snapshot = Awaited<ReturnType<typeof readXpBudgetSources<Prisma.TransactionClient>>>;
type Report = Awaited<ReturnType<CostControlService['readHeldBudgetCategoryExposure']>>;
type Dimension = {wbsId:string|null;costCodeId:string|null};
type Approval = {companyId:string;entityType:string;entityId:string;approvalState:string;completedAt:Date|null}|null;
function hold(reason:string): never {
  throw new ConflictException({code:'XP_BUDGET_D02_SOURCE_HOLD',detail:reason});
}
function reject(level:string):never {
  throw new ConflictException({code:'XP_BUDGET_D02_LIMIT_EXCEEDED',detail:'Approved '+level+' Cost BOQ limit would be exceeded.'});
}
const zero=()=>new Prisma.Decimal(0);
const add=(a:D,b:D)=>sumCostControlDecimals([a,b]);
const sub=(a:D,b:D)=>sumCostControlDecimals([a,b.negated()]);
const max=(a:D,b:D)=>a.greaterThan(b)?a:b;
const positive=(a:D)=>max(a,zero());
function category(line:Dimension) {
  if(!line.wbsId||!line.costCodeId) return hold('Missing explicit WBS / cost category mapping.');
  return JSON.stringify([line.wbsId,line.costCodeId]);
}
function increment(map:Map<string,D>,key:string,amount:D){map.set(key,add(map.get(key)??zero(),amount));}
function validAmount(a:D) {if(!a.isFinite()||a.isNegative()) hold('Negative or invalid cost requires explicit allocation evidence.');}
function reciprocal(a:Approval,id:string,companyId:string,type:string,state:string) {
  if(!a||a.companyId!==companyId||a.entityId!==id||a.entityType!==type||a.approvalState!==state||
     (state==='SUBMITTED'?a.completedAt!==null:a.completedAt===null)) hold('Non-reciprocal approval evidence.');
}

async function terminalDecision(tx:Prisma.TransactionClient,a:NonNullable<Approval>&{id:string;approvalWorkflowId:string;currentStepNo:number},makerId:string|null,action:'REJECT'|'CANCEL') {
  const decisions=await tx.approvalAction.findMany({where:{approvalInstanceId:a.id,action},take:2,
    select:{action:true,actionByUserId:true,actionAt:true,actionByUser:{select:{companyId:true}},approvalStep:{select:{approvalWorkflowId:true,stepNo:true,workflow:{select:{companyId:true,entityType:true}}}}}});
  const result=terminalReservationDecision({companyId:a.companyId,entityType:a.entityType,workflowId:a.approvalWorkflowId,stepNo:a.currentStepNo,
    completedAt:a.completedAt,action,makerId,decisions:decisions.map(d=>({action:d.action,actorId:d.actionByUserId,
      actionAt:d.actionAt,actorCompanyId:d.actionByUser.companyId,stepWorkflowId:d.approvalStep.approvalWorkflowId,
      workflowCompanyId:d.approvalStep.workflow.companyId,workflowEntityType:d.approvalStep.workflow.entityType,stepNo:d.approvalStep.stepNo}))});
  if(!result)hold('Missing or contradictory terminal approval evidence.');
  return result!;
}

// The submitted PO itself supplies historical/current reservation evidence.
// For an amendment, keep the previous approved exposure until decision and
// reserve only positive incremental exposure per stable lineage. No release
// ahead of approval; moved/removed lineage or ambiguous allocation is held.
export async function enforceD02AfterHeldSubmission(
  scope:XpAuthorityReadTransaction, snapshot:Snapshot, report:Report, projectId:string,
) {
  const {tx,auth}=scope, companyId=auth.companyId;
  const projectScope={companyId,projectId};
  const lockedProjects=new Set(snapshot.budgets.map(b=>b.projectId));
  const budget=snapshot.budgets.find(b=>b.projectId===projectId);
  if(!budget||budget.currencyCode!=='THB'||report.baseCurrencyCode!=='THB') hold('Missing approved THB Cost BOQ.');
  await assertHeldBudgetRevision(tx,companyId,projectId,budget!);
  const limits=new Map<string,D>();
  for(const line of budget!.lines){const amount=new Prisma.Decimal(line.amount);validAmount(amount);increment(limits,category(line),amount);}
  const budgetTotal=sumCostControlDecimals([...limits.values()]);
  if(!budgetTotal.eq(report.totals.revisedBudget))hold('Category budget does not reconcile to the canonical project total.');
  // Reallocate only exactly qualified subcontract exposure from the canonical
  // unallocated report bucket. Submitted certifications consume (not duplicate)
  // their mapped WO commitment. Unresolved families remain held.
  const [subcontracts,unallocatedDirect,pendingDirect,orders,invoices]=await Promise.all([
    readHeldSubcontractExposure(tx,companyId,projectId),
    tx.directCostPosting.count({where:{...projectScope,state:{in:['APPROVED','SUBMITTED']},wbsId:null}}),
    tx.directCostPosting.findMany({where:{...projectScope,state:'SUBMITTED'}}),
    tx.purchaseOrder.findMany({
      where:{companyId,OR:[{projectId},{lines:{some:{allocationProjectId:projectId}}},{poNumber:{in:snapshot.familyHeads.map(h=>h.poNumber)}}],
        approvalInstanceId:{not:null}},
      include:{approvalInstance:true,lines:{include:{
        purchaseRequestLine:{select:{id:true,quantity:true,uomId:true,purchaseRequest:{select:{companyId:true,projectId:true}},
          rfqLines:{take:1001,select:{id:true,rfqId:true,uomId:true,quantity:true,
            rfq:{select:{id:true,companyId:true,projectId:true}},
            award:{select:{id:true,rfqLineId:true,rfqId:true,uomId:true,quantity:true}}}}}},
        rfq:{select:{id:true,companyId:true,projectId:true}},
        rfqLine:{select:{id:true,rfqId:true,purchaseRequestLineId:true,uomId:true,quantity:true}},
        supplierQuotation:{select:{id:true,companyId:true,rfqId:true,supplierId:true,currencyCode:true}},
        supplierQuotationLine:{select:{id:true,supplierQuotationId:true,rfqLineId:true,uomId:true,quantity:true}},
        quotationAward:{select:{id:true,supplierId:true,rfqId:true,rfqLineId:true,supplierQuotationId:true,supplierQuotationLineId:true,uomId:true,quantity:true}},
        wbs:{select:{projectId:true}},costCode:{select:{companyId:true}},
      }}},
    }),
    tx.supplierInvoice.findMany({where:{...projectScope,OR:[{state:{not:'DRAFT'}},{approvalInstanceId:{not:null}}]},
      include:{approvalInstance:true,items:{include:{
        purchaseOrderLine:{include:{purchaseOrder:true}},
        goodsReceiptItem:{include:{purchaseOrderLine:{include:{purchaseOrder:true}}}},
      }}}},
    ),
  ]);
  if(unallocatedDirect) hold('Unmapped direct cost exposure requires the remaining writer integration.');
  const heads=new Map(snapshot.familyHeads.map(h=>[h.poNumber,h]));
  // `amount` is the pre-VAT item value used by the canonical cost report;
  // `cost` is the full budget cost. Reconcile on the first, limit on the second.
  const current=new Map<string,{category:string;amount:D;cost:D}>();
  const anticipated=new Map<string,{category:string;amount:D;cost:D}>();
  const pendingFamilies=new Set<string>(),usedAward=new Map<string,string>();
  const allAwardOwners=new Map<string,string>();
  for(const order of orders){
    const state=order.approvalInstance?.approvalState;
    if(state!=='APPROVED'&&state!=='SUBMITTED'&&state!=='REJECTED'&&state!=='CANCELLED')hold('Unknown order approval state.');
    reciprocal(order.approvalInstance,order.id,companyId,'PURCHASE_ORDER',state!);
    if(order.companyId!==companyId||order.currencyCode!=='THB'||!order.lines.length)hold('Unresolved purchase order scope.');
    const consolidated=order.scopeKind==='CONSOLIDATED';
    if(consolidated ? order.projectId!==null||new Set(order.lines.map(l=>l.allocationProjectId)).size<2||
      order.lines.some(l=>l.allocationCompanyId!==companyId||!l.allocationProjectId||!lockedProjects.has(l.allocationProjectId)) :
      order.scopeKind!=='SINGLE_PROJECT'||!order.projectId||!lockedProjects.has(order.projectId)||
      order.lines.some(l=>l.allocationCompanyId!==null||l.allocationProjectId!==null)) hold('Unresolved or unlocked purchase order scope.');
    // V2 cancellation is admitted only by its separate retained case proof.
    if(!consolidated&&order.projectId!==projectId)continue;
    const head=heads.get(order.poNumber);
    if(order.cancelledAt!==null){
      if(state!=='APPROVED'&&state!=='CANCELLED')hold('Cancelled order has ambiguous approval.');
      if(consolidated){
        const [audits,events]=await Promise.all([
          tx.auditLog.findMany({where:{companyId,entityType:'PURCHASE_ORDER',entityId:order.id,action:'CANCEL'},take:2,
            select:{actorUserId:true,actorUser:{select:{companyId:true}},oldValues:true,newValues:true}}),
          tx.auditLog.findMany({where:{companyId,entityType:'PURCHASE_ORDER_CANCELLATION',entityId:order.id},take:5,
            select:{id:true,action:true,actorUserId:true,actorUser:{select:{companyId:true}},newValues:true}})
        ]);
        const sourceProjects=[...new Set(order.lines.map(l=>l.allocationProjectId!))].sort();
        if(!validD02ConsolidatedCancellation({companyId,orderId:order.id,poNumber:order.poNumber,revisionNo:order.revisionNo,
          sourceProjects,state:state!,cancelledBy:order.cancelledByUserId,cancelledAt:order.cancelledAt,reason:order.cancellationReason,
          audits:audits.map(a=>({...a,actorCompanyId:a.actorUser.companyId})),
          events:events.map(e=>({...e,actorCompanyId:e.actorUser.companyId}))}))
          hold('Missing or contradictory consolidated PUR10 cancellation evidence.');
        continue;
      }
      const decision=state==='CANCELLED'?await terminalDecision(tx,order.approvalInstance!,order.submittedByUserId,'CANCEL'):null;
      const audits=await tx.auditLog.findMany({where:{companyId,entityType:'PURCHASE_ORDER',entityId:order.id,action:'CANCEL'},take:2,
        select:{actorUserId:true,oldValues:true,newValues:true}});
      const caseEvents=state==='APPROVED'?await tx.auditLog.findMany({
        where:{companyId,entityType:'PURCHASE_ORDER_CANCELLATION',entityId:order.id},take:5,
        select:{id:true,action:true,actorUserId:true,actorUser:{select:{companyId:true}},newValues:true},
      }):[];
      if(!poCancellationReleases({state:state!,cancelledBy:order.cancelledByUserId,cancelledAt:order.cancelledAt,
        reason:order.cancellationReason,decision,audits,reviewedCase:{companyId,projectId,orderId:order.id,
          poNumber:order.poNumber,revisionNo:order.revisionNo,events:caseEvents.map(e=>({
            id:e.id,action:e.action,actorUserId:e.actorUserId,actorCompanyId:e.actorUser.companyId,newValues:e.newValues,
          }))}}))hold('Missing or contradictory reviewed PO cancellation evidence.');
      continue;
    }
    if(state==='CANCELLED')hold('Cancelled approval without a cancelled order.');
    if(state==='REJECTED'){
      const decision=await terminalDecision(tx,order.approvalInstance!,order.submittedByUserId,'REJECT');
      const audits=await tx.auditLog.findMany({where:{companyId,entityType:'PURCHASE_ORDER',entityId:order.id,action:'APPROVAL_REJECT'},take:2,
        select:{actorUserId:true,actorUser:{select:{companyId:true}},occurredAt:true,newValues:true}});
      if(!poRejectionReleases({decision,companyId,approvalInstanceId:order.approvalInstance!.id,
        audits:audits.map(a=>({actorUserId:a.actorUserId,actorCompanyId:a.actorUser.companyId,occurredAt:a.occurredAt,newValues:a.newValues}))}))
        hold('Missing or contradictory PO rejection audit evidence.');
      continue;
    }
    if(state==='APPROVED'&&head?.orderId!==order.id)continue;
    if(state==='SUBMITTED'){
      if(pendingFamilies.has(order.poNumber)||head?.cancelled||
         (head&&(order.revisionNo!==head.revisionNo+1||order.previousRevisionId!==head.orderId))||
         (!head&&consolidated&&(order.revisionNo!==0||order.previousRevisionId!==null)))
        hold('Ambiguous pending purchase order family or amendment predecessor.');
      pendingFamilies.add(order.poNumber);
    }
    const target=state==='APPROVED'?current:anticipated;
    const rowAwards=new Set<string>();
    for(const line of order.lines){
      const allocation=consolidated?line.allocationProjectId:order.projectId;
      const identity=JSON.stringify([order.poNumber,allocation]);
      const owner=allAwardOwners.get(line.quotationAwardId);
      if(rowAwards.has(line.quotationAwardId)||(owner!==undefined&&owner!==identity))hold('Ambiguous cross-Project reservation lineage.');
      rowAwards.add(line.quotationAwardId);allAwardOwners.set(line.quotationAwardId,identity);
    }
    if(consolidated&&order.lines.some(line=>!validRetainedXpAllocation(companyId,order.supplierId,line)))
      hold('Retained allocation source, category or exact amount does not reconcile.');
    const allocated=allocateXpOrderCost(order,order.lines.map(l=>({id:l.id,lineage:l.quotationAwardId,amount:l.amount})));
    if('hold' in allocated)return hold(allocated.hold);
    for(const line of order.lines){
      if(consolidated&&line.allocationProjectId!==projectId)continue;
      const key=JSON.stringify([order.poNumber,line.quotationAwardId]),dim=category(line);
      const owner=usedAward.get(line.quotationAwardId);
      if(target.has(key)||(owner!==undefined&&owner!==order.poNumber)||!limits.has(dim))hold('Ambiguous or unmapped PO reservation lineage.');
      usedAward.set(line.quotationAwardId,order.poNumber);validAmount(line.amount);
      target.set(key,{category:dim,amount:line.amount,cost:new Prisma.Decimal(allocated.shares.get(line.id)!)});
    }
  }
  // Require complete canonical selected approved family/line agreement.
  const selected=snapshot.commitments.filter(c=>c.projectId===projectId);
  if(selected.length!==current.size)hold('Approved PO scope does not reconcile.');
  for(const c of selected){
    const head=snapshot.familyHeads.find(h=>h.orderId===c.orderId);
    const line=current.get(JSON.stringify([head?.poNumber,c.quotationAwardId]));
    if(!head||!line||line.category!==category(c.line)||!line.amount.eq(c.line.amount))hold('Approved PO line reconciliation failed.');
  }
  for(const [key,line] of current){
    const family=JSON.parse(key)[0] as string;
    const pending=anticipated.get(key);
    if(pendingFamilies.has(family)&&(!pending||pending.category!==line.category))hold('Amendment changes commitment lineage or category; hold pending explicit allocation.');
  }
  const approvedLinked=new Map<string,D>(),pendingLinked=new Map<string,D>(),reserved=new Map<string,D>();
  for(const invoice of invoices){
    if(invoice.currencyCode!=='THB')hold('Unapproved currency basis.');
    if(invoice.state!=='APPROVED'&&invoice.state!=='SUBMITTED'&&invoice.state!=='REJECTED')hold('Unknown supplier invoice approval state.');
    reciprocal(invoice.approvalInstance,invoice.id,companyId,'SUPPLIER_INVOICE',invoice.state);
    if(invoice.state==='REJECTED'){
      const decision=await terminalDecision(tx,invoice.approvalInstance!,invoice.createdByUserId,'REJECT');
      if(!supplierRejectionReleases({decision,rejectedBy:invoice.rejectedByUserId,rejectedAt:invoice.rejectedAt,
        decidedAt:invoice.decidedAt,approvedBy:invoice.approvedByUserId,approvedAt:invoice.approvedAt}))
        hold('Missing or contradictory supplier invoice rejection evidence.');
      continue;
    }
    if(!invoice.items.length||!sumCostControlDecimals(invoice.items.map(i=>i.amount)).eq(invoice.totalAmount))hold('Supplier invoice amount does not reconcile.');
    for(const item of invoice.items){
      validAmount(item.amount);
      const dim=category(item);
      if(!limits.has(dim))hold('Expense has no approved cost category.');
      const direct=item.purchaseOrderLine,received=item.goodsReceiptItem?.purchaseOrderLine;
      if(direct&&received&&direct.id!==received.id)hold('Conflicting expense PO links.');
      const line=direct??received;
      if(line){
        const po=line.purchaseOrder,key=JSON.stringify([po.poNumber,line.quotationAwardId]),approved=current.get(key);
        if(po.companyId!==companyId||
          (po.scopeKind==='SINGLE_PROJECT'?po.projectId!==projectId||line.allocationCompanyId!==null||line.allocationProjectId!==null:
          po.scopeKind!=='CONSOLIDATED'||po.projectId!==null||line.allocationCompanyId!==companyId||line.allocationProjectId!==projectId)||
          !approved||approved.category!==dim||category(line)!==dim)hold('Expense has no stable current approved PO lineage/category.');
        increment(invoice.state==='APPROVED'?approvedLinked:pendingLinked,key,item.amount);
      }else if(invoice.state==='SUBMITTED')increment(reserved,dim,item.amount);
    }
  }
  for(const posting of pendingDirect){
    const approval=posting.approvalInstanceId?await tx.approvalInstance.findUnique({where:{id:posting.approvalInstanceId}}):null;
    reciprocal(approval,posting.id,companyId,'DIRECT_COST_POSTING','SUBMITTED');
    if(posting.currencyCode!=='THB'||posting.reversesPostingId!==null)hold('Direct cost reversal/currency allocation not admitted.');
    validAmount(posting.amount);const dim=category(posting);
    if(!limits.has(dim))hold('Direct cost has no approved category.');
    increment(reserved,dim,posting.amount);
  }
  const remaining=new Map<string,D>(),remainingCost=new Map<string,D>();
  for(const [key,line] of current){
    const actual=approvedLinked.get(key)??zero(),base=remainingCostCommitment(line.cost,actual);
    const future=remainingCostCommitment(anticipated.get(key)?.cost??line.cost,actual);
    const pending=pendingLinked.get(key)??zero();
    increment(remaining,line.category,remainingCostCommitment(line.amount,actual));
    increment(remainingCost,line.category,base);
    // Approved actual is already counted. Outstanding supplier invoice and
    // increased pending PO overlap in the same lineage: count the greater,
    // not their sum, while retaining the existing approved commitment.
    increment(reserved,line.category,positive(sub(max(future,pending),base)));
  }
  for(const [key,line] of anticipated)if(!current.has(key))increment(reserved,line.category,line.cost);
  const subcontractActual=sumCostControlDecimals([...subcontracts.values()].map(r=>r.actual));
  const subcontractRemaining=sumCostControlDecimals([...subcontracts.values()].map(r=>r.remaining));
  if(!subcontractActual.eq(report.totals.actualCost.subcontract??zero())||
     !subcontractRemaining.eq(report.totals.remainingCommitment.subcontract??zero()))hold('Subcontract source totals do not reconcile to canonical report.');
  const rows=new Map<string,{actual:D;remaining:D}>();
  for(const row of report.dimensionBreakdown){
    const actual=sub(row.actualCost.total,row.actualCost.subcontract??zero()),left=sub(row.remainingCommitment.total,row.remainingCommitment.subcontract??zero());
    if(actual.isZero()&&left.isZero()&&row.revisedBudget.isZero())continue;
    const dim=category({wbsId:row.wbs?.id??null,costCodeId:row.costCode?.id??null});
    if(rows.has(dim)||!limits.has(dim)||!row.revisedBudget.eq(limits.get(dim)!))hold('Unmapped or inconsistent canonical exposure category.');
    if(actual.isNegative()||left.isNegative()||!left.eq(remaining.get(dim)??zero()))hold('Canonical remaining commitment does not reconcile.');
    rows.set(dim,{actual,remaining:left});
  }
  for(const [dim,exposure] of subcontracts){
    if(!limits.has(dim))hold('Subcontract has no approved Cost BOQ category.');
    const prior=rows.get(dim)??{actual:zero(),remaining:zero()};
    rows.set(dim,{actual:add(prior.actual,exposure.actual),remaining:add(prior.remaining,exposure.remaining)});
  }
  const actualTotal=sumCostControlDecimals([...rows.values()].map(r=>r.actual));
  const remainingTotal=sumCostControlDecimals([...rows.values()].map(r=>r.remaining));
  if(!actualTotal.eq(report.totals.actualCost.total)||!remainingTotal.eq(report.totals.remainingCommitment.total))hold('Category exposure does not reconcile to Project.');
  // Only now replace the reconciled pre-VAT commitment with its full cost.
  for(const [dim,cost] of remainingCost){
    const row=rows.get(dim)??{actual:zero(),remaining:zero()},left=sub(row.remaining,remaining.get(dim)!);
    if(left.isNegative())hold('Canonical remaining commitment does not reconcile.');
    rows.set(dim,{actual:row.actual,remaining:add(left,cost)});
  }
  const remainingCostTotal=sumCostControlDecimals([...rows.values()].map(r=>r.remaining));
  const reservations=sumCostControlDecimals([...reserved.values()]);
  const projected=add(add(actualTotal,remainingCostTotal),reservations);
  if(projected.greaterThan(budgetTotal))reject('Project');
  const categories=[...limits].map(([key,limit])=>{
    const row=rows.get(key),actual=row?.actual??zero(),remaining=row?.remaining??zero(),reservation=reserved.get(key)??zero();
    const exposure=add(add(actual,remaining),reservation);
    if(exposure.greaterThan(limit))reject('category');
    return {category:key,approvedBudget:limit.toFixed(),recognizedActual:actual.toFixed(),remainingCommitment:remaining.toFixed(),
      pendingReservation:reservation.toFixed(),exposure:exposure.toFixed()};
  });
  return {projectId,approvedBudget:budgetTotal.toFixed(),recognizedActual:actualTotal.toFixed(),remainingCommitment:remainingCostTotal.toFixed(),
    pendingReservation:reservations.toFixed(),exposure:projected.toFixed(),categories,decision:'WITHIN_BOUNDED_LIMITS' as const,
    runtimeAdmission:false as const,exceptionApplied:false as const};
}
