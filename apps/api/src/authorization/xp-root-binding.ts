import {hasXpApprovedPo,xpPoApprovalSelect} from './xp-po-approval-ancestry';
import { createHash, randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ProjectAccessService } from '../projects/project-access.service';
import { DocumentStorage } from '../documents/document-storage';
import { XpAuthorityReadTransaction, withXpAuthorityRead } from './xp-authority-transaction';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { assertXpRootCheckerCurrent } from './xp-root-check-current';
import {lockXpReceivingProjects} from '../inventory/xp-receiving-locks';

type ReleaseAction='CREATE'|'SUBMIT'|'APPROVE';
type ProofAction=ReleaseAction|'ISSUE_CHECK';
// Internal canonical proof, derived only after current scope, facts and byte validation.
export type XpSignedCheckOrigin=Readonly<{
 rootId:string; revisionId:string; checkId:string; requestKey:string; rootVersion:number;
 factsDigest:string; evidenceDigest:string; operationDigest:string;
 projectIds:readonly string[]; evidenceTuples:readonly unknown[];
}>;
type XpCheckOriginWriter=(context:XpAuthorityReadTransaction, proof:XpSignedCheckOrigin)=>Promise<void>;
export type XpRootCheckCommand=Readonly<{requestKey:string;expectedRootVersion:number;reason:string}>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type OperationActor=Pick<XpAuthorityReadTransaction['auth'],'companyId'|'userId'|'sessionId'>;
export function xpRootCheckOperationDigest(actor:OperationActor,rootId:string,childId:string,command:XpRootCheckCommand):string{
 return createHash('sha256').update(JSON.stringify(['XP_ROOT_CHECK_V1',actor.companyId,actor.userId,actor.sessionId,rootId,childId,command.expectedRootVersion,command.reason])).digest('hex');
}
const validVersion=(v:number)=>Number.isInteger(v)&&v>0&&v<2147483647;
const checkerPermissions=['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view'];
const capabilities:Record<ReleaseAction,string>={CREATE:'inventory.receipt.create',SUBMIT:'inventory.receipt.submit',APPROVE:'inventory.receipt.approve'};
function deny():never {throw new ForbiddenException({code:'XP_ROOT_CHECK_REQUIRED',detail:'Current verified receiving evidence is required.'});}
// Choose the newest approval before checking cancellation. Filtering cancelled
// rows first could resurrect a superseded commercial commitment.
export async function assertXpRootCurrentOrder(tx:Pick<Prisma.TransactionClient,'purchaseOrder'>,companyId:string,poNumber:string,orderId:string){
 const current=await tx.purchaseOrder.findFirst({where:{companyId,poNumber,
   approvalInstance:{approvalState:'APPROVED'}},orderBy:{revisionNo:'desc'},select:{id:true,companyId:true,approvalInstanceId:true,approvalInstance:{select:xpPoApprovalSelect},cancelledAt:true,scopeKind:true,projectId:true}});
 if(!current||!hasXpApprovedPo(current,companyId)||current.id!==orderId||current.cancelledAt!==null||current.scopeKind!=='CONSOLIDATED'||current.projectId!==null)deny();
}
function ordered<T extends {id:string}>(rows:readonly T[]):T[]{return [...rows].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);}
function ids(rows:readonly string[]):string[]{return [...new Set(rows)].sort();}
function same(left:readonly string[],right:readonly string[]):boolean{return JSON.stringify(ids(left))===JSON.stringify(ids(right));}
function qty(value:Prisma.Decimal):string{
 if(!value.isFinite()||value.decimalPlaces()>4||value.lt(0))deny();
 return value.toFixed(4);
}
// Versioned, tuple-only digest contract shared with the future root check
// writer. Array positions are fixed; sort persisted row sets by UUID first.
export function xpRootDigest(kind:'facts'|'evidence'|'child-lines',tuples:unknown):string{
 return createHash('sha256').update(JSON.stringify(['XP_ROOT_V1',kind,tuples])).digest('hex');
}
async function lockKey(context:XpAuthorityReadTransaction,key:string):Promise<void>{
 const result=await context.tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(${key})) AS acquired`;
 if(result.length!==1||result[0]?.acquired!==true)throw new ConflictException({code:'XP_ROOT_RETRY',detail:'Retry the complete receiving operation.'});
}

/**
 * Internal release verification only; never expose the root, checker context,
 * aggregate allocation, filenames, hashes or bytes to a child actor.
 * Requires the Company fence as the first transaction statement. The root
 * tables/allocations are still dormant in this stage: do not call from legacy
 * routes, grant access, create a root, or bypass the database admission hold.
 * Issuance shares exactly the same v1 digests and byte verification. The
 * root/child transition, events and immutable CHECK operation receipt are in
 * the same transaction; database activation remains a separate gate.
 */
export async function assertXpChildRootReady(
 context:XpAuthorityReadTransaction, access:ProjectAccessService,
 storage:Pick<DocumentStorage,'read'>, childId:string, action:ReleaseAction,
):Promise<void>{
 await verifyXpRootProof(context,access,storage,childId,action);
}

/** Internal issuance/replay primitive. Caller must own the same fenced
 * transaction. Failure must abort that entire transaction. No HTTP or legacy entry point; database stage hold and
 * restricted role denial remain in force. */
export async function recordXpRootCheck(
 context:XpAuthorityReadTransaction, access:ProjectAccessService,
 storage:Pick<DocumentStorage,'read'>, childId:string, command:XpRootCheckCommand,
):Promise<void>{
 await verifyXpRootProof(context,access,storage,childId,'ISSUE_CHECK',command);
}

// Internal command entry: issuance/replay always begins with the live Company
// fence. No controller registration, no external document writes, and no
// root/aggregate DTO. The database stage hold still prohibits activation.
export async function executeXpRootCheck(
 prisma:PrismaService, request:AuthenticatedUserContext, access:ProjectAccessService,
 storage:Pick<DocumentStorage,'read'>, childId:string, command:XpRootCheckCommand,
):Promise<void>{
 const input={requestKey:command.requestKey,expectedRootVersion:command.expectedRootVersion,reason:command.reason};
 await withXpAuthorityRead(prisma,request,async context=>{
   if(typeof childId!=='string'||!uuid.test(childId))deny();
   await recordXpRootCheck(context,access,storage,childId,input);
 });
}

// Only the independently authenticated, isolated executor supplies an origin
// writer. No generic signing endpoint or caller-provided facts are accepted.
export async function recordXpSignedRootCheck(
 context:XpAuthorityReadTransaction, access:ProjectAccessService,
 storage:Pick<DocumentStorage,'read'>, childId:string, command:XpRootCheckCommand,
 originWriter:XpCheckOriginWriter,
):Promise<void>{
 if(typeof originWriter!=='function')deny();
 await verifyXpRootProof(context,access,storage,childId,'ISSUE_CHECK',command,originWriter);
}

async function verifyXpRootProof(
 context:XpAuthorityReadTransaction, access:ProjectAccessService,
 storage:Pick<DocumentStorage,'read'>, childId:string, action:ProofAction, command?:XpRootCheckCommand,
 originWriter?:XpCheckOriginWriter,
):Promise<void>{
 const {tx,auth}=context;
 const checkCommand=action==='ISSUE_CHECK';
 let issuing=checkCommand;
 if(action==='ISSUE_CHECK'){
   if(!auth.roleCodes.includes('PROCUREMENT_OFFICER')||!checkerPermissions.every(p=>auth.permissions.includes(p)))deny();
   if(!command||typeof command.requestKey!=='string'||!uuid.test(command.requestKey)||!validVersion(command.expectedRootVersion)||typeof command.reason!=='string'||!command.reason.trim()||command.reason.length>1000)deny();
 }else if(!capabilities[action]||![capabilities[action],'inventory.receiving.view','documents.document.view'].every(p=>auth.permissions.includes(p)))deny();
 const child=await tx.receivingDelivery.findFirst({where:{id:childId,companyId:auth.companyId},select:{
   id:true,projectId:true,xpRootId:true,purchaseOrderId:true}});
 if(!child?.xpRootId||!child.purchaseOrderId)deny();
 const childScope=await access.scopeWhere(auth,tx);
 if(!await tx.project.findFirst({where:{AND:[childScope,{id:child.projectId,companyId:auth.companyId,isActive:true}]},select:{id:true}}))deny();
 const po=await tx.purchaseOrder.findFirst({where:{id:child.purchaseOrderId,companyId:auth.companyId},select:{
   id:true,scopeKind:true,projectId:true,poNumber:true}});
 if(!po||po.scopeKind!=='CONSOLIDATED'||po.projectId!==null)deny();
 // Request-key lock precedes all domain locks. Separate root-CHECK namespace;
 // no reuse of legacy single-Project receiving operation receipts.
 if(checkCommand)await lockKey(context,'xp-root-check:'+auth.companyId+':'+auth.userId+':'+command!.requestKey);
 await lockKey(context,'purchase-order:'+po.poNumber);
 await lockKey(context,'receipt-po:'+auth.companyId+':'+po.poNumber);
 const lockedPo=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.purchase_orders WHERE id=${po.id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE NOWAIT`;
 if(lockedPo.length!==1||lockedPo[0]?.id!==po.id)deny();
 const awards=await tx.purchaseOrderLine.findMany({where:{purchaseOrderId:po.id},select:{quotationAwardId:true,allocationProjectId:true,allocationCompanyId:true}});
 for(const award of ids(awards.map(a=>a.quotationAwardId)))await lockKey(context,'po-award:'+award);
 for(const award of ids(awards.map(a=>a.quotationAwardId)))await lockKey(context,'receipt-award:'+award);
 // Server-derived current allocation scope; child actors are still authorized
 // only for their own Project. Locks do not confer visibility or authority.
 if(awards.some(a=>a.allocationCompanyId!==auth.companyId||!a.allocationProjectId))deny();
 const lockedProjects=await lockXpReceivingProjects(context,awards.map(a=>a.allocationProjectId!));
 if(lockedProjects.length<2)deny();
 const lockedRoot=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.xp_delivery_roots WHERE id=${child.xpRootId}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE NOWAIT`;
 if(lockedRoot.length!==1||lockedRoot[0]?.id!==child.xpRootId)deny();
 const lockedChildren=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.receiving_deliveries WHERE xp_root_id=${child.xpRootId}::uuid AND company_id=${auth.companyId}::uuid AND status<>'VOID' ORDER BY id FOR UPDATE NOWAIT`;
 const root=await tx.xpDeliveryRoot.findFirst({where:{id:child.xpRootId,companyId:auth.companyId},include:{
   purchaseOrder:{select:{id:true,companyId:true,scopeKind:true,projectId:true,poNumber:true,revisionNo:true,supplierId:true,cancelledAt:true,
     approvalInstanceId:true,approvalInstance:{select:xpPoApprovalSelect},lines:{select:{id:true,allocationCompanyId:true,allocationProjectId:true,quotationAwardId:true,lineType:true,materialId:true,uomId:true,quantity:true,
       purchaseRequestLineId:true,rfqId:true,rfqLineId:true,supplierQuotationId:true,supplierQuotationLineId:true,
       purchaseRequestLine:{select:{materialId:true,lineType:true,uomId:true,purchaseRequest:{select:{companyId:true,projectId:true}}}},
       rfq:{select:{companyId:true,projectId:true}},
       rfqLine:{select:{rfqId:true,purchaseRequestLineId:true,uomId:true,lineType:true}},
       supplierQuotation:{select:{companyId:true,rfqId:true,supplierId:true}},
       supplierQuotationLine:{select:{supplierQuotationId:true,rfqLineId:true,uomId:true}},
       quotationAward:{select:{rfqId:true,rfqLineId:true,supplierQuotationId:true,supplierQuotationLineId:true,supplierId:true,uomId:true,quantity:true}},
       material:{select:{isActive:true,companyId:true}},uom:{select:{isActive:true,companyId:true}}}}}},
   supplier:{select:{isActive:true}},warehouse:{select:{isActive:true,projectId:true}},
   lines:true,children:{where:{status:{not:'VOID'}},include:{lines:true}},
   owners:{include:{evidence:true,document:{include:{links:{select:{entityType:true,entityId:true}}}}}},
 }});
 if(!root||!['HELD','CHECKED'].includes(root.status)||root.purchaseOrderId!==po.id||root.purchaseOrder.scopeKind!=='CONSOLIDATED'||
    root.purchaseOrder.projectId!==null||root.purchaseOrder.cancelledAt||!hasXpApprovedPo(root.purchaseOrder,auth.companyId)||
    root.purchaseOrder.supplierId!==root.supplierId||!root.supplier.isActive||!root.warehouse.isActive||
    !root.lines.length||!root.children.length||!same(lockedChildren.map(c=>c.id),root.children.map(c=>c.id)))deny();
 await assertXpRootCurrentOrder(tx,auth.companyId,po.poNumber,po.id);
 const projects=ids(root.purchaseOrder.lines.map(l=>{
   const source=l.purchaseRequestLine, award=l.quotationAward;
   if(l.allocationCompanyId!==auth.companyId||!l.allocationProjectId||
     source.purchaseRequest.companyId!==auth.companyId||source.purchaseRequest.projectId!==l.allocationProjectId||
     source.lineType!==l.lineType||source.materialId!==l.materialId||source.uomId!==l.uomId||
     l.rfq.companyId!==auth.companyId||l.rfq.projectId!==l.allocationProjectId||
     l.rfqLine.rfqId!==l.rfqId||l.rfqLine.purchaseRequestLineId!==l.purchaseRequestLineId||
     l.rfqLine.lineType!==l.lineType||l.rfqLine.uomId!==l.uomId||
     l.supplierQuotation.companyId!==auth.companyId||l.supplierQuotation.rfqId!==l.rfqId||l.supplierQuotation.supplierId!==root.supplierId||
     l.supplierQuotationLine.supplierQuotationId!==l.supplierQuotationId||l.supplierQuotationLine.rfqLineId!==l.rfqLineId||l.supplierQuotationLine.uomId!==l.uomId||
     award.rfqId!==l.rfqId||award.rfqLineId!==l.rfqLineId||award.supplierQuotationId!==l.supplierQuotationId||
     award.supplierQuotationLineId!==l.supplierQuotationLineId||award.supplierId!==root.supplierId||award.uomId!==l.uomId||
     !l.quantity.isFinite()||l.quantity.lte(0)||l.quantity.gt(award.quantity)||
     !l.uom.isActive||l.uom.companyId!==auth.companyId||
     (l.lineType==='MATERIAL'&&(!l.material?.isActive||l.material.companyId!==auth.companyId)))deny();
   return l.allocationProjectId;
 }));
 if(projects.length<2||!same(projects,lockedProjects)||!same(awards.map(a=>a.quotationAwardId),root.purchaseOrder.lines.map(l=>l.quotationAwardId)))deny();
 const makerIds=ids([root.createdByUserId,...root.children.map(c=>c.createdByUserId)]);
 let operationDigest:string|undefined;
 let replayId:string|undefined;
 if(checkCommand){
   if(makerIds.includes(auth.userId))deny();
   const scoped=await tx.project.findMany({where:{AND:[childScope,{companyId:auth.companyId,isActive:true,id:{in:projects}}]},select:{id:true}});
   if(!same(scoped.map(p=>p.id),projects))deny();
   operationDigest=xpRootCheckOperationDigest(auth,root.id,child.id,command!);
   const receipt=await tx.xpRootCheck.findFirst({where:{companyId:auth.companyId,checkerUserId:auth.userId,requestKey:command!.requestKey},select:{id:true,rootId:true,revisionId:true,rootVersion:true,operationDigest:true}});
   if(receipt){
     // Replays require current exact root and revision, same actor/key/body,
     // live all-Project authority and full existing proof validation below.
     if(receipt.rootId!==root.id||receipt.revisionId!==po.id||receipt.rootVersion!==root.version||root.version!==command!.expectedRootVersion+1||receipt.operationDigest!==operationDigest)deny();
     const origin=await tx.xpReceivingCheckOrigin.findFirst({where:{checkId:receipt.id,companyId:auth.companyId,checkerUserId:auth.userId,revisionId:po.id,originSessionId:auth.sessionId},select:{checkId:true}});
     if(origin?.checkId!==receipt.id)deny();
     issuing=false;replayId=receipt.id;
   }
 }
 if(root.status!==(issuing?'HELD':'CHECKED'))deny();
 if(issuing&&(!command||root.version!==command.expectedRootVersion||!validVersion(root.version)))deny();
 const nextRootVersion=issuing?root.version+1:root.version;
 const existingCheck=await tx.xpRootCheck.findFirst({where:{companyId:auth.companyId,rootId:root.id,revisionId:po.id,rootVersion:root.version}});
 if(issuing){
   if(existingCheck||await tx.goodsReceipt.count({where:{companyId:auth.companyId,deliveryId:{in:root.children.map(c=>c.id)}}}))deny();
 }else if(!existingCheck||(checkCommand&&(existingCheck.id!==replayId||existingCheck.checkerUserId!==auth.userId)))deny();
 const check=existingCheck??{id:randomUUID(),checkerUserId:auth.userId,checkedAt:new Date()};
 const checkedAt=check.checkedAt;
 if(!checkedAt||makerIds.includes(check.checkerUserId))deny();
 if(!issuing)await assertXpRootCheckerCurrent(context,access,{checkId:check.id,revisionId:po.id,projectIds:projects,makerUserIds:makerIds});

 const rootLines=new Map(root.lines.map(l=>[l.id,l]));
 const orderLines=new Map(root.purchaseOrder.lines.map(l=>[l.id,l]));
 const sums=new Map<string,{observed:Prisma.Decimal;good:Prisma.Decimal}>();
 const used=new Set<string>();
 const childTuples:unknown[]=[];
 const bindings:{childId:string;childVersion:number;projectId:string;lineSetDigest:string}[]=[];
 const activeChildren=ordered(root.children);
 if(!activeChildren.some(c=>c.id===child.id)||new Set(activeChildren.map(c=>c.projectId)).size!==activeChildren.length)deny();
 for(const c of activeChildren){
   if((issuing?(c.status!=='HELD'||c.checkedByUserId!==null||c.checkedAt!==null||!validVersion(c.version)):
      (c.status!=='CHECKED'||c.checkedByUserId!==check.checkerUserId||!c.checkedAt||c.checkedAt.getTime()!==checkedAt.getTime()))||c.companyId!==auth.companyId||
     c.xpRootId!==root.id||c.purchaseOrderId!==po.id||c.supplierId!==root.supplierId||c.warehouseId!==root.warehouseId||
     c.receivedAt.getTime()!==root.receivedAt.getTime()||c.poLinkDueAt.getTime()!==root.poLinkDueAt.getTime()||
     !projects.includes(c.projectId)||(root.warehouse.projectId!==null&&root.warehouse.projectId!==c.projectId)||!c.lines.length)deny();
   if(!await tx.receivingProjectPolicy.findFirst({where:{companyId:auth.companyId,projectId:c.projectId},select:{projectId:true}}))deny();
   const lineTuples=ordered(c.lines).map(l=>{
     const physical=l.xpRootLineId?rootLines.get(l.xpRootLineId):undefined;
     const source=l.purchaseOrderLineId?orderLines.get(l.purchaseOrderLineId):undefined;
     if(l.xpRootId!==root.id||!physical||!source||source.allocationProjectId!==c.projectId||
       source.lineType!=='MATERIAL'||source.materialId!==l.materialId||physical.materialId!==l.materialId||
       source.uomId!==l.uomId||physical.uomId!==l.uomId||used.has(source.id)||
       l.observedQuantity.lte(0)||l.goodQuantity.gt(l.observedQuantity)||l.goodQuantity.gt(source.quantity))deny();
     used.add(source.id);
     const sum=sums.get(physical.id)??{observed:new Prisma.Decimal(0),good:new Prisma.Decimal(0)};
     sums.set(physical.id,{observed:sum.observed.plus(l.observedQuantity),good:sum.good.plus(l.goodQuantity)});
     return [l.id,physical.id,source.id,l.lineNo,l.materialId,l.uomId,qty(l.observedQuantity),qty(l.goodQuantity),l.condition,l.note];
   });
   const lineDigest=xpRootDigest('child-lines',lineTuples);
   if(issuing){
     bindings.push({childId:c.id,childVersion:c.version+1,projectId:c.projectId,lineSetDigest:lineDigest});
   }else{
     const binding=await tx.xpChildVerifiedBinding.findFirst({where:{companyId:auth.companyId,rootId:root.id,rootCheckId:check.id,
       childId:c.id,childVersion:c.version,projectId:c.projectId},select:{lineSetDigest:true}});
     if(binding?.lineSetDigest!==lineDigest)deny();
   }
   childTuples.push([c.id,c.projectId,issuing?c.version+1:c.version,c.createdByUserId,check.checkerUserId,checkedAt.toISOString(),c.qualityRequired,lineDigest]);
 }
 const physicalTuples=ordered(root.lines).map(l=>{
   const sum=sums.get(l.id);
   if(!sum||!sum.observed.eq(l.observedQuantity)||!sum.good.eq(l.goodQuantity)||l.observedQuantity.lte(0)||l.goodQuantity.gt(l.observedQuantity))deny();
   return [l.id,l.physicalLineNo,l.materialId,l.uomId,qty(l.observedQuantity),qty(l.goodQuantity)];
 });
 const allocationTuples=ordered(root.purchaseOrder.lines).map(l=>[l.id,l.allocationCompanyId,l.allocationProjectId,l.quotationAwardId,l.purchaseRequestLineId,l.rfqId,l.rfqLineId,l.supplierQuotationId,l.supplierQuotationLineId,l.lineType,l.materialId,l.uomId,qty(l.quantity)]);
 const facts=xpRootDigest('facts',[[root.id,root.companyId,po.id,nextRootVersion,root.captureDigest,root.supplierId,root.warehouseId,
   root.receivedAt.toISOString(),root.poLinkDueAt.toISOString(),root.createdByUserId,root.receiverName,root.externalReference],
   allocationTuples,physicalTuples,childTuples]);
 if(!issuing&&facts!==existingCheck?.factsDigest)deny();

 // Evidence ownership must be exclusive, not a generic PROJECT or child
 // alias. Superseded evidence remains immutable history; only current bytes
 // qualify for this check. Never return the document or its checksum.
 const evidence=root.owners.flatMap(owner=>owner.evidence.map(e=>({e,owner})));
 const superseded=new Set(evidence.flatMap(({e})=>e.supersedesId?[e.supersedesId]:[]));
 const active=evidence.filter(({e})=>!superseded.has(e.id)).sort((a,b)=>a.e.id<b.e.id?-1:a.e.id>b.e.id?1:0);
 // Lock document rows in deterministic order before checking their bytes.
 for(const id of ids(root.owners.map(o=>o.documentId))){
   const rows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.documents WHERE id=${id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE NOWAIT`;
   if(rows.length!==1||rows[0]?.id!==id)deny();
 }
 const purposes=new Set<string>();const evidenceTuples:unknown[]=[];
 for(const owner of root.owners){
   if(!owner.evidence.length||owner.document.links.length!==1||owner.document.links[0]?.entityType!=='XP_DELIVERY_ROOT'||
     owner.document.links[0]?.entityId!==root.id)deny();
 }
 for(const {e,owner} of active){
   const d=owner.document;
   if(!d.isActive||d.companyId!==auth.companyId||d.storageProvider!=='LOCAL'||!['application/pdf','image/png','image/jpeg'].includes(d.mimeType)||d.checksum!==e.checksum||
      !/^[0-9a-f]{64}$/.test(e.checksum))deny();
   let bytes:Buffer;
   try{bytes=await storage.read(d.storageKey);}catch{deny();}
   if(bytes.length!==d.fileSizeBytes||createHash('sha256').update(bytes).digest('hex')!==e.checksum)deny();
   if(e.purpose!=='RECEIVER_SIGNATURE'||e.signatureConfirmed)purposes.add(e.purpose);
   evidenceTuples.push([e.id,e.documentId,e.purpose,e.checksum,e.signatureConfirmed,e.recordedByUserId,
     e.recordedAt.toISOString(),e.supersedesId,d.storageProvider,d.storageKey,d.fileSizeBytes]);
 }
 if(!['DELIVERY_NOTE','RECEIVER_SIGNATURE','CONDITION_PHOTO',...(activeChildren.some(c=>c.qualityRequired)?['QUALITY_RESULT']:[])].every(p=>purposes.has(p)))deny();
 const evidenceDigest=xpRootDigest('evidence',evidenceTuples);
 if(!issuing){
   if(evidenceDigest!==existingCheck?.evidenceDigest)deny();
   return;
 }
 // All canonical facts and actual bytes are verified before any state/proof write.
 // Root and each child are locked above. Conditional writes also reject any
 // unexpected state/version mismatch; no transition on partial success.
 const updatedRoot=await tx.xpDeliveryRoot.updateMany({where:{id:root.id,companyId:auth.companyId,status:'HELD',version:root.version},data:{status:'CHECKED',version:nextRootVersion}});
 if(updatedRoot.count!==1)deny();
 for(const c of activeChildren){
   const updated=await tx.receivingDelivery.updateMany({where:{id:c.id,companyId:auth.companyId,xpRootId:root.id,status:'HELD',version:c.version,checkedByUserId:null,checkedAt:null},
     data:{status:'CHECKED',version:c.version+1,checkedByUserId:auth.userId,checkedAt,checkNote:command!.reason}});
   if(updated.count!==1)deny();
 }
 // Origin records the effective fenced request, not caller-supplied roles,
 // Projects, session or a fabricated check ID. FK order: check -> origin -> bindings.
 await tx.xpRootCheck.create({data:{id:check.id,companyId:auth.companyId,rootId:root.id,revisionId:po.id,
   rootVersion:nextRootVersion,checkerUserId:auth.userId,checkedAt,factsDigest:facts,evidenceDigest,requestKey:command!.requestKey,operationDigest:operationDigest!}});
 if(originWriter){
   await originWriter(context,{rootId:root.id,revisionId:po.id,checkId:check.id,requestKey:command!.requestKey,
     rootVersion:nextRootVersion,factsDigest:facts,evidenceDigest,operationDigest:operationDigest!,projectIds:projects,evidenceTuples});
 }else{
   // Existing held owner-fixture path only. The ordinary runtime still cannot
   // execute this helper; never grant it as an alternative to the signed path.
   await tx.$executeRaw`SELECT public.xp_check_origin_record(${auth.companyId}::uuid,${auth.userId}::uuid,${auth.sessionId}::uuid,
     ${check.id}::uuid,${po.id}::uuid,${ids(auth.roleCodes)}::text[],${ids(auth.permissions)}::text[],${projects}::uuid[])`;
 }
 const created=await tx.xpChildVerifiedBinding.createMany({data:bindings.map(binding=>({...binding,companyId:auth.companyId,rootId:root.id,rootCheckId:check.id}))});
 if(created.count!==bindings.length)deny();
 // Preserve per-child event continuity using the canonical receiving snapshot;
 // the separate immutable binding stores root/child proof identity. Root event
 // projection remains gated; nothing is returned to a child actor.
 for(const c of activeChildren){
   const proof=await tx.$queryRaw<{facts:Prisma.InputJsonValue}[]>`SELECT public.erp_receiving_snapshot(${c.id}::uuid) AS facts`;
   if(proof.length!==1||!proof[0]?.facts)deny();
   await tx.receivingDeliveryEvent.create({data:{companyId:auth.companyId,deliveryId:c.id,actorUserId:auth.userId,version:c.version+1,action:'CHECK',note:command!.reason,facts:proof[0].facts}});
 }
 await tx.auditLog.create({data:{companyId:auth.companyId,entityType:'XP_DELIVERY_ROOT',entityId:root.id,action:'CHECK',actorUserId:auth.userId,
   newValues:{rootVersion:nextRootVersion,checkId:check.id,childCount:bindings.length}}});
}
