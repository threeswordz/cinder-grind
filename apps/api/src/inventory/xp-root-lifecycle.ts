import {createHash} from 'node:crypto';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {PrismaService} from '../prisma/prisma.service';
import {AuthenticatedUserContext} from '../auth/auth.types';
import {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {bindXpPoFamily} from '../procurement/xp-po-lifecycle';
import {receivingVersion} from './receiving-contract';
import {inventoryUuid} from './inventory-validation';
import {lockXpReceivingProjects} from './xp-receiving-locks';
import {matchesXpRootTransition} from './xp-root-transition-readback';

type Action='RETURN'|'VOID';
type Command={requestKey:string;expectedRootVersion:number;reason:string};
function deny():never{throw new ForbiddenException({code:'XP_ROOT_LIFECYCLE_DENIED'});}
function conflict(code:string):never{throw new ConflictException({code});}
export function xpRootLifecycleDigest(auth:Pick<AuthenticatedUserContext,'companyId'|'userId'|'sessionId'>,rootId:string,action:Action,input:Command){
 return createHash('sha256').update(JSON.stringify(['XP_ROOT_LIFECYCLE_V1',auth.companyId,auth.userId,auth.sessionId,rootId,action,input.requestKey,input.expectedRootVersion,input.reason])).digest('hex');
}
export function assertXpRootLifecycleActor(auth:Pick<AuthenticatedUserContext,'userId'|'permissions'|'roleCodes'>,makerIds:readonly string[],action:Action){
 const base=['inventory.receiving.view','inventory.receipt.view','documents.document.view'];
 if(!base.every(p=>auth.permissions.includes(p)))deny();
 if(action==='RETURN'){
  if(!auth.roleCodes.includes('PROCUREMENT_OFFICER')||!auth.permissions.includes('inventory.receiving.check')||makerIds.includes(auth.userId))deny();
 }else if(action==='VOID'){
  if(!auth.permissions.includes('inventory.receiving.edit')||!makerIds.length||makerIds.some(id=>id!==auth.userId))deny();
 }else deny();
}
export async function changeXpRoot(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,rootId:string,action:Action,value:unknown){
 if(action!=='RETURN'&&action!=='VOID')deny();
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['requestKey','expectedRootVersion','reason'].includes(k)))deny();
 const v=value as Record<string,unknown>;
 if(typeof v.reason!=='string'||!v.reason.trim()||v.reason.length>1000)deny();
 const input={requestKey:inventoryUuid(v.requestKey,'requestKey'),expectedRootVersion:receivingVersion(v.expectedRootVersion),reason:v.reason.trim()};
 rootId=inventoryUuid(rootId,'rootId');
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  const digest=xpRootLifecycleDigest(auth,rootId,action,input);
  const key='xp-root-lifecycle:'+auth.companyId+':'+auth.userId+':'+input.requestKey;
  const locked=await tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(${key})) AS acquired`;
  if(locked.length!==1||!locked[0]?.acquired)conflict('XP_ROOT_RETRY');
  const anchor=await tx.xpDeliveryRoot.findFirst({where:{id:rootId,companyId:auth.companyId},select:{purchaseOrderId:true}});
  if(!anchor)deny();
  const family=await bindXpPoFamily(context,access,anchor.purchaseOrderId);
  await lockXpReceivingProjects(context,family.projectIds);
  const roots=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.xp_delivery_roots WHERE id=${rootId}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE NOWAIT`;
  if(roots.length!==1||roots[0]?.id!==rootId)deny();
  const childLocks=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.receiving_deliveries WHERE xp_root_id=${rootId}::uuid AND company_id=${auth.companyId}::uuid ORDER BY id FOR UPDATE NOWAIT`;
  const root=await tx.xpDeliveryRoot.findFirst({where:{id:rootId,companyId:auth.companyId},include:{children:{orderBy:{id:'asc'}}}});
  if(!root||root.purchaseOrderId!==family.order.id||!root.children.length||
   JSON.stringify(childLocks.map(x=>x.id))!==JSON.stringify(root.children.map(x=>x.id))||
   root.children.some(c=>c.companyId!==auth.companyId||c.purchaseOrderId!==root.purchaseOrderId||!family.projectIds.includes(c.projectId)))deny();
  assertXpRootLifecycleActor(auth,[root.createdByUserId,...root.children.map(c=>c.createdByUserId)],action);
  const prior=await tx.auditLog.findFirst({where:{companyId:auth.companyId,entityType:'XP_DELIVERY_ROOT',actorUserId:auth.userId,action:{in:['RETURN','VOID']},
   newValues:{path:['requestKey'],equals:input.requestKey}},select:{entityId:true,action:true,newValues:true}});
  if(prior){
   const p=prior.newValues;
   if(prior.entityId!==root.id||prior.action!==action||!p||typeof p!=='object'||Array.isArray(p)||
    p.operationDigest!==digest||p.originSessionId!==auth.sessionId||p.rootVersion!==input.expectedRootVersion+1)deny();
   return {id:root.id};
  }
  if(!['HELD','CHECKED'].includes(root.status)||root.version!==input.expectedRootVersion||root.version>=2147483647||
   family.order.cancelledAt||family.order.approvalInstance?.approvalState!=='APPROVED'||
   family.family.some(o=>o.revisionNo>family.order.revisionNo&&o.approvalInstance?.approvalState==='APPROVED')||
   root.children.some(c=>c.status!==root.status||c.version>=2147483647)||
   await tx.goodsReceipt.count({where:{companyId:auth.companyId,deliveryId:{in:root.children.map(c=>c.id)}}}))deny();
  const status=action==='RETURN'?'HELD':'VOID';
  const next=root.version+1;
  if((await tx.xpDeliveryRoot.updateMany({where:{id:root.id,companyId:auth.companyId,status:root.status,version:root.version},data:{status,version:next}})).count!==1)deny();
  const children=root.children.map(c=>({id:c.id,version:c.version+1}));
  await tx.auditLog.create({data:{companyId:auth.companyId,actorUserId:auth.userId,entityType:'XP_DELIVERY_ROOT',entityId:root.id,action,
   newValues:{schemaVersion:1,rootVersion:next,previousRootVersion:root.version,requestKey:input.requestKey,originSessionId:auth.sessionId,
    operationDigest:digest,reason:input.reason,status,children}}});
  for(const c of root.children){
   if((await tx.receivingDelivery.updateMany({where:{id:c.id,companyId:auth.companyId,xpRootId:root.id,version:c.version,status:c.status},
    data:{status,version:c.version+1,checkedByUserId:null,checkedAt:null,checkNote:null,...(action==='VOID'?{voidReason:input.reason}:{})}})).count!==1)deny();
   const snapshot=await tx.$queryRaw<{facts:Prisma.InputJsonValue}[]>`SELECT public.erp_receiving_snapshot(${c.id}::uuid) AS facts`;
   if(snapshot.length!==1||!snapshot[0]?.facts)deny();
   await tx.receivingDeliveryEvent.create({data:{companyId:auth.companyId,deliveryId:c.id,actorUserId:auth.userId,version:c.version+1,action,note:input.reason,facts:snapshot[0].facts}});
  }
  const observed=await tx.xpDeliveryRoot.findFirst({where:{id:root.id,companyId:auth.companyId},include:{children:{orderBy:{id:'asc'}}}});
  if(!matchesXpRootTransition(root,root.children,observed,observed?.children??[],action,input.reason))deny();
  return {id:root.id};
 });
}
