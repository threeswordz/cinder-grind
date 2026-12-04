import {createHash,randomUUID} from 'node:crypto';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {PrismaService} from '../prisma/prisma.service';
import {AuthenticatedUserContext} from '../auth/auth.types';
import {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {bindXpPoFamily} from '../procurement/xp-po-lifecycle';
import {receivingConditions,receivingQuantity,receivingDue,receivingVersion} from './receiving-contract';
import {inventoryUuid} from './inventory-validation';
import {lockXpReceivingProjects} from './xp-receiving-locks';
import {matchesXpRootCapture} from './xp-root-capture-readback';

function deny():never{throw new ForbiddenException({code:'XP_ROOT_CAPTURE_DENIED',detail:'Current authority or receiving source does not permit capture.'});}
function conflict(code:string):never{throw new ConflictException({code});}
function object(v:unknown,keys:string[]){
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))deny();
 return v as Record<string,unknown>;
}
function str(v:unknown,max:number){if(typeof v!=='string'||!v.trim()||v.length>max)deny();return v.trim();}
function array(v:unknown){if(!Array.isArray(v)||!v.length||v.length>100)deny();return v as unknown[];}
function units(v:string){return BigInt(v.replace('.',''));}

export function normalizeXpRootCapture(value:unknown){
 const r=object(value,['requestKey','orderId','warehouseId','receivedAt','receiverName','reason','externalReference','physicalLines','allocations','supersedesId','expectedRootVersion']);
 const supersedesId=r.supersedesId==null?null:inventoryUuid(r.supersedesId,'supersedesId');
 if((supersedesId===null)!==(r.expectedRootVersion===undefined))deny();
 const expectedRootVersion=supersedesId?receivingVersion(r.expectedRootVersion):null;
 const receivedAt=str(r.receivedAt,30);
 if(!Number.isFinite(Date.parse(receivedAt))||new Date(receivedAt).toISOString()!==receivedAt)deny();
 const physicalLines=array(r.physicalLines).map((value,i)=>{
  const l=object(value,['materialId','uomId','observedQuantity','goodQuantity']);
  const observedQuantity=receivingQuantity(l.observedQuantity),goodQuantity=receivingQuantity(l.goodQuantity,true);
  if(units(goodQuantity)>units(observedQuantity))deny();
  return {physicalLineNo:i+1,materialId:inventoryUuid(l.materialId,'materialId'),uomId:inventoryUuid(l.uomId,'uomId'),observedQuantity,goodQuantity};
 });
 const allocations=array(r.allocations).map(value=>{
  const l=object(value,['physicalLineNo','purchaseOrderLineId','observedQuantity','goodQuantity','condition','note','qualityRequired']);
  if(typeof l.physicalLineNo!=='number'||!Number.isInteger(l.physicalLineNo)||!physicalLines[l.physicalLineNo-1]||
   !receivingConditions.includes(l.condition as typeof receivingConditions[number])||typeof l.qualityRequired!=='boolean')deny();
  const observedQuantity=receivingQuantity(l.observedQuantity),goodQuantity=receivingQuantity(l.goodQuantity,true);
  if(units(goodQuantity)>units(observedQuantity)||(l.condition==='NORMAL'&&goodQuantity!==observedQuantity))deny();
  return {physicalLineNo:l.physicalLineNo,purchaseOrderLineId:inventoryUuid(l.purchaseOrderLineId,'purchaseOrderLineId'),
   observedQuantity,goodQuantity,condition:l.condition as string,note:str(l.note,2000),qualityRequired:l.qualityRequired};
 }).sort((a,b)=>a.purchaseOrderLineId.localeCompare(b.purchaseOrderLineId));
 if(new Set(allocations.map(a=>a.purchaseOrderLineId)).size!==allocations.length)deny();
 for(const p of physicalLines){
  const parts=allocations.filter(a=>a.physicalLineNo===p.physicalLineNo);
  if(parts.reduce((n,a)=>n+units(a.observedQuantity),0n)!==units(p.observedQuantity)||
   parts.reduce((n,a)=>n+units(a.goodQuantity),0n)!==units(p.goodQuantity))conflict('XP_ROOT_PHYSICAL_QUANTITY_MISMATCH');
 }
 return {requestKey:inventoryUuid(r.requestKey,'requestKey'),orderId:inventoryUuid(r.orderId,'orderId'),
  warehouseId:inventoryUuid(r.warehouseId,'warehouseId'),receivedAt,receiverName:str(r.receiverName,200),
  reason:str(r.reason,10000),externalReference:r.externalReference==null?null:str(r.externalReference,200),
  physicalLines,allocations,...(supersedesId?{supersedesId,expectedRootVersion}: {})};
}

// Internal linked-PO capture only. No pre-PO upload, evidence alias, GR,
// stock movement, or HTTP registration. Existing database stage holds remain.
export async function captureXpDeliveryRoot(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,value:unknown){
 const input=normalizeXpRootCapture(value);
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  if(!['inventory.receiving.view','inventory.receiving.capture','inventory.receiving.link_po','inventory.receipt.view'].every(p=>auth.permissions.includes(p)))deny();
  const digest=createHash('sha256').update(JSON.stringify(['XP_ROOT_CAPTURE_V1',auth.companyId,auth.userId,auth.sessionId,input])).digest('hex');
  const key='xp-root-capture:'+auth.companyId+':'+auth.userId+':'+input.requestKey;
  const locked=await tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(${key})) AS acquired`;
  if(locked.length!==1||!locked[0]?.acquired)conflict('XP_ROOT_RETRY');
  const bound=await bindXpPoFamily(context,access,input.orderId);
  const po=bound.order;
  await lockXpReceivingProjects(context,bound.projectIds);
  if(input.supersedesId&&!auth.permissions.includes('inventory.receiving.edit'))deny();
  const prior=await tx.xpDeliveryRoot.findFirst({where:{companyId:auth.companyId,createdByUserId:auth.userId,captureRequestKey:input.requestKey},
   select:{id:true,purchaseOrderId:true,captureSessionId:true,captureDigest:true}});
  if(prior){
   if(prior.purchaseOrderId!==po.id||prior.captureSessionId!==auth.sessionId||prior.captureDigest!==digest)deny();
   return {id:prior.id};
  }
  if(po.cancelledAt||po.approvalInstance?.approvalState!=='APPROVED'||po.currencyCode!=='THB'||
   bound.family.some(r=>r.revisionNo>po.revisionNo&&r.approvalInstance?.approvalState==='APPROVED'))deny();
  if(!await tx.supplier.findFirst({where:{id:po.supplierId,companyId:auth.companyId,isActive:true},select:{id:true}}))deny();
  const receivedAt=new Date(input.receivedAt),now=new Date();
  let predecessor:Awaited<ReturnType<typeof tx.xpDeliveryRoot.findFirst>>=null;
  if(input.supersedesId){
   const locks=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.xp_delivery_roots WHERE id=${input.supersedesId}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE NOWAIT`;
   if(locks.length!==1||locks[0]?.id!==input.supersedesId)deny();
   predecessor=await tx.xpDeliveryRoot.findFirst({where:{id:input.supersedesId,companyId:auth.companyId,createdByUserId:auth.userId}});
   if(!predecessor||predecessor.status!=='VOID'||predecessor.version!==input.expectedRootVersion||
    predecessor.purchaseOrderId!==po.id||predecessor.supplierId!==po.supplierId||predecessor.warehouseId!==input.warehouseId||
    predecessor.receivedAt.getTime()!==receivedAt.getTime()||predecessor.poLinkDueAt.getTime()!==receivingDue(receivedAt).getTime()||
    predecessor.externalReference!==input.externalReference||await tx.xpDeliveryRoot.count({where:{supersedesId:predecessor.id}}))deny();
   const children=await tx.receivingDelivery.findMany({where:{xpRootId:predecessor.id,companyId:auth.companyId},select:{id:true,status:true,createdByUserId:true,projectId:true}});
   if(!children.length||children.some(c=>c.status!=='VOID'||c.createdByUserId!==auth.userId||!bound.projectIds.includes(c.projectId))||
    await tx.goodsReceipt.count({where:{deliveryId:{in:children.map(c=>c.id)}}}))deny();
  }
  if(receivedAt>now)deny();
  const warehouse=await tx.warehouse.findFirst({where:{id:input.warehouseId,companyId:auth.companyId,isActive:true},select:{id:true,projectId:true}});
  if(!warehouse)deny();
  const byProject=new Map<string,Array<{allocation:typeof input.allocations[number];source:typeof po.lines[number]}>>();
  for(const allocation of input.allocations){
   const source=po.lines.find(l=>l.id===allocation.purchaseOrderLineId);
   const physical=input.physicalLines[allocation.physicalLineNo-1]!;
   if(!source||source.allocationCompanyId!==auth.companyId||!source.allocationProjectId||
    source.lineType!=='MATERIAL'||source.materialId!==physical.materialId||source.uomId!==physical.uomId||
    !bound.projectIds.includes(source.allocationProjectId)||new Prisma.Decimal(allocation.goodQuantity).gt(source.quantity)||
    (warehouse.projectId!==null&&warehouse.projectId!==source.allocationProjectId))deny();
   const group=byProject.get(source.allocationProjectId)??[];
   group.push({allocation,source});byProject.set(source.allocationProjectId,group);
  }
  for(const projectId of [...byProject.keys()].sort()){
   if(!await tx.receivingProjectPolicy.findFirst({where:{companyId:auth.companyId,projectId},select:{projectId:true}}))deny();
  }
  for(const p of input.physicalLines){
   if(!await tx.material.findFirst({where:{id:p.materialId,companyId:auth.companyId,isActive:true},select:{id:true}})||
    !await tx.unitOfMeasure.findFirst({where:{id:p.uomId,companyId:auth.companyId,isActive:true},select:{id:true}}))deny();
  }
  const rootId=randomUUID(),due=receivingDue(receivedAt);
  const physicalRows=input.physicalLines.map(p=>({...p,id:randomUUID(),companyId:auth.companyId,rootId}));
  const rootData={id:rootId,companyId:auth.companyId,purchaseOrderId:po.id,supplierId:po.supplierId,
   warehouseId:warehouse.id,receivedAt,poLinkDueAt:due,receiverName:input.receiverName,externalReference:input.externalReference,
   createdByUserId:auth.userId,captureDigest:digest,captureRequestKey:input.requestKey,captureSessionId:auth.sessionId,supersedesId:predecessor?.id??null};
  await tx.xpDeliveryRoot.create({data:rootData});
  if((await tx.xpDeliveryRootLine.createMany({data:physicalRows})).count!==physicalRows.length)deny();
  const expectedChildren:Parameters<typeof matchesXpRootCapture>[0]['children'][number][]=[];
  for(const projectId of [...byProject.keys()].sort()){
   const group=byProject.get(projectId)!,childId=randomUUID();
   // Child note/quality is explicit; all logical quantities come from the
   // immutable physical allocation and exact source PO line above.
   const childData={id:childId,companyId:auth.companyId,projectId,warehouseId:warehouse.id,
    supplierId:po.supplierId,createdByUserId:auth.userId,receivedAt,poLinkDueAt:due,receiverName:input.receiverName,
    reason:input.reason,qualityRequired:group.some(p=>p.allocation.qualityRequired),purchaseOrderId:po.id,linkedAt:now,xpRootId:rootId};
   await tx.receivingDelivery.create({data:childData});
   const lines=group.map(({allocation:a,source},i)=>({deliveryId:childId,lineNo:i+1,materialId:source.materialId!,uomId:source.uomId,
    observedQuantity:a.observedQuantity,goodQuantity:a.goodQuantity,condition:a.condition,note:a.note,purchaseOrderLineId:source.id,
    xpRootId:rootId,xpRootLineId:physicalRows[a.physicalLineNo-1]!.id}));
   expectedChildren.push({...childData,lines});
   if((await tx.receivingDeliveryLine.createMany({data:lines})).count!==lines.length)deny();
   const snapshot=await tx.$queryRaw<{facts:Prisma.InputJsonValue}[]>`SELECT public.erp_receiving_snapshot(${childId}::uuid) AS facts`;
   if(snapshot.length!==1||!snapshot[0]?.facts)deny();
   await tx.receivingDeliveryEvent.create({data:{companyId:auth.companyId,deliveryId:childId,actorUserId:auth.userId,version:1,
    action:'CAPTURE',note:input.reason,facts:snapshot[0].facts}});
  }
  const observed=await tx.xpDeliveryRoot.findFirst({where:{id:rootId,companyId:auth.companyId},include:{lines:true,children:{include:{lines:true}}}});
  if(!matchesXpRootCapture({...rootData,lines:physicalRows,children:expectedChildren},observed))deny();
  await tx.auditLog.create({data:{companyId:auth.companyId,actorUserId:auth.userId,entityType:'XP_DELIVERY_ROOT',entityId:rootId,
   action:'CAPTURE',newValues:{purchaseOrderId:po.id,rootVersion:1,childCount:byProject.size,physicalLineCount:physicalRows.length,...(predecessor?{supersedesId:predecessor.id,previousRootVersion:predecessor.version}:{})}}});
  return {id:rootId};
 });
}
