import {createHash,randomUUID} from 'node:crypto';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {PrismaService} from '../prisma/prisma.service';
import {AuthenticatedUserContext} from '../auth/auth.types';
import {ProjectAccessService} from '../projects/project-access.service';
import {AuditService} from '../audit/audit.service';
import {ApprovalService} from '../approval/approval.service';
import {withXpAuthorityRead,XpAuthorityReadTransaction} from '../authorization/xp-authority-transaction';
import {resolveXpAffectedRevisionScope} from '../authorization/xp-allocation-source';
import {assertXpPoCommercial} from './xp-po-commercial';

type Dependencies=Readonly<{access:ProjectAccessService;audit:AuditService;approvals:ApprovalService}>;
type Command=Readonly<{requestKey:string;orderId:string;expectedUpdatedAt:string}>;
type RevisionCommand=Command&Readonly<{reason:string}>;
type SubmitCommand=Command&Readonly<{workflowCode:string}>;
type Action='CREATE_REVISION'|'SUBMIT';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function deny():never{throw new ForbiddenException({code:'XP_PO_LIFECYCLE_DENIED',detail:'Current authority does not permit this operation.'});}
function conflict(code:string):never{throw new ConflictException({code});}
function normalize(input:Command){
 if(!input||!uuid.test(input.requestKey)||!uuid.test(input.orderId)||typeof input.expectedUpdatedAt!=='string')deny();
 const at=new Date(input.expectedUpdatedAt);
 if(!Number.isFinite(at.getTime())||at.toISOString()!==input.expectedUpdatedAt)deny();
 return {requestKey:input.requestKey,orderId:input.orderId,expectedUpdatedAt:input.expectedUpdatedAt};
}
async function lock(context:XpAuthorityReadTransaction,key:string){
 const rows=await context.tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(${key})) AS acquired`;
 if(rows.length!==1||rows[0]?.acquired!==true)conflict('XP_PO_RETRY');
}
async function bindFamily(context:XpAuthorityReadTransaction,access:ProjectAccessService,orderId:string){
 const {tx,auth}=context;
 const anchor=await tx.purchaseOrder.findFirst({where:{id:orderId,companyId:auth.companyId,scopeKind:'CONSOLIDATED'},
  select:{id:true,poNumber:true,supplierId:true,currencyCode:true,projectId:true}});
 if(!anchor||anchor.projectId!==null||anchor.currencyCode!=='THB')deny();
 await lock(context,'purchase-order:'+anchor.poNumber);
 await lock(context,'receipt-po:'+auth.companyId+':'+anchor.poNumber);
 const family=await tx.purchaseOrder.findMany({where:{companyId:auth.companyId,poNumber:anchor.poNumber},
  orderBy:{revisionNo:'asc'},include:{approvalInstance:{select:{approvalState:true}},lines:{orderBy:{lineNo:'asc'}}}});
 if(!family.length||family.some((r,i)=>r.scopeKind!=='CONSOLIDATED'||r.projectId!==null||r.currencyCode!=='THB'||
  r.supplierId!==anchor.supplierId||r.revisionNo!==i||r.previousRevisionId!==(i===0?null:family[i-1]!.id)))deny();
 const order=family.find(r=>r.id===orderId);if(!order)deny();
 const projectIds=await resolveXpAffectedRevisionScope(context,access,orderId,family.map(r=>r.id));
 const rows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.purchase_orders WHERE company_id=${auth.companyId}::uuid
  AND po_number=${anchor.poNumber} ORDER BY id FOR UPDATE NOWAIT`;
 if(JSON.stringify(rows.map(r=>r.id).sort())!==JSON.stringify(family.map(r=>r.id).sort()))deny();
 const awards=[...new Set(family.flatMap(r=>r.lines.map(l=>l.quotationAwardId)))].sort();
 if(!awards.length)deny();
 for(const award of awards)await lock(context,'po-award:'+award);
 for(const award of awards)await lock(context,'receipt-award:'+award);
 return {order,family,projectIds,awards};
}
type Family=Awaited<ReturnType<typeof bindFamily>>;
async function floors(context:XpAuthorityReadTransaction,bound:Family){
 const {tx,auth}=context;
 const current=new Map(bound.order.lines.map(l=>[l.quotationAwardId,l.quantity]));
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
  include:{purchaseRequest:{include:{approvalInstance:{select:{approvalState:true}}}}}});
 const byId=new Map(rows.map(r=>[r.id,r]));
 if(!ids.length||rows.length!==ids.length||lines.some(l=>{
  const r=byId.get(l.purchaseRequestLineId);
  return !r||r.purchaseRequest.projectId!==l.allocationProjectId||r.purchaseRequest.cancelledAt||
   r.purchaseRequest.approvalInstance?.approvalState!=='APPROVED'||![null,'APPROVED'].includes(r.reviewDecision);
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
 if(prior&&(prior.action!==action||prior.originSessionId!==auth.sessionId||prior.bodyDigest!==digest))deny();
 const bound=await bindFamily(context,deps.access,input.orderId);
 if(prior){
  const result=bound.family.find(r=>r.id===prior.purchaseOrderId);
  if(!result||(action==='CREATE_REVISION'?(result.previousRevisionId!==input.orderId||result.createdByUserId!==auth.userId):
    (result.id!==input.orderId||result.submittedByUserId!==auth.userId||!result.approvalInstanceId)))deny();
  return {bound,digest,replayId:result.id};
 }
 if(bound.order.id!==bound.family.at(-1)?.id||bound.order.cancelledAt||
    bound.order.updatedAt.toISOString()!==input.expectedUpdatedAt)conflict('XP_PO_SOURCE_CHANGED');
 return {bound,digest,replayId:null};
}
async function receipt(context:XpAuthorityReadTransaction,input:Command,action:Action,digest:string,id:string){
 const {tx,auth}=context;
 await tx.xpPoOperation.create({data:{companyId:auth.companyId,actorUserId:auth.userId,requestKey:input.requestKey,
  originSessionId:auth.sessionId,action,bodyDigest:digest,purchaseOrderId:id}});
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
  const id=randomUUID();
  const inserted=await tx.$queryRaw<{id:string}[]>`INSERT INTO public.purchase_orders
   (id,company_id,project_id,scope_kind,supplier_id,po_number,po_display_number,supplier_short_name_snapshot,currency_code,
    revision_no,previous_revision_id,revision_reason,remarks,delivery_location,delivery_contact,delivery_terms,payment_terms,credit_terms,
    discount_amount,freight_amount,additional_charge_amount,vat_rate_percent,supplier_quote_exception_reason,created_by_user_id,created_at,updated_at)
   SELECT ${id}::uuid,company_id,NULL,scope_kind,supplier_id,po_number,po_display_number,supplier_short_name_snapshot,currency_code,
    revision_no+1,id,${reason},remarks,delivery_location,delivery_contact,delivery_terms,payment_terms,credit_terms,
    discount_amount,freight_amount,additional_charge_amount,vat_rate_percent,supplier_quote_exception_reason,${auth.userId}::uuid,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP
   FROM public.purchase_orders WHERE id=${source.id}::uuid AND company_id=${auth.companyId}::uuid
     AND scope_kind='CONSOLIDATED' AND project_id IS NULL AND cancelled_at IS NULL RETURNING id`;
  if(inserted.length!==1||inserted[0]?.id!==id)deny();
  const copied=await tx.purchaseOrderLine.createMany({data:source.lines.map(({id:_id,purchaseOrderId:_po,createdAt:_created,updatedAt:_updated,...line})=>({...line,purchaseOrderId:id}))});
  if(copied.count!==source.lines.length)deny();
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
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  const {bound,digest,replayId}=await begin(context,deps,input,'SUBMIT',workflowCode);
  if(replayId)return {id:replayId};
  const order=bound.order;
  if(order.approvalInstanceId||order.submittedAt||order.submittedByUserId)conflict('PO_NOT_DRAFT');
  const {evidence}=await assertXpPoCommercial(context,{entityType:'PURCHASE_ORDER',entityId:order.id,
   approvalInstanceId:null,makerUserIds:[order.createdByUserId],projectIds:bound.projectIds},'SUBMIT');
  await floors(context,bound);
  if(order.revisionNo>0)await financeGuard(context,bound);
  const instance=await deps.approvals.start({companyId:auth.companyId,entityType:'PURCHASE_ORDER',entityId:order.id,workflowCode},tx);
  const changed=await tx.purchaseOrder.updateMany({where:{id:order.id,companyId:auth.companyId,scopeKind:'CONSOLIDATED',
   updatedAt:order.updatedAt,approvalInstanceId:null,submittedAt:null,submittedByUserId:null,cancelledAt:null},
   data:{approvalInstanceId:instance.id,submittedByUserId:auth.userId,submittedAt:new Date()}});
  if(changed.count!==1)conflict('XP_PO_SOURCE_CHANGED');
  await receipt(context,input,'SUBMIT',digest,order.id);
  await deps.audit.record({auth,entityType:'PURCHASE_ORDER',entityId:order.id,action:'SUBMIT',
   newValues:{poNumber:order.poNumber,revisionNo:order.revisionNo,approvalInstanceId:instance.id,
    projectIds:bound.projectIds,quotePolicy:evidence}},tx);
  return {id:order.id};
 });
}
