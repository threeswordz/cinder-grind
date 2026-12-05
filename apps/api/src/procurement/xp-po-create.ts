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

// Exact replay must still authorize the original award Projects, even if
// a later draft edit removed every allocation for one of those Projects.
// Do not re-run the new-order resolver: an existing award is expected to be used.
async function assertCreateReplayAwardScope(context:XpAuthorityReadTransaction,access:ProjectAccessService,awardIds:readonly string[]){
 const {tx,auth}=context;
 const awards=await tx.quotationAward.findMany({where:{id:{in:[...awardIds]},rfq:{companyId:auth.companyId}},
  select:{id:true,rfq:{select:{companyId:true,projectId:true}}}});
 if(awards.length!==awardIds.length||JSON.stringify(awards.map(a=>a.id).sort())!==JSON.stringify([...awardIds].sort())||
   awards.some(a=>a.rfq.companyId!==auth.companyId||!a.rfq.projectId))deny();
 const projects=[...new Set(awards.map(a=>a.rfq.projectId))].sort();
 if(!projects.length)deny();
 const scope=await access.scopeWhere(auth,tx);
 const visible=await tx.project.findMany({where:{AND:[scope,{companyId:auth.companyId,isActive:true,id:{in:projects}}]},select:{id:true}});
 if(JSON.stringify(visible.map(p=>p.id).sort())!==JSON.stringify(projects))deny();
}

// Internal unregistered writer. Nullable ORM header is now representable;
// the physical stage CHECK still prohibits consolidated persistence.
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
   await assertCreateReplayAwardScope(context,deps.access,input.awardIds);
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
  const created=await tx.purchaseOrder.create({data:{id,companyId:auth.companyId,projectId:null,scopeKind:'CONSOLIDATED',
   supplierId:plan.supplierId,poNumber,displayNumber:identity.displayNumber,supplierShortNameSnapshot:identity.supplierShortNameSnapshot,
   currencyCode:'THB',revisionNo:0,remarks:input.remarks,createdByUserId:auth.userId},select:{id:true}});
  if(created.id!==id)deny();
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
