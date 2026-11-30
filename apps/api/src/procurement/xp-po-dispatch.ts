import {createHash} from 'node:crypto';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {PrismaService} from '../prisma/prisma.service';
import {AuthenticatedUserContext} from '../auth/auth.types';
import {ProjectAccessService} from '../projects/project-access.service';
import {AuditService} from '../audit/audit.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {bindXpPoFamily} from './xp-po-lifecycle';
import {approvedPoPdfFilename} from './purchase-order-pdf';

type Command=Readonly<{requestKey:string;orderId:string;kind:'DISPATCH'|'ACKNOWLEDGMENT';channel:'EMAIL'|'LINE';
 recipient:string;evidenceReference:string;acknowledgesEventId?:string|null}>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function deny():never{throw new ForbiddenException({code:'XP_PUR07_DENIED',detail:'Current authority does not permit this operation.'});}
function normalize(input:Command){
 if(!input||Object.keys(input).some(k=>!['requestKey','orderId','kind','channel','recipient','evidenceReference','acknowledgesEventId'].includes(k))||
 typeof input.requestKey!=='string'||!uuid.test(input.requestKey)||typeof input.orderId!=='string'||!uuid.test(input.orderId)||
 !['DISPATCH','ACKNOWLEDGMENT'].includes(input.kind)||!['EMAIL','LINE'].includes(input.channel)||
 typeof input.recipient!=='string'||typeof input.evidenceReference!=='string')deny();
 const recipient=input.recipient.trim(),evidenceReference=input.evidenceReference.trim(),ack=input.acknowledgesEventId??null;
 if(recipient.length<3||recipient.length>320||evidenceReference.length<3||evidenceReference.length>1200||
 (input.kind==='DISPATCH'?ack!==null:typeof ack!=='string'||!uuid.test(ack)))deny();
 return {requestKey:input.requestKey,orderId:input.orderId,kind:input.kind,channel:input.channel,recipient,evidenceReference,ack};
}

// Unregistered text-only PUR07 candidate. Do not send messages, fabricate a
// PDF hash, or accept an ordinary Project document as consolidated evidence.
export async function recordXpPoDispatch(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,audit:AuditService,command:Command){
 const input=normalize(command);
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  if(!auth.roleCodes.includes('PROCUREMENT_OFFICER')||!auth.permissions.includes('procurement.po.edit')||
    !auth.permissions.includes('procurement.po.view'))deny();
  const digest=createHash('sha256').update(JSON.stringify(['XP_PUR07_V1',auth.companyId,auth.userId,auth.sessionId,input])).digest('hex');
  const locks=await tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(${'xp-pur07:'+auth.companyId+':'+auth.userId+':'+input.requestKey})) AS acquired`;
  if(locks.length!==1||locks[0]?.acquired!==true)throw new ConflictException({code:'XP_PO_RETRY'});
  const bound=await bindXpPoFamily(context,access,input.orderId);
  const order=bound.order;
  const projectIds=[...new Set(order.lines.map(l=>l.allocationProjectId))].sort();
  if(projectIds.length<2||projectIds.some(p=>!p||!bound.projectIds.includes(p)))deny();
  const projects=projectIds as string[];
  const prior=await tx.xpPoDispatchEvent.findUnique({where:{companyId_actorUserId_requestKey:{
   companyId:auth.companyId,actorUserId:auth.userId,requestKey:input.requestKey}}});
  if(prior){
   if(prior.purchaseOrderId!==order.id||prior.originSessionId!==auth.sessionId||prior.bodyDigest!==digest||
    JSON.stringify(prior.projectIds)!==JSON.stringify(projects))deny();
   return {id:prior.id};
  }
  if(input.kind==='DISPATCH'){
   if(order.cancelledAt||order.approvalInstance?.approvalState!=='APPROVED'||
    bound.family.some(r=>r.revisionNo>order.revisionNo&&r.approvalInstance?.approvalState==='APPROVED'))deny();
   const approval=await tx.approvalInstance.findFirst({where:{id:order.approvalInstanceId??'',companyId:auth.companyId,
    entityType:'PURCHASE_ORDER',entityId:order.id,approvalState:'APPROVED'},select:{completedAt:true}});
   if(!approval?.completedAt)deny();
  }else{
   const sent=await tx.xpPoDispatchEvent.findFirst({where:{id:input.ack!,companyId:auth.companyId,purchaseOrderId:order.id,kind:'DISPATCH'}});
   if(!sent||JSON.stringify(sent.projectIds)!==JSON.stringify(projects))deny();
  }
  const saved=await tx.xpPoDispatchEvent.create({data:{companyId:auth.companyId,purchaseOrderId:order.id,projectIds:projects,
   kind:input.kind,channel:input.channel,recipient:input.recipient,evidenceReference:input.evidenceReference,
   pdfFileName:input.kind==='DISPATCH'?approvedPoPdfFilename(order.poNumber,order.displayNumber,order.revisionNo):null,
   acknowledgesEventId:input.ack,actorUserId:auth.userId,originSessionId:auth.sessionId,requestKey:input.requestKey,bodyDigest:digest}});
  await audit.record({auth,entityType:'PURCHASE_ORDER',entityId:order.id,
   action:input.kind==='DISPATCH'?'EXTERNAL_SEND_REPORTED':'EXTERNAL_ACK_REPORTED',
   newValues:{eventId:saved.id,poNumber:order.poNumber,revisionNo:order.revisionNo,projectIds:projects,
    channel:input.channel,recipient:input.recipient,evidenceReference:input.evidenceReference,acknowledgesEventId:input.ack,reportedOnly:true}},tx);
  return {id:saved.id};
 });
}
