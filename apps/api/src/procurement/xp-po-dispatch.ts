import {createHash,randomUUID} from 'node:crypto';
import {DocumentStorage,StoredDocument} from '../documents/document-storage';
import {DocumentPolicyService} from '../documents/document-policy.service';
import {XpAuthorityReadTransaction} from '../authorization/xp-authority-transaction';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {PrismaService} from '../prisma/prisma.service';
import {AuthenticatedUserContext} from '../auth/auth.types';
import {ProjectAccessService} from '../projects/project-access.service';
import {AuditService} from '../audit/audit.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {bindXpPoFamily} from './xp-po-lifecycle';
import {approvedPoPdfFilename} from './purchase-order-pdf';
import {verifyXpDispatchReplayEvidence} from './xp-dispatch-replay-evidence';
import {matchesXpDispatchEvent,matchesXpDispatchAckSource} from './xp-dispatch-event-integrity';
import {runXpDispatchOnce} from './xp-dispatch-transaction';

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

// Map only confirmed DB transaction aborts to the existing conflict code.
// No automatic retry and no new storage cleanup or ambiguous-commit behavior.
function dispatchTransaction<T>(prisma:PrismaService,request:AuthenticatedUserContext,work:(c:XpAuthorityReadTransaction)=>Promise<T>):Promise<T>{
 return runXpDispatchOnce(()=>withXpAuthorityRead(prisma,request,work),
  error=>error instanceof Prisma.PrismaClientKnownRequestError?error:undefined,
  ()=>new ConflictException({code:'XP_PO_RETRY',detail:'Retry the complete operation.'}));
}
type Attachment={documentTypeId:string;fileName:string;mimeType:string;fileSizeBytes:number;checksum:string};
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
async function bindDispatch(context:XpAuthorityReadTransaction,access:ProjectAccessService,input:ReturnType<typeof normalize>,attachment?:Attachment){
  const {tx,auth}=context;
  if(!auth.roleCodes.includes('PROCUREMENT_OFFICER')||!auth.permissions.includes('procurement.po.edit')||
    !auth.permissions.includes('procurement.po.view'))deny();
  if(attachment&&!['documents.document.view','documents.document.upload','documents.document.link'].every(p=>auth.permissions.includes(p)))deny();
  const digest=createHash('sha256').update(JSON.stringify(attachment?['XP_PUR07_ATTACHMENT_V1',auth.companyId,auth.userId,auth.sessionId,input,attachment]:['XP_PUR07_V1',auth.companyId,auth.userId,auth.sessionId,input])).digest('hex');
  const locks=await tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(${'xp-pur07:'+auth.companyId+':'+auth.userId+':'+input.requestKey})) AS acquired`;
  if(locks.length!==1||locks[0]?.acquired!==true)throw new ConflictException({code:'XP_PO_RETRY'});
  const bound=await bindXpPoFamily(context,access,input.orderId);
  const order=bound.order;
  const projectIds=[...new Set(order.lines.map(l=>l.allocationProjectId))].sort();
  if(projectIds.length<2||projectIds.some(p=>!p||!bound.projectIds.includes(p)))deny();
  const projects=projectIds as string[];
  const pdfFileName=approvedPoPdfFilename(order.poNumber,order.displayNumber,order.revisionNo);
  const eventPin={companyId:auth.companyId,purchaseOrderId:order.id,projectIds:projects,
   kind:input.kind,channel:input.channel,recipient:input.recipient,evidenceReference:input.evidenceReference,
   pdfFileName:input.kind==='DISPATCH'?pdfFileName:null,acknowledgesEventId:input.ack,
   actorUserId:auth.userId,originSessionId:auth.sessionId,requestKey:input.requestKey,bodyDigest:digest};
  if(input.kind==='ACKNOWLEDGMENT'){
   const sent=await tx.xpPoDispatchEvent.findFirst({where:{id:input.ack!,companyId:auth.companyId,purchaseOrderId:order.id,kind:'DISPATCH'}});
   if(!sent||!matchesXpDispatchAckSource(sent,{id:input.ack!,companyId:auth.companyId,purchaseOrderId:order.id,projectIds:projects,pdfFileName}))deny();
  }
  const prior=await tx.xpPoDispatchEvent.findUnique({where:{companyId_actorUserId_requestKey:{
   companyId:auth.companyId,actorUserId:auth.userId,requestKey:input.requestKey}}});
  if(prior){
   if(!matchesXpDispatchEvent(prior,eventPin))deny();
   return {order,projects,eventPin,replayId:prior.id};
  }
  if(input.kind==='DISPATCH'){
   if(order.cancelledAt||order.approvalInstance?.approvalState!=='APPROVED'||
    bound.family.some(r=>r.revisionNo>order.revisionNo&&r.approvalInstance?.approvalState==='APPROVED'))deny();
   const approval=await tx.approvalInstance.findFirst({where:{id:order.approvalInstanceId??'',companyId:auth.companyId,
    entityType:'PURCHASE_ORDER',entityId:order.id,approvalState:'APPROVED'},select:{completedAt:true}});
   if(!approval?.completedAt)deny();
  }
  if(attachment&&!await tx.documentType.findFirst({where:{id:attachment.documentTypeId,companyId:auth.companyId,isActive:true},select:{id:true}}))deny();
  return {order,projects,eventPin,replayId:null};
}
async function saveDispatch(context:XpAuthorityReadTransaction,audit:AuditService,input:ReturnType<typeof normalize>,bound:Awaited<ReturnType<typeof bindDispatch>>,attachment?:Attachment,stored?:StoredDocument){
  const {tx,auth}=context;const {order,projects,eventPin}=bound;
  const saved=await tx.xpPoDispatchEvent.create({data:eventPin});
  if(!matchesXpDispatchEvent(saved,eventPin))deny();
  if(attachment&&stored){
   const doc=await tx.document.create({data:{id:randomUUID(),companyId:auth.companyId,documentTypeId:attachment.documentTypeId,fileName:attachment.fileName,mimeType:attachment.mimeType,fileSizeBytes:attachment.fileSizeBytes,checksum:attachment.checksum,storageProvider:stored.storageProvider,storageKey:stored.storageKey,uploadedByUserId:auth.userId}});
   await tx.xpPoDispatchAttachment.create({data:{eventId:saved.id,companyId:auth.companyId,purchaseOrderId:order.id,documentId:doc.id,checksum:attachment.checksum}});
   await tx.documentLink.create({data:{documentId:doc.id,entityType:'XP_PO_DISPATCH_EVIDENCE',entityId:order.id,linkedByUserId:auth.userId}});
  }
  await audit.record({auth,entityType:'PURCHASE_ORDER',entityId:order.id,
   action:input.kind==='DISPATCH'?'EXTERNAL_SEND_REPORTED':'EXTERNAL_ACK_REPORTED',
   newValues:{eventId:saved.id,poNumber:order.poNumber,revisionNo:order.revisionNo,projectIds:projects,
    channel:input.channel,recipient:input.recipient,evidenceReference:input.evidenceReference,acknowledgesEventId:input.ack,reportedOnly:true}},tx);
  return {id:saved.id};
}
export async function recordXpPoDispatch(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,audit:AuditService,command:Command){
 const input=normalize(command);
 return dispatchTransaction(prisma,request,async context=>{
  const bound=await bindDispatch(context,access,input);
  return bound.replayId?{id:bound.replayId}:saveDispatch(context,audit,input,bound);
 });
}
export function normalizeXpDispatchAttachment(documentTypeId:string,file:{originalname:string;mimetype:string;size:number;buffer:Buffer},policy:DocumentPolicyService){
 if(!uuid.test(documentTypeId)||!Buffer.isBuffer(file.buffer)||file.size!==file.buffer.length)deny();
 const bytes=Buffer.from(file.buffer),meta=policy.validate({...file,buffer:bytes});
 const signature=meta.mimeType==='application/pdf'?bytes.subarray(0,5).equals(Buffer.from('%PDF-')):meta.mimeType==='image/png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):meta.mimeType==='image/jpeg'&&bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
 if(!signature)deny();
 return {bytes,attachment:{documentTypeId,fileName:meta.fileName,mimeType:meta.mimeType,fileSizeBytes:bytes.length,checksum:hash(bytes)}};
}
// Re-fence after storage I/O; a new document, exact revision event and link
// commit together. Never adopt an existing document or claim external delivery.
export async function uploadXpPoDispatch(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,audit:AuditService,storage:DocumentStorage,policy:DocumentPolicyService,command:Command,documentTypeId:string,file:{originalname:string;mimetype:string;size:number;buffer:Buffer}){
 const input=normalize(command),{bytes,attachment}=normalizeXpDispatchAttachment(documentTypeId,file,policy);
 const checked=await dispatchTransaction(prisma,request,c=>bindDispatch(c,access,input,attachment));
 const verifyReplay=async(id:string)=>{
  const snapshot=()=>dispatchTransaction(prisma,request,async c=>{
   const bound=await bindDispatch(c,access,input,attachment);
   if(bound.replayId!==id)deny();
   const pin=await readXpDispatchEvidenceInFence(c,bound.order.id,bound.projects,id);
   if(!pin)deny();
   return pin;
  });
  try{await verifyXpDispatchReplayEvidence(attachment,snapshot,key=>storage.read(key));}
  catch(error){if(error instanceof Error&&error.message==='XP_DISPATCH_REPLAY_EVIDENCE_HOLD')deny();throw error;}
  return {id};
 };
 if(checked.replayId)return verifyReplay(checked.replayId);
 let stored:StoredDocument|undefined,callbackReturned=false;
 try{
  stored=await storage.put(bytes);const prepared=stored;
  if(prepared.storageProvider!=='LOCAL'||hash(await storage.read(prepared.storageKey))!==attachment.checksum)deny();
  const result=await dispatchTransaction(prisma,request,async c=>{
   const bound=await bindDispatch(c,access,input,attachment);
   if(bound.replayId)return {id:bound.replayId,used:false};
   const saved=await saveDispatch(c,audit,input,bound,attachment,prepared);callbackReturned=true;
   return {...saved,used:true};
  });
  if(!result.used){
   await storage.remove(prepared.storageKey);stored=undefined;
   return await verifyReplay(result.id);
  }
  return {id:result.id};
 }catch(error){if(stored&&!callbackReturned)await storage.remove(stored.storageKey);throw error;}
}

type DispatchEvidenceRecord={
 eventId:string;companyId:string;purchaseOrderId:string;documentId:string;checksum:string;
 event:{id:string;companyId:string;purchaseOrderId:string;projectIds:string[];actorUserId:string};
 document:{id:string;companyId:string;fileName:string;mimeType:string;fileSizeBytes:number;checksum:string|null;
  storageProvider:string;storageKey:string;isActive:boolean;uploadedByUserId:string;xpRootOwner:{documentId:string}|null;
  links:{entityType:string;entityId:string;linkedByUserId:string}[]};
};
// Fail closed on missing or inconsistent ownership. Only a separately authorized
// download may receive the storage identity; never expose it in an HTTP DTO.
export function validateXpDispatchEvidence(row:DispatchEvidenceRecord,companyId:string,orderId:string,eventId:string,projects:readonly (string|null)[]){
 const {event:e,document:d}=row;
 if(projects.length<2||projects.some(p=>!p)||row.companyId!==companyId||row.purchaseOrderId!==orderId||row.eventId!==eventId||
  e.id!==eventId||e.companyId!==companyId||e.purchaseOrderId!==orderId||JSON.stringify(e.projectIds)!==JSON.stringify(projects)||
  row.documentId!==d.id||d.companyId!==companyId||!d.isActive||d.storageProvider!=='LOCAL'||!d.storageKey||
  d.xpRootOwner!==null||d.uploadedByUserId!==e.actorUserId||!['application/pdf','image/png','image/jpeg'].includes(d.mimeType)||
  !Number.isSafeInteger(d.fileSizeBytes)||d.fileSizeBytes<=0||d.fileSizeBytes>25*1024*1024||
  !/^[0-9a-f]{64}$/.test(row.checksum)||d.checksum!==row.checksum||!d.fileName||
  d.links.length!==1||d.links[0]?.entityType!=='XP_PO_DISPATCH_EVIDENCE'||d.links[0].entityId!==orderId||
  d.links[0].linkedByUserId!==e.actorUserId)deny();
 return {documentId:d.id,fileName:d.fileName,mimeType:d.mimeType,fileSizeBytes:d.fileSizeBytes,checksum:row.checksum,storageKey:d.storageKey};
}
const evidenceSelect={eventId:true,companyId:true,purchaseOrderId:true,documentId:true,checksum:true,
 event:{select:{id:true,companyId:true,purchaseOrderId:true,projectIds:true,actorUserId:true}},
 document:{select:{id:true,companyId:true,fileName:true,mimeType:true,fileSizeBytes:true,checksum:true,storageProvider:true,storageKey:true,isActive:true,uploadedByUserId:true,
 xpRootOwner:{select:{documentId:true}},links:{select:{entityType:true,entityId:true,linkedByUserId:true}}}}} as const;

export async function readXpDispatchEvidenceInFence(context:XpAuthorityReadTransaction,orderId:string,projects:readonly (string|null)[],eventId:string){
 const {tx,auth}=context;
 if(!auth.permissions.includes('procurement.po.view')||!auth.permissions.includes('documents.document.view'))deny();
 const row=await tx.xpPoDispatchAttachment.findFirst({where:{companyId:auth.companyId,purchaseOrderId:orderId,eventId},select:evidenceSelect});
 return row?validateXpDispatchEvidence(row,auth.companyId,orderId,eventId,projects):null;
}
async function dispatchEvidenceSnapshot(context:XpAuthorityReadTransaction,access:ProjectAccessService,orderId:string,eventId:string){
 if(!context.auth.permissions.includes('procurement.po.view')||!context.auth.permissions.includes('documents.document.view'))deny();
 const bound=await bindXpPoFamily(context,access,orderId);
 const projects=[...new Set(bound.order.lines.map(l=>l.allocationProjectId))].sort();
 const row=await readXpDispatchEvidenceInFence(context,orderId,projects,eventId);
 if(!row)deny();
 return row;
}
export async function downloadXpPoDispatchEvidence(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,audit:AuditService,storage:DocumentStorage,orderId:string,eventId:string){
 if(!uuid.test(orderId)||!uuid.test(eventId))deny();
 const prepared=await dispatchTransaction(prisma,request,c=>dispatchEvidenceSnapshot(c,access,orderId,eventId));
 const bytes=Buffer.from(await storage.read(prepared.storageKey));
 if(bytes.length!==prepared.fileSizeBytes||hash(bytes)!==prepared.checksum)deny();
 return dispatchTransaction(prisma,request,async c=>{
  const current=await dispatchEvidenceSnapshot(c,access,orderId,eventId);
  if(JSON.stringify(prepared)!==JSON.stringify(current))deny();
  await audit.record({auth:c.auth,entityType:'DOCUMENT',entityId:current.documentId,action:'DOWNLOAD',
   newValues:{purchaseOrderId:orderId,dispatchEventId:eventId,checksum:current.checksum}},c.tx);
  return {bytes,fileName:current.fileName,mimeType:current.mimeType};
 });
}
