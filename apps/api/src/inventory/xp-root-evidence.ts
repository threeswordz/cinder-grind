import {createHash,randomUUID} from 'node:crypto';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {AuditService} from '../audit/audit.service';
import {bindXpRootRead} from '../authorization/xp-read-projections';
import {PrismaService} from '../prisma/prisma.service';
import {AuthenticatedUserContext} from '../auth/auth.types';
import {ProjectAccessService} from '../projects/project-access.service';
import {DocumentStorage,StoredDocument} from '../documents/document-storage';
import {DocumentPolicyService} from '../documents/document-policy.service';
import {withXpAuthorityRead,XpAuthorityReadTransaction} from '../authorization/xp-authority-transaction';
import {bindXpPoFamily} from '../procurement/xp-po-lifecycle';
import {lockXpReceivingProjects} from './xp-receiving-locks';
import {receivingPurposes,receivingVersion} from './receiving-contract';
import {inventoryUuid} from './inventory-validation';

function deny():never{throw new ForbiddenException({code:'XP_ROOT_EVIDENCE_DENIED',detail:'Current authority or evidence source does not permit this operation.'});}
function conflict(code:string):never{throw new ConflictException({code});}
const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
export function normalizeXpRootUpload(value:unknown,file:{originalname:string;mimetype:string;size:number;buffer:Buffer},policy:DocumentPolicyService){
 if(!value||typeof value!=='object'||Array.isArray(value))deny();
 const v=value as Record<string,unknown>;
 if(Object.keys(v).some(k=>!['requestKey','rootId','expectedVersion','documentTypeId','purpose','signatureConfirmed','supersedesId','reason'].includes(k)))deny();
 if(!receivingPurposes.includes(v.purpose as typeof receivingPurposes[number])||
 typeof v.signatureConfirmed!=='boolean'||(v.purpose==='RECEIVER_SIGNATURE'&&!v.signatureConfirmed)||
 (v.purpose!=='RECEIVER_SIGNATURE'&&v.signatureConfirmed)||typeof v.reason!=='string'||!v.reason.trim()||v.reason.length>1000)deny();
 if(!Buffer.isBuffer(file.buffer)||file.size!==file.buffer.length)deny();
 const bytes=Buffer.from(file.buffer);
 const meta=policy.validate({...file,buffer:bytes});
 if(!['application/pdf','image/png','image/jpeg'].includes(meta.mimeType))deny();
 const signatureOk=meta.mimeType==='application/pdf'?bytes.subarray(0,5).equals(Buffer.from('%PDF-')):
  meta.mimeType==='image/png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):
  bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
 if(!signatureOk)deny();
 const input={requestKey:inventoryUuid(v.requestKey,'requestKey'),rootId:inventoryUuid(v.rootId,'rootId'),
  documentTypeId:inventoryUuid(v.documentTypeId,'documentTypeId'),expectedVersion:receivingVersion(v.expectedVersion),
  purpose:v.purpose as typeof receivingPurposes[number],signatureConfirmed:v.signatureConfirmed,
  supersedesId:v.supersedesId==null?null:inventoryUuid(v.supersedesId,'supersedesId'),reason:v.reason.trim(),
  fileName:meta.fileName,mimeType:meta.mimeType,fileSizeBytes:bytes.length,checksum:hash(bytes)};
 return {input,bytes};
}
type Input=ReturnType<typeof normalizeXpRootUpload>['input'];
async function bind(context:XpAuthorityReadTransaction,access:ProjectAccessService,input:Input){
 const {tx,auth}=context;
 if(!['inventory.receiving.view','inventory.receiving.edit','inventory.receipt.view','documents.document.view','documents.document.upload','documents.document.link'].every(p=>auth.permissions.includes(p)))deny();
 const key='xp-root-evidence:'+auth.companyId+':'+auth.userId+':'+input.requestKey;
 const lock=await tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(${key})) AS acquired`;
 if(lock.length!==1||!lock[0]?.acquired)conflict('XP_ROOT_RETRY');
 const anchor=await tx.xpDeliveryRoot.findFirst({where:{id:input.rootId,companyId:auth.companyId,createdByUserId:auth.userId},select:{id:true,purchaseOrderId:true}});
 if(!anchor)deny();
 const family=await bindXpPoFamily(context,access,anchor.purchaseOrderId);
 await lockXpReceivingProjects(context,family.projectIds);
 const roots=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.xp_delivery_roots WHERE id=${anchor.id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE NOWAIT`;
 if(roots.length!==1||roots[0]?.id!==anchor.id)deny();
 const root=await tx.xpDeliveryRoot.findFirst({where:{id:anchor.id,companyId:auth.companyId,createdByUserId:auth.userId},include:{children:{select:{id:true,status:true,projectId:true,createdByUserId:true}}}});
 if(!root||root.purchaseOrderId!==family.order.id||!root.children.length||root.children.some(c=>c.createdByUserId!==auth.userId||!family.projectIds.includes(c.projectId)))deny();
 const digest=hash(JSON.stringify(['XP_ROOT_EVIDENCE_V1',auth.companyId,auth.userId,auth.sessionId,input]));
 const prior=await tx.xpDeliveryRootEvidence.findFirst({where:{companyId:auth.companyId,recordedByUserId:auth.userId,requestKey:input.requestKey},select:{id:true,rootId:true,operationDigest:true,originSessionId:true}});
 if(prior){
  if(prior.rootId!==root.id||prior.operationDigest!==digest||prior.originSessionId!==auth.sessionId)deny();
  return {root,digest,replayId:prior.id};
 }
 if(root.status!=='HELD'||root.version!==input.expectedVersion||root.children.some(c=>c.status!=='HELD')||
 family.order.cancelledAt||family.order.approvalInstance?.approvalState!=='APPROVED'||
 family.family.some(r=>r.revisionNo>family.order.revisionNo&&r.approvalInstance?.approvalState==='APPROVED')||
 await tx.goodsReceipt.count({where:{companyId:auth.companyId,deliveryId:{in:root.children.map(c=>c.id)}}}))deny();
 if(!await tx.documentType.findFirst({where:{id:input.documentTypeId,companyId:auth.companyId,isActive:true},select:{id:true}}))deny();
 if(input.supersedesId&&!await tx.xpDeliveryRootEvidence.findFirst({where:{id:input.supersedesId,rootId:root.id,companyId:auth.companyId,purpose:input.purpose,replacements:{none:{}}},select:{id:true}}))deny();
 return {root,digest,replayId:null};
}

// External file preparation is intentionally outside the fenced DB callback.
// Rebind live authority and all root facts before any metadata write. Never
// adopt an existing document ID or create a generic PROJECT/child link.
export async function uploadXpRootEvidence(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,
 storage:DocumentStorage,policy:DocumentPolicyService,value:unknown,file:{originalname:string;mimetype:string;size:number;buffer:Buffer}){
 const {input,bytes}=normalizeXpRootUpload(value,file,policy);
 const checked=await withXpAuthorityRead(prisma,request,context=>bind(context,access,input));
 if(checked.replayId)return {id:checked.replayId};
 let stored:StoredDocument|undefined;
 let callbackReturned=false;
 try{
  stored=await storage.put(bytes);
  const prepared=stored;
  if(prepared.storageProvider!=='LOCAL')deny();
  const readback=await storage.read(prepared.storageKey);
  if(readback.length!==input.fileSizeBytes||hash(readback)!==input.checksum)deny();
  const result=await withXpAuthorityRead(prisma,request,async context=>{
   const {tx,auth}=context;
   const bound=await bind(context,access,input);
   if(bound.replayId)return {id:bound.replayId,used:false};
   const doc=await tx.document.create({data:{id:randomUUID(),companyId:auth.companyId,documentTypeId:input.documentTypeId,
    fileName:input.fileName,storageProvider:prepared.storageProvider,storageKey:prepared.storageKey,mimeType:input.mimeType,
    fileSizeBytes:input.fileSizeBytes,checksum:input.checksum,uploadedByUserId:auth.userId}});
   await tx.xpRootDocumentOwner.create({data:{companyId:auth.companyId,rootId:bound.root.id,documentId:doc.id}});
   await tx.documentLink.create({data:{documentId:doc.id,entityType:'XP_DELIVERY_ROOT',entityId:bound.root.id,linkedByUserId:auth.userId}});
   const evidence=await tx.xpDeliveryRootEvidence.create({data:{companyId:auth.companyId,rootId:bound.root.id,documentId:doc.id,
    purpose:input.purpose,checksum:input.checksum,signatureConfirmed:input.signatureConfirmed,supersedesId:input.supersedesId,
    recordedByUserId:auth.userId,requestKey:input.requestKey,originSessionId:auth.sessionId,operationDigest:bound.digest}});
   if((await tx.xpDeliveryRoot.updateMany({where:{id:bound.root.id,companyId:auth.companyId,status:'HELD',version:input.expectedVersion},
    data:{version:{increment:1}}})).count!==1)deny();
   await tx.auditLog.create({data:{companyId:auth.companyId,entityType:'XP_DELIVERY_ROOT',entityId:bound.root.id,
    actorUserId:auth.userId,action:'ATTACH',newValues:{evidenceId:evidence.id,rootVersion:input.expectedVersion+1,purpose:input.purpose}}});
   callbackReturned=true;
   return {id:evidence.id,used:true};
  });
  if(!result.used)await storage.remove(prepared.storageKey);
  return {id:result.id};
 }catch(error){
  // On definite pre-commit callback failure, no metadata can commit. If the
  // callback returned and commit outcome is uncertain, retain the private
  // file for reconciliation rather than deleting potentially committed bytes.
  if(stored&&!callbackReturned)await storage.remove(stored.storageKey);
  throw error;
 }
}

const downloadSelect=Prisma.validator<Prisma.XpDeliveryRootEvidenceSelect>()({
 id:true,companyId:true,rootId:true,documentId:true,checksum:true,
 owner:{select:{rootId:true,companyId:true,documentId:true,document:{select:{
  id:true,companyId:true,isActive:true,storageProvider:true,storageKey:true,fileName:true,
  mimeType:true,fileSizeBytes:true,checksum:true,links:{select:{entityType:true,entityId:true}},
 }}}},
});
type RootEvidenceDownload=Prisma.XpDeliveryRootEvidenceGetPayload<{select:typeof downloadSelect}>;

export function validateXpRootDownload(row:RootEvidenceDownload,companyId:string,rootId:string,evidenceId:string){
 const {owner}=row;
 const d=owner.document;
 if(row.id!==evidenceId||row.companyId!==companyId||row.rootId!==rootId||
  owner.companyId!==companyId||owner.rootId!==rootId||owner.documentId!==row.documentId||
  d.companyId!==companyId||d.id!==row.documentId||!d.isActive||d.storageProvider!=='LOCAL'||
  !['application/pdf','image/png','image/jpeg'].includes(d.mimeType)||
  d.checksum!==row.checksum||!(/^[0-9a-f]{64}$/).test(row.checksum)||
  d.links.length!==1||d.links[0]?.entityType!=='XP_DELIVERY_ROOT'||d.links[0]?.entityId!==rootId)deny();
 return {documentId:d.id,storageKey:d.storageKey,fileName:d.fileName,
  mimeType:d.mimeType,fileSizeBytes:d.fileSizeBytes,checksum:row.checksum};
}

export async function downloadXpRootEvidence(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,
 audit:AuditService,storage:DocumentStorage,rootId:string,evidenceId:string){
 const snapshot=async(context:XpAuthorityReadTransaction)=>{
  const {anchor}=await bindXpRootRead(context,access,rootId);
  const {tx,auth}=context;
  const row=await tx.xpDeliveryRootEvidence.findFirst({where:{id:evidenceId,companyId:auth.companyId,
   rootId:anchor.id,replacements:{none:{}}},select:downloadSelect});
  if(!row)deny();
  return validateXpRootDownload(row,auth.companyId,rootId,evidenceId);
 };
 const prepared=await withXpAuthorityRead(prisma,request,snapshot);
 let bytes:Buffer;
 try{bytes=Buffer.from(await storage.read(prepared.storageKey));}catch{deny();}
 if(bytes.length!==prepared.fileSizeBytes||hash(bytes)!==prepared.checksum)deny();
 return withXpAuthorityRead(prisma,request,async context=>{
  const current=await snapshot(context);
  if(JSON.stringify(current)!==JSON.stringify(prepared))deny();
  await audit.record({auth:context.auth,entityType:'DOCUMENT',entityId:current.documentId,action:'DOWNLOAD',
   newValues:{rootId,evidenceId}},context.tx);
  return {bytes,fileName:current.fileName,mimeType:current.mimeType};
 });
}
