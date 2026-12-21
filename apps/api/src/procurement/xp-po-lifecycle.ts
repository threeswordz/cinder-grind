import {matchesXpPoDraftHeader,matchesXpPoRevisionHeader,type PoHeaderPatch} from './xp-po-header-readback';
import {matchesXpPoFreshSubmission} from './xp-po-submission-readback';
import {matchesXpPoRevisionCopy,matchesXpPoDraftLines} from './xp-po-revision-copy';
import {hasXpPoApprovalAncestry,hasXpRevisionSourceApproval,xpPoApprovalSelect} from '../authorization/xp-po-approval-ancestry';
import {touchXpRevisionPredecessor} from './xp-po-revision-fence';
import {hasXpApprovedDemand,xpPrApprovalSelect} from '../authorization/xp-pr-approval-ancestry';
import {createHash,randomUUID} from 'node:crypto';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {PrismaService} from '../prisma/prisma.service';
import {AuthenticatedUserContext} from '../auth/auth.types';
import {ProjectAccessService} from '../projects/project-access.service';
import {AuditService} from '../audit/audit.service';
import {ApprovalService} from '../approval/approval.service';
import {withXpAuthorityRead,XpAuthorityReadTransaction} from '../authorization/xp-authority-transaction';
import {resolveXpAffectedRevisionScope,resolveXpDraftAdditionalAllocations} from '../authorization/xp-allocation-source';
import {assertXpPoCommercial} from './xp-po-commercial';
import {withHeldXpBudgetSubmission} from './xp-budget-held-submission';
import {matchesHeldConsolidatedSubmissionScope} from './xp-budget-consolidated-scope';
import {matchesXpPoOperation,matchesXpPoEditVersion,matchesXpPoLifecycleResult,type XpPoOperationPin} from './xp-po-operation-receipt';

type Dependencies=Readonly<{access:ProjectAccessService;audit:AuditService;approvals:ApprovalService}>;
type Command=Readonly<{requestKey:string;orderId:string;expectedUpdatedAt:string}>;
type RevisionCommand=Command&Readonly<{reason:string}>;
type SubmitCommand=Command&Readonly<{workflowCode:string}>;
type Action='CREATE_REVISION'|'SUBMIT';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function deny():never{throw new ForbiddenException({code:'XP_PO_LIFECYCLE_DENIED',detail:'Current authority does not permit this operation.'});}
function conflict(code:string):never{throw new ConflictException({code});}
function normalize(input:Command){
 if(!input||typeof input.requestKey!=='string'||!uuid.test(input.requestKey)||typeof input.orderId!=='string'||!uuid.test(input.orderId)||typeof input.expectedUpdatedAt!=='string')deny();
 const at=new Date(input.expectedUpdatedAt);
 if(!Number.isFinite(at.getTime())||at.toISOString()!==input.expectedUpdatedAt)deny();
 return {requestKey:input.requestKey,orderId:input.orderId,expectedUpdatedAt:input.expectedUpdatedAt};
}
async function lock(context:XpAuthorityReadTransaction,key:string){
 const rows=await context.tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(${key})) AS acquired`;
 if(rows.length!==1||rows[0]?.acquired!==true)conflict('XP_PO_RETRY');
}
export async function bindXpPoFamily(context:XpAuthorityReadTransaction,access:ProjectAccessService,orderId:string,additionalAwardIds:readonly string[]=[]){
 const {tx,auth}=context;
 const anchor=await tx.purchaseOrder.findFirst({where:{id:orderId,companyId:auth.companyId,scopeKind:'CONSOLIDATED'},
  select:{id:true,poNumber:true,supplierId:true,currencyCode:true,projectId:true}});
 if(!anchor||anchor.projectId!==null||anchor.currencyCode!=='THB')deny();
 await lock(context,'purchase-order:'+anchor.poNumber);
 await lock(context,'receipt-po:'+auth.companyId+':'+anchor.poNumber);
 const family=await tx.purchaseOrder.findMany({where:{companyId:auth.companyId,poNumber:anchor.poNumber},
  orderBy:{revisionNo:'asc'},include:{approvalInstance:{select:xpPoApprovalSelect},lines:{orderBy:{lineNo:'asc'}}}});
 if(!family.length||family.some((r,i)=>r.scopeKind!=='CONSOLIDATED'||r.projectId!==null||r.currencyCode!=='THB'||
  r.supplierId!==anchor.supplierId||!hasXpPoApprovalAncestry(r,auth.companyId)||(i<family.length-1&&!hasXpRevisionSourceApproval(r,auth.companyId))||r.revisionNo!==i||r.previousRevisionId!==(i===0?null:family[i-1]!.id)))deny();
 const order=family.find(r=>r.id===orderId);if(!order)deny();
 const projectIds=await resolveXpAffectedRevisionScope(context,access,orderId,family.map(r=>r.id));
 const rows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.purchase_orders WHERE company_id=${auth.companyId}::uuid
  AND po_number=${anchor.poNumber} ORDER BY id FOR UPDATE NOWAIT`;
 if(JSON.stringify(rows.map(r=>r.id).sort())!==JSON.stringify(family.map(r=>r.id).sort()))deny();
 const awards=[...new Set([...family.flatMap(r=>r.lines.map(l=>l.quotationAwardId)),...additionalAwardIds])].sort();
 if(!awards.length)deny();
 for(const award of awards)await lock(context,'po-award:'+award);
 for(const award of awards)await lock(context,'receipt-award:'+award);
 return {order,family,projectIds,awards};
}
type Family=Awaited<ReturnType<typeof bindXpPoFamily>>;
async function floors(context:XpAuthorityReadTransaction,bound:Family,proposed?:Map<string,Prisma.Decimal>){
 const {tx,auth}=context;
 const current=proposed??new Map(bound.order.lines.map(l=>[l.quotationAwardId,l.quantity]));
 for(const award of bound.awards){
  const received=await tx.goodsReceiptItem.aggregate({where:{quotationAwardId:award,goodsReceipt:{
   companyId:auth.companyId,postedAt:{not:null},reversedAt:null,purchaseOrder:{companyId:auth.companyId,poNumber:bound.order.poNumber}}},
   _sum:{quantity:true}});
  if((current.get(award)??new Prisma.Decimal(0)).lt(received._sum.quantity??0))conflict('PO_BELOW_RECEIVED_QUANTITY');
 }
}
async function financeGuard(context:XpAuthorityReadTransaction,bound:Family){
 const {tx}=context;
 const lineIds=bound.family.flatMap(r=>r.lines.map(l=>l.id)).sort();
 for(const id of lineIds)await lock(context,'finance-source:po-line:'+id);
 if(await tx.supplierInvoiceItem.findFirst({where:{purchaseOrderLineId:{in:lineIds},supplierInvoice:{state:'APPROVED'}},select:{id:true}}))
  conflict('PO_REVISION_FINANCE_SOURCE_LOCKED');
}
async function activeDemand(context:XpAuthorityReadTransaction,bound:Family){
 const {tx,auth}=context;
 if(!await tx.supplier.findFirst({where:{id:bound.order.supplierId,companyId:auth.companyId,isActive:true},select:{id:true}}))
  conflict('PO_SUPPLIER_INACTIVE');
 const lines=bound.order.lines;
 const ids=[...new Set(lines.map(l=>l.purchaseRequestLineId))];
 const rows=await tx.purchaseRequestLine.findMany({where:{id:{in:ids},purchaseRequest:{companyId:auth.companyId}},
  include:{purchaseRequest:{include:{approvalInstance:{select:xpPrApprovalSelect}}}}});
 const byId=new Map(rows.map(r=>[r.id,r]));
 if(!ids.length||rows.length!==ids.length||lines.some(l=>{
  const r=byId.get(l.purchaseRequestLineId);
  return !r||r.purchaseRequest.projectId!==l.allocationProjectId||!hasXpApprovedDemand(r.purchaseRequest,auth.companyId)||
   ![null,'APPROVED'].includes(r.reviewDecision);
 }))conflict('PO_SOURCE_DEMAND_INACTIVE');
}
async function begin(context:XpAuthorityReadTransaction,deps:Dependencies,input:Command,action:Action,detail:string){
 const {tx,auth}=context;
 if(!auth.permissions.includes(action==='CREATE_REVISION'?'procurement.po.revise':'procurement.po.submit'))deny();
 const digest=createHash('sha256').update(JSON.stringify(['XP_PO_LIFECYCLE_V1',action,auth.companyId,auth.userId,
  auth.sessionId,input.orderId,input.expectedUpdatedAt,detail])).digest('hex');
 await lock(context,'xp-po-operation:'+auth.companyId+':'+auth.userId+':'+input.requestKey);
 const prior=await tx.xpPoOperation.findUnique({where:{companyId_actorUserId_requestKey:{
  companyId:auth.companyId,actorUserId:auth.userId,requestKey:input.requestKey}}});
 const pin=(id:string):XpPoOperationPin=>({companyId:auth.companyId,actorUserId:auth.userId,requestKey:input.requestKey,
  originSessionId:auth.sessionId,action,bodyDigest:digest,purchaseOrderId:id});
 if(prior&&!matchesXpPoOperation(prior,pin(prior.purchaseOrderId)))deny();
 const bound=await bindXpPoFamily(context,deps.access,input.orderId);
 if(prior){
  const result=bound.family.find(r=>r.id===prior.purchaseOrderId);
  if(!result||!matchesXpPoLifecycleResult(pin(result.id),bound.order,result,detail))deny();
  return {bound,digest,replayId:result.id};
 }
 if(bound.order.id!==bound.family.at(-1)?.id||bound.order.cancelledAt||
    bound.order.updatedAt.toISOString()!==input.expectedUpdatedAt)conflict('XP_PO_SOURCE_CHANGED');
 return {bound,digest,replayId:null};
}
async function receipt(context:XpAuthorityReadTransaction,input:Command,action:Action,digest:string,id:string){
 const {tx,auth}=context;
 const pin:XpPoOperationPin={companyId:auth.companyId,actorUserId:auth.userId,requestKey:input.requestKey,
  originSessionId:auth.sessionId,action,bodyDigest:digest,purchaseOrderId:id};
 const saved=await tx.xpPoOperation.create({data:pin});
 if(!matchesXpPoOperation(saved,pin))deny();
}

// Internal held adapters. Clone the exact latest revision first; no allocation
// edits are accepted by this command. The predecessor is never updated.
export async function reviseConsolidatedPo(prisma:PrismaService,request:AuthenticatedUserContext,deps:Dependencies,command:RevisionCommand){
 const input=normalize(command);
 if(typeof command.reason!=='string'||!command.reason.trim()||command.reason.length>5000)deny();
 const reason=command.reason.trim();
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  const {bound,digest,replayId}=await begin(context,deps,input,'CREATE_REVISION',reason);
  if(replayId)return {id:replayId};
  const source=bound.order;
  if(!['APPROVED','REJECTED'].includes(source.approvalInstance?.approvalState??'')||
    (source.approvalInstance?.approvalState==='REJECTED'&&bound.family.some(r=>r.cancelledAt&&r.approvalInstance?.approvalState==='APPROVED')))
   conflict('PO_REVISION_SOURCE_INVALID');
  await activeDemand(context,bound);await floors(context,bound);await financeGuard(context,bound);
  if(!await touchXpRevisionPredecessor(tx,auth.companyId,source.id))conflict('XP_PO_SOURCE_CHANGED');
  const id=randomUUID();
  const inserted=await tx.purchaseOrder.create({data:{id,companyId:auth.companyId,projectId:null,scopeKind:'CONSOLIDATED',
   supplierId:source.supplierId,poNumber:source.poNumber,displayNumber:source.displayNumber,
   supplierShortNameSnapshot:source.supplierShortNameSnapshot,currencyCode:source.currencyCode,
   revisionNo:source.revisionNo+1,previousRevisionId:source.id,revisionReason:reason,remarks:source.remarks,
   deliveryLocation:source.deliveryLocation,deliveryContact:source.deliveryContact,deliveryTerms:source.deliveryTerms,
   paymentTerms:source.paymentTerms,creditTerms:source.creditTerms,discountAmount:source.discountAmount,
   freightAmount:source.freightAmount,additionalChargeAmount:source.additionalChargeAmount,vatRatePercent:source.vatRatePercent,
   supplierQuoteExceptionReason:source.supplierQuoteExceptionReason,createdByUserId:auth.userId},select:{id:true}});
  if(inserted.id!==id)deny();
  const copied=await tx.purchaseOrderLine.createMany({data:source.lines.map(({id:_id,purchaseOrderId:_po,createdAt:_created,updatedAt:_updated,...line})=>({...line,purchaseOrderId:id}))});
  if(copied.count!==source.lines.length)deny();
  const observed=await tx.purchaseOrderLine.findMany({where:{purchaseOrderId:id,purchaseOrder:{companyId:auth.companyId}},orderBy:{lineNo:'asc'}});
  if(!matchesXpPoRevisionCopy(source.lines,observed,source.id,id))deny();
  const observedHeader=await tx.purchaseOrder.findFirst({where:{id,companyId:auth.companyId}});
  if(!matchesXpPoRevisionHeader<Prisma.Decimal>(source,observedHeader,id,auth.userId,reason))deny();
  await receipt(context,input,'CREATE_REVISION',digest,id);
  await deps.audit.record({auth,entityType:'PURCHASE_ORDER',entityId:id,action:'CREATE_REVISION',
   newValues:{previousRevisionId:source.id,revisionNo:source.revisionNo+1,poNumber:source.poNumber,
    revisionReason:reason,projectIds:bound.projectIds}},tx);
  return {id};
 });
}
export async function submitConsolidatedPo(prisma:PrismaService,request:AuthenticatedUserContext,deps:Dependencies,command:SubmitCommand){
 const input=normalize(command);
 if(typeof command.workflowCode!=='string'||!command.workflowCode.trim()||command.workflowCode.length>80)deny();
 const workflowCode=command.workflowCode.trim();
 return withXpAuthorityRead(prisma,request,context=>submitConsolidatedPoInTransaction(context,deps,input,workflowCode));
}

// Internal protected counterpart only. Resolve the exact family union before
// taking PO/receipt/award locks; the normal binder later reacquires and
// corroborates it INSIDE the same authority/Project writer transaction.
// Dedicated fixture role is not yet provisioned. No controller/runtime grant.
export function submitConsolidatedPoHeldXpBudget(prisma:PrismaService,request:AuthenticatedUserContext,deps:Dependencies,
 command:SubmitCommand,identity:string){
 const input=normalize(command);
 if(typeof command.workflowCode!=='string'||!command.workflowCode.trim()||command.workflowCode.length>80)deny();
 const workflowCode=command.workflowCode.trim();
 let discovered:readonly string[]|undefined;
 return withHeldXpBudgetSubmission(prisma,deps.access,request,identity,'procurement.po.consolidated_submit',
  async context=>{
   const {tx,auth}=context;
   const order=await tx.purchaseOrder.findFirst({where:{id:input.orderId,companyId:auth.companyId,scopeKind:'CONSOLIDATED'},
    select:{poNumber:true,projectId:true,currencyCode:true}});
   if(!order||order.projectId!==null||order.currencyCode!=='THB')deny();
   const family=await tx.purchaseOrder.findMany({where:{companyId:auth.companyId,poNumber:order.poNumber},
    select:{id:true,scopeKind:true,projectId:true,currencyCode:true}});
   if(!family.length||family.some(r=>r.scopeKind!=='CONSOLIDATED'||r.projectId!==null||r.currencyCode!=='THB'))deny();
   discovered=await resolveXpAffectedRevisionScope(context,deps.access,input.orderId,family.map(r=>r.id));
   if(discovered.length<2)deny();
   return discovered;
  },
  context=>{
   if(!discovered)deny();
   return submitConsolidatedPoInTransaction(context,deps,input,workflowCode,discovered);
  });
}

async function submitConsolidatedPoInTransaction(context:XpAuthorityReadTransaction,deps:Dependencies,
 input:ReturnType<typeof normalize>,workflowCode:string,protectedProjects?:readonly string[]){
  const {tx,auth}=context;
  const {bound,digest,replayId}=await begin(context,deps,input,'SUBMIT',workflowCode);
  // Do not admit a protected replay as a new budget writer receipt.
  if(protectedProjects&&(!matchesHeldConsolidatedSubmissionScope(auth.companyId,protectedProjects,bound.projectIds,bound.order.lines)||replayId))deny();
  if(replayId)return {id:replayId};
  const order=bound.order;
  if(order.approvalInstanceId||order.submittedAt||order.submittedByUserId)conflict('PO_NOT_DRAFT');
  const {evidence}=await assertXpPoCommercial(context,{entityType:'PURCHASE_ORDER',entityId:order.id,
   approvalInstanceId:null,makerUserIds:[order.createdByUserId],projectIds:bound.projectIds},'SUBMIT');
  await floors(context,bound);
  if(order.revisionNo>0)await financeGuard(context,bound);
  const instance=await deps.approvals.start({companyId:auth.companyId,entityType:'PURCHASE_ORDER',entityId:order.id,workflowCode},tx);
  const submittedAt=new Date();
  const changed=await tx.purchaseOrder.updateMany({where:{id:order.id,companyId:auth.companyId,scopeKind:'CONSOLIDATED',
   updatedAt:order.updatedAt,approvalInstanceId:null,submittedAt:null,submittedByUserId:null,cancelledAt:null},
   data:{approvalInstanceId:instance.id,submittedByUserId:auth.userId,submittedAt}});
  if(changed.count!==1)conflict('XP_PO_SOURCE_CHANGED');
  const observed=await tx.purchaseOrder.findFirst({where:{id:order.id,companyId:auth.companyId},select:{
   id:true,companyId:true,scopeKind:true,projectId:true,approvalInstanceId:true,submittedByUserId:true,submittedAt:true,cancelledAt:true,
   approvalInstance:{select:{...xpPoApprovalSelect,approvalWorkflowId:true,currentStepNo:true}}}});
  if(!matchesXpPoFreshSubmission(observed,{companyId:auth.companyId,orderId:order.id,actorUserId:auth.userId,submittedAt,instance}))deny();
  await receipt(context,input,'SUBMIT',digest,order.id);
  await deps.audit.record({auth,entityType:'PURCHASE_ORDER',entityId:order.id,action:'SUBMIT',
   newValues:{poNumber:order.poNumber,revisionNo:order.revisionNo,approvalInstanceId:instance.id,
    projectIds:bound.projectIds,quotePolicy:evidence}},tx);
  return {id:order.id};
}


type HeaderPatch=Readonly<{
 remarks?:string|null;deliveryLocation?:string|null;deliveryContact?:string|null;
 deliveryTerms?:string|null;paymentTerms?:string|null;creditTerms?:string|null;
 discountAmount?:string|null;freightAmount?:string|null;additionalChargeAmount?:string|null;
 vatRatePercent?:string|null;supplierQuoteExceptionReason?:string|null;
}>;
type LinePatch=Readonly<{lineId:string;quantity?:string;unitPrice?:string;wbsId?:string|null;costCodeId?:string|null;remarks?:string|null;remove?:true}>;
type EditCommand=Command&Readonly<{header?:HeaderPatch;lines?:readonly LinePatch[];addAwardIds?:readonly string[]}>;
const textLimits={remarks:10000,deliveryLocation:500,deliveryContact:200,deliveryTerms:5000,paymentTerms:5000,creditTerms:5000,supplierQuoteExceptionReason:2000} as const;
const moneyFields=['discountAmount','freightAmount','additionalChargeAmount','vatRatePercent'] as const;
function decimal(value:unknown,scale:number,positive:boolean){
 if(typeof value!=='string'||!new RegExp('^[0-9]{1,'+(18-scale)+'}(?:\\.[0-9]{1,'+scale+'})?$').test(value))deny();
 const result=new Prisma.Decimal(value);
 if(!result.isFinite()||result.lt(0)||(positive&&result.lte(0)))deny();
 return result;
}
function normalizeEdit(command:EditCommand){
 const input=normalize(command);
 const header:PoHeaderPatch<Prisma.Decimal>={};
 const supplied=command.header??{};
 if(typeof supplied!=='object'||Array.isArray(supplied))deny();
 for(const [key,value] of Object.entries(supplied)){
  if(Object.prototype.hasOwnProperty.call(textLimits,key)){
   if(value!==null&&(typeof value!=='string'||value.length>textLimits[key as keyof typeof textLimits]))deny();
   Object.assign(header,{[key]:value});
  }else if((moneyFields as readonly string[]).includes(key)){
   const amount=value===null?null:decimal(value,2,false);
   if(key==='vatRatePercent'&&amount?.gt(100))deny();
   Object.assign(header,{[key]:amount});
  }else deny();
 }
 const lines=command.lines??[];
 if(!Array.isArray(lines)||new Set(lines.map(l=>l?.lineId)).size!==lines.length)deny();
 const patches=lines.map(l=>{
  if(!l||typeof l.lineId!=='string'||!uuid.test(l.lineId)||
   Object.keys(l).some(k=>!['lineId','quantity','unitPrice','wbsId','costCodeId','remarks','remove'].includes(k)))deny();
  if(l.remove!==undefined&&l.remove!==true)deny();
  if(l.remove&&Object.keys(l).length!==2)deny();
  if(!l.remove&&Object.keys(l).length<2)deny();
  for(const id of [l.wbsId,l.costCodeId])if(id!==undefined&&id!==null&&(typeof id!=='string'||!uuid.test(id)))deny();
  if(l.remarks!==undefined&&l.remarks!==null&&(typeof l.remarks!=='string'||l.remarks.length>10000))deny();
  return {...l,...(l.quantity!==undefined?{quantity:decimal(l.quantity,4,true)}:{}),
   ...(l.unitPrice!==undefined?{unitPrice:decimal(l.unitPrice,4,false)}:{})};
 }).sort((a,b)=>a.lineId.localeCompare(b.lineId));
 const add=command.addAwardIds??[];
 if(!Array.isArray(add)||add.length>200||add.some(x=>typeof x!=='string'||!uuid.test(x))||new Set(add).size!==add.length)deny();
 if(!Object.keys(header).length&&!patches.length&&!add.length)deny();
 return {input,header,patches,add:[...add].sort()};
}

// Draft edit: existing source identities cannot be reassigned. Eligible
// source awards may be added, including same-family historical reuse, while
// preserving all prior approved commitments and received floors.
// Immutable edit receipt binds exact actor, session, version, payload and all affected Projects.
export async function editConsolidatedPoDraft(prisma:PrismaService,request:AuthenticatedUserContext,deps:Dependencies,command:EditCommand){
 const {input,header,patches,add}=normalizeEdit(command);
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  if(!auth.permissions.includes('procurement.po.edit'))deny();
  await lock(context,'xp-po-operation:'+auth.companyId+':'+auth.userId+':'+input.requestKey);
  const bound=await bindXpPoFamily(context,deps.access,input.orderId,add);
  const order=bound.order;
  const digest=createHash('sha256').update(JSON.stringify(['XP_PO_EDIT_V1',auth.companyId,auth.userId,auth.sessionId,input.orderId,
   input.expectedUpdatedAt,Object.entries(header).sort(([a],[b])=>a.localeCompare(b)),
   patches.map(p=>Object.entries(p).sort(([a],[b])=>a.localeCompare(b))),add])).digest('hex');
  const prior=await tx.xpPoOperation.findUnique({where:{companyId_actorUserId_requestKey:{companyId:auth.companyId,actorUserId:auth.userId,requestKey:input.requestKey}}});
  const pin:XpPoOperationPin={companyId:auth.companyId,actorUserId:auth.userId,requestKey:input.requestKey,
   originSessionId:auth.sessionId,action:'EDIT_DRAFT',bodyDigest:digest,purchaseOrderId:order.id};
  if(prior){
   if(!matchesXpPoEditVersion(prior,pin,input.expectedUpdatedAt,order.updatedAt))deny();
   const scope=await deps.access.scopeWhere(auth,tx);
   const visible=await tx.project.findMany({where:{AND:[scope,{companyId:auth.companyId,isActive:true,id:{in:prior.affectedProjectIds}}]},select:{id:true}});
   if(JSON.stringify(visible.map(p=>p.id).sort())!==JSON.stringify([...prior.affectedProjectIds].sort()))deny();
   return {id:order.id,updatedAt:order.updatedAt.toISOString()};
  }
  if(order.id!==bound.family.at(-1)?.id||order.cancelledAt||order.approvalInstanceId||order.submittedAt||
   order.submittedByUserId||order.updatedAt.toISOString()!==input.expectedUpdatedAt)conflict('XP_PO_SOURCE_CHANGED');
  await activeDemand(context,bound);
  if(order.revisionNo>0)await financeGuard(context,bound);
  const additional=add.length?await resolveXpDraftAdditionalAllocations(context,deps.access,add,{id:order.id,poNumber:order.poNumber,supplierId:order.supplierId}):null;
  const remaining=new Map(order.lines.map(l=>[l.id,l]));
  const writes:Array<{id:string;data:Prisma.PurchaseOrderLineUncheckedUpdateManyInput}>=[];
  const deletes:string[]=[];
  for(const patch of patches){
   const line=remaining.get(patch.lineId);
   if(!line||!line.allocationProjectId||line.allocationCompanyId!==auth.companyId)deny();
   if(patch.remove){remaining.delete(line.id);deletes.push(line.id);continue;}
   const quantity=patch.quantity===undefined?line.quantity:new Prisma.Decimal(patch.quantity);
   const unitPrice=patch.unitPrice===undefined?line.unitPrice:new Prisma.Decimal(patch.unitPrice);
   const award=await tx.quotationAward.findFirst({where:{id:line.quotationAwardId,supplierId:order.supplierId,
    rfqId:line.rfqId,rfqLineId:line.rfqLineId,supplierQuotationId:line.supplierQuotationId,
    supplierQuotationLineId:line.supplierQuotationLineId,uomId:line.uomId},select:{quantity:true}});
   if(!award||quantity.gt(award.quantity))conflict('PO_QUANTITY_EXCEEDS_AWARD');
   const wbsId=patch.wbsId===undefined?line.wbsId:patch.wbsId;
   const costCodeId=patch.costCodeId===undefined?line.costCodeId:patch.costCodeId;
   if(wbsId&&!await tx.wbsElement.findFirst({where:{id:wbsId,projectId:line.allocationProjectId,isActive:true},select:{id:true}}))deny();
   if(costCodeId&&!await tx.costCode.findFirst({where:{id:costCodeId,companyId:auth.companyId,isActive:true},select:{id:true}}))deny();
   const exact=BigInt(quantity.toFixed(4).replace('.',''))*BigInt(unitPrice.toFixed(4).replace('.',''));
   const digits=exact.toString().padStart(9,'0');
   const amount=new Prisma.Decimal(digits.slice(0,-8)+'.'+digits.slice(-8));
   const data={quantity,unitPrice,amount,wbsId,costCodeId,remarks:patch.remarks===undefined?line.remarks:patch.remarks};
   remaining.set(line.id,{...line,...data});writes.push({id:line.id,data});
  }
  const added=additional?.lines??[];
  // A draft may be incomplete, but its persisted source scope cannot be empty.
  // assertXpPoCommercial still requires two distinct Projects at submission/approval.
  if(!remaining.size&&!added.length)conflict('XP_PO_PROJECT_MINIMUM');
  await floors(context,bound,new Map([...remaining.values(),...added].map(l=>[l.quotationAwardId,l.quantity])));
  // Explicit version bump also applies to line-only edits and is monotonic.
  const updatedAt=new Date(Math.max(Date.now(),order.updatedAt.getTime()+1));
  const changed=await tx.purchaseOrder.updateMany({where:{id:order.id,companyId:auth.companyId,scopeKind:'CONSOLIDATED',
   updatedAt:order.updatedAt,approvalInstanceId:null,submittedAt:null,cancelledAt:null},data:{...header,updatedAt}});
  if(changed.count!==1)conflict('XP_PO_SOURCE_CHANGED');
  for(const write of writes){
   if((await tx.purchaseOrderLine.updateMany({where:{id:write.id,purchaseOrderId:order.id},data:write.data})).count!==1)deny();
  }
  for(const id of deletes){
   if((await tx.purchaseOrderLine.deleteMany({where:{id,purchaseOrderId:order.id}})).count!==1)deny();
  }
  const highest=Math.max(0,...order.lines.map(l=>l.lineNo));
  const newLines=added.map((l,i)=>({...l,lineNo:highest+i+1,purchaseOrderId:order.id}));
  if(newLines.length){
   const saved=await tx.purchaseOrderLine.createMany({data:newLines});
   if(saved.count!==newLines.length)deny();
  }
  const observed=await tx.purchaseOrderLine.findMany({where:{purchaseOrderId:order.id,purchaseOrder:{companyId:auth.companyId}},orderBy:{lineNo:'asc'}});
  if(!matchesXpPoDraftLines<Prisma.Decimal>([...remaining.values(),...newLines.map(l=>({...l,id:null,expectedDelivery:null,remarks:null}))],observed,order.lines,order.id))deny();
  const observedHeader=await tx.purchaseOrder.findFirst({where:{id:order.id,companyId:auth.companyId}});
  if(!matchesXpPoDraftHeader<Prisma.Decimal>(order,header,observedHeader,updatedAt))deny();
  const affectedProjectIds=[...new Set([...bound.projectIds,...(additional?.projectIds??[])])].sort();
  const saved=await tx.xpPoOperation.create({data:{...pin,affectedProjectIds,editedVersionAt:updatedAt}});
  if(!matchesXpPoEditVersion(saved,pin,input.expectedUpdatedAt,updatedAt,affectedProjectIds))deny();
  await deps.audit.record({auth,entityType:'PURCHASE_ORDER',entityId:order.id,action:'UPDATE_DRAFT',
   oldValues:{updatedAt:order.updatedAt},newValues:{updatedAt,projectIds:affectedProjectIds,
    header:Object.keys(header),changedLineIds:writes.map(w=>w.id),removedLineIds:deletes,addedAwardIds:add}},tx);
  return {id:order.id,updatedAt:updatedAt.toISOString()};
 });
}
