import {createHash,randomUUID} from 'node:crypto';
import {ConflictException,ForbiddenException,UnprocessableEntityException} from '@nestjs/common';
import {PrismaService} from '../prisma/prisma.service';
import {AuthenticatedUserContext} from '../auth/auth.types';
import {ProjectAccessService} from '../projects/project-access.service';
import {NumberSequenceService} from '../administration/number-sequence.service';
import {AuditService} from '../audit/audit.service';
import {withXpAuthorityRead,XpAuthorityReadTransaction} from '../authorization/xp-authority-transaction';
import {resolveXpNewOrderAllocations,resolveXpAffectedRevisionScope} from '../authorization/xp-allocation-source';
import {purchaseOrderCompanyPrefix,purchaseOrderPresentation} from './purchase-order-identity';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type CreateCommand=Readonly<{requestKey:string;awardIds:readonly string[];remarks?:string|null}>;
type Dependencies=Readonly<{access:ProjectAccessService;numbers:NumberSequenceService;audit:AuditService}>;
function deny():never{throw new ForbiddenException({code:'XP_PO_CREATE_DENIED',detail:'Current authority does not permit this operation.'});}
function normalize(command:CreateCommand){
 if(!command||typeof command.requestKey!=='string'||!uuid.test(command.requestKey)||
    !Array.isArray(command.awardIds)||!command.awardIds.length||
    command.awardIds.some(id=>typeof id!=='string'||!uuid.test(id))||
    new Set(command.awardIds).size!==command.awardIds.length||
    (command.remarks!=null&&(typeof command.remarks!=='string'||command.remarks.length>5000)))deny();
 return {requestKey:command.requestKey,awardIds:[...command.awardIds].sort(),remarks:command.remarks??null};
}
async function lock(context:XpAuthorityReadTransaction,key:string){
 const rows=await context.tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(${key})) AS acquired`;
 if(rows.length!==1||rows[0]?.acquired!==true)throw new ConflictException({code:'XP_PO_RETRY',detail:'Retry the complete operation.'});
}

// Internal, unregistered writer. The current schema and restricted role still
// prohibit persistence. This is not an activation switch. The parameterized
// header insert is transitional until all consumers support nullable Prisma
// headers; never fake a Project or disable the database constraint.
export async function createConsolidatedPo(
 prisma:PrismaService,request:AuthenticatedUserContext,deps:Dependencies,command:CreateCommand,
 correlationId?:string,
){
 const input=normalize(command);
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  if(!auth.permissions.includes('procurement.po.create'))deny();
  const digest=createHash('sha256').update(JSON.stringify(['XP_PO_CREATE_V1',auth.companyId,auth.userId,
   auth.sessionId,input.awardIds,input.remarks])).digest('hex');
  await lock(context,'xp-po-operation:'+auth.companyId+':'+auth.userId+':'+input.requestKey);
  const prior=await tx.xpPoOperation.findUnique({where:{companyId_actorUserId_requestKey:{
   companyId:auth.companyId,actorUserId:auth.userId,requestKey:input.requestKey}}});
  if(prior){
   if(prior.action!=='CREATE_DRAFT'||prior.originSessionId!==auth.sessionId||prior.bodyDigest!==digest)deny();
   const anchor=await tx.purchaseOrder.findFirst({where:{id:prior.purchaseOrderId,companyId:auth.companyId,scopeKind:'CONSOLIDATED'},
    select:{id:true,poNumber:true,revisionNo:true,createdByUserId:true}});
   if(!anchor||anchor.revisionNo!==0||anchor.createdByUserId!==auth.userId)deny();
   await lock(context,'purchase-order:'+anchor.poNumber);
   await lock(context,'receipt-po:'+auth.companyId+':'+anchor.poNumber);
   const family=await tx.purchaseOrder.findMany({where:{companyId:auth.companyId,poNumber:anchor.poNumber},
    select:{id:true,scopeKind:true}});
   if(!family.length||family.some(r=>r.scopeKind!=='CONSOLIDATED'))deny();
   await resolveXpAffectedRevisionScope(context,deps.access,anchor.id,family.map(r=>r.id));
   return {id:anchor.id};
  }
  const plan=await resolveXpNewOrderAllocations(context,deps.access,input.awardIds);
  const supplier=await tx.supplier.findFirst({where:{id:plan.supplierId,companyId:auth.companyId,isActive:true},
   select:{shortName:true}});
  const company=await tx.company.findUnique({where:{id:auth.companyId},select:{companyCode:true,isActive:true}});
  if(!supplier||!company?.isActive)deny();
  if(purchaseOrderCompanyPrefix(company.companyCode)&&!supplier.shortName?.trim())
   throw new UnprocessableEntityException({code:'PO_SUPPLIER_SHORT_NAME_REQUIRED'});
  const sequence=await tx.numberSequence.findFirst({where:{companyId:auth.companyId,sequenceCode:'PURCHASE_ORDER'},
   select:{entityType:true,formatTemplate:true,resetRule:true}});
  if(!sequence||sequence.entityType!=='PURCHASE_ORDER'||sequence.formatTemplate!=='POYYMM-###'||sequence.resetRule!=='MONTHLY')
   throw new UnprocessableEntityException({code:'PO_NUMBER_SEQUENCE_INVALID'});
  const poNumber=await deps.numbers.next(auth.companyId,'PURCHASE_ORDER',new Date(),tx);
  const identity=purchaseOrderPresentation(company.companyCode,poNumber,supplier.shortName);
  const id=randomUUID();
  const rows=await tx.$queryRaw<{id:string}[]>`INSERT INTO public.purchase_orders
   (id,company_id,project_id,scope_kind,supplier_id,po_number,po_display_number,supplier_short_name_snapshot,
    currency_code,revision_no,remarks,created_by_user_id,created_at,updated_at)
   VALUES (${id}::uuid,${auth.companyId}::uuid,NULL,'CONSOLIDATED',${plan.supplierId}::uuid,${poNumber},
    ${identity.displayNumber},${identity.supplierShortNameSnapshot},'THB',0,${input.remarks},
    ${auth.userId}::uuid,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) RETURNING id`;
  if(rows.length!==1||rows[0]?.id!==id)deny();
  const lines=await tx.purchaseOrderLine.createMany({data:plan.lines.map(line=>({...line,purchaseOrderId:id}))});
  if(lines.count!==plan.lines.length)deny();
  await tx.xpPoOperation.create({data:{companyId:auth.companyId,actorUserId:auth.userId,
   requestKey:input.requestKey,originSessionId:auth.sessionId,action:'CREATE_DRAFT',bodyDigest:digest,purchaseOrderId:id}});
  await deps.audit.record({auth,...(correlationId?{correlationId}:{}),entityType:'PURCHASE_ORDER',entityId:id,
   action:'CREATE_DRAFT',newValues:{scopeKind:'CONSOLIDATED',poNumber,displayNumber:identity.displayNumber,
    currencyCode:plan.currencyCode,projectIds:plan.projectIds,supplierId:plan.supplierId,awardIds:input.awardIds}},tx);
  return {id};
 });
}
