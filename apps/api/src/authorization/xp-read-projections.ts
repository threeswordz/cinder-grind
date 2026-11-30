import {ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {PrismaService} from '../prisma/prisma.service';
import {AuthenticatedUserContext} from '../auth/auth.types';
import {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from './xp-authority-transaction';
import {resolveXpAffectedRevisionScope} from './xp-allocation-source';
import {bindXpPoFamily} from '../procurement/xp-po-lifecycle';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function deny():never{throw new ForbiddenException({code:'XP_READ_DENIED',detail:'Current authority does not permit this operation.'});}
function validateId(id:string){if(typeof id!=='string'||!uuid.test(id))deny();}
const childShape=Prisma.validator<Prisma.ReceivingDeliverySelect>()({
 id:true,companyId:true,projectId:true,warehouseId:true,receivedAt:true,poLinkDueAt:true,status:true,version:true,
 qualityRequired:true,xpRootId:true,purchaseOrderId:true,
 purchaseOrder:{select:{id:true,companyId:true,scopeKind:true,projectId:true}},
 xpRoot:{select:{id:true,companyId:true,purchaseOrderId:true,warehouseId:true}},
 lines:{orderBy:{lineNo:'asc'},select:{id:true,lineNo:true,materialId:true,uomId:true,observedQuantity:true,goodQuantity:true,condition:true,
  xpRootId:true,xpRootLineId:true,xpRootLine:{select:{rootId:true,companyId:true,materialId:true,uomId:true}},
  purchaseOrderLine:{select:{purchaseOrderId:true,allocationCompanyId:true,allocationProjectId:true,materialId:true,uomId:true,description:true,uomCodeSnapshot:true}}}},
});
type Child=Prisma.ReceivingDeliveryGetPayload<{select:typeof childShape}>;

// Explicit DTO allowlist. Never spread a database row or return arbitrary notes,
// supplier references, full PO number, raw proof IDs or aggregate metadata.
export function projectXpChild(child:Child){
 if(!child.xpRootId||!child.purchaseOrderId||!child.xpRoot||child.xpRoot.id!==child.xpRootId||
  child.xpRoot.companyId!==child.companyId||child.xpRoot.purchaseOrderId!==child.purchaseOrderId||
  child.xpRoot.warehouseId!==child.warehouseId||child.purchaseOrder?.id!==child.purchaseOrderId||
  child.purchaseOrder.companyId!==child.companyId||child.purchaseOrder.scopeKind!=='CONSOLIDATED'||
  child.purchaseOrder.projectId!==null||!child.lines.length)deny();
 const lines=child.lines.map(line=>{
  const source=line.purchaseOrderLine,physical=line.xpRootLine;
  if(!source||!physical||!line.xpRootLineId||line.xpRootId!==child.xpRootId||
   physical.rootId!==child.xpRootId||physical.companyId!==child.companyId||
   physical.materialId!==line.materialId||physical.uomId!==line.uomId||
   source.purchaseOrderId!==child.purchaseOrderId||source.allocationCompanyId!==child.companyId||
   source.allocationProjectId!==child.projectId||source.materialId!==line.materialId||source.uomId!==line.uomId)deny();
  return {id:line.id,lineNo:line.lineNo,materialId:line.materialId,uomId:line.uomId,
   description:source.description,uomCode:source.uomCodeSnapshot,
   observedQuantity:line.observedQuantity.toFixed(4),goodQuantity:line.goodQuantity.toFixed(4),condition:line.condition};
 });
 return {id:child.id,projectId:child.projectId,warehouseId:child.warehouseId,
  receivedAt:child.receivedAt.toISOString(),poLinkDueAt:child.poLinkDueAt.toISOString(),
  status:child.status,version:child.version,qualityRequired:child.qualityRequired,lines};
}

export async function readXpChild(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,childId:string){
 validateId(childId);
 return withXpAuthorityRead(prisma,request,async({tx,auth})=>{
  if(!auth.permissions.includes('inventory.receiving.view')||!auth.permissions.includes('inventory.receipt.view'))deny();
  const scope=await access.scopeWhere(auth,tx);
  const anchor=await tx.receivingDelivery.findFirst({where:{id:childId,companyId:auth.companyId,xpRootId:{not:null},
   project:{is:{AND:[scope,{companyId:auth.companyId,isActive:true}]}}},select:{id:true,projectId:true}});
  if(!anchor)deny();
  const child=await tx.receivingDelivery.findFirst({where:{id:anchor.id,companyId:auth.companyId,projectId:anchor.projectId,xpRootId:{not:null}},select:childShape});
  if(!child)deny();
  return projectXpChild(child);
 });
}

const orderShape=Prisma.validator<Prisma.PurchaseOrderSelect>()({
 id:true,poNumber:true,displayNumber:true,scopeKind:true,projectId:true,currencyCode:true,supplierId:true,
 revisionNo:true,previousRevisionId:true,updatedAt:true,cancelledAt:true,submittedAt:true,remarks:true,
 deliveryLocation:true,deliveryContact:true,deliveryTerms:true,paymentTerms:true,creditTerms:true,
 discountAmount:true,freightAmount:true,additionalChargeAmount:true,vatRatePercent:true,
 approvalInstance:{select:{approvalState:true}},lines:{orderBy:{lineNo:'asc'},select:{
  id:true,lineNo:true,allocationProjectId:true,allocationCompanyId:true,lineType:true,description:true,materialId:true,
  materialCodeSnapshot:true,quantity:true,uomId:true,uomCodeSnapshot:true,unitPrice:true,amount:true,wbsId:true,costCodeId:true,remarks:true,
 }},
});
export async function readXpPo(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,orderId:string){
 validateId(orderId);
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  if(!auth.permissions.includes('procurement.po.view'))deny();
  const anchor=await tx.purchaseOrder.findFirst({where:{id:orderId,companyId:auth.companyId,scopeKind:'CONSOLIDATED',projectId:null},
   select:{id:true,poNumber:true}});
  if(!anchor)deny();
  const family=await tx.purchaseOrder.findMany({where:{companyId:auth.companyId,poNumber:anchor.poNumber},
   orderBy:{revisionNo:'asc'},select:{id:true,scopeKind:true,projectId:true,revisionNo:true,previousRevisionId:true}});
  if(!family.length||family.some((r,i)=>r.scopeKind!=='CONSOLIDATED'||r.projectId!==null||r.revisionNo!==i||
   r.previousRevisionId!==(i===0?null:family[i-1]!.id)))deny();
  // Full family union required before loading commercial content. No partial PO DTO.
  const projects=await resolveXpAffectedRevisionScope(context,access,anchor.id,family.map(r=>r.id));
  const order=await tx.purchaseOrder.findFirst({where:{id:anchor.id,companyId:auth.companyId,scopeKind:'CONSOLIDATED',projectId:null},select:orderShape});
  if(!order||order.currencyCode!=='THB'||!order.lines.length||order.lines.some(l=>l.allocationCompanyId!==auth.companyId||
   !l.allocationProjectId||!projects.includes(l.allocationProjectId)))deny();
  return {id:order.id,poNumber:order.poNumber,displayNumber:order.displayNumber,revisionNo:order.revisionNo,
   currencyCode:order.currencyCode,supplierId:order.supplierId,updatedAt:order.updatedAt.toISOString(),
   cancelledAt:order.cancelledAt?.toISOString()??null,submittedAt:order.submittedAt?.toISOString()??null,
   approvalState:order.approvalInstance?.approvalState??null,remarks:order.remarks,
   deliveryLocation:order.deliveryLocation,deliveryContact:order.deliveryContact,deliveryTerms:order.deliveryTerms,
   paymentTerms:order.paymentTerms,creditTerms:order.creditTerms,discountAmount:order.discountAmount?.toFixed(2)??null,
   freightAmount:order.freightAmount?.toFixed(2)??null,additionalChargeAmount:order.additionalChargeAmount?.toFixed(2)??null,
   vatRatePercent:order.vatRatePercent?.toFixed(2)??null,
   lines:order.lines.map(l=>({id:l.id,lineNo:l.lineNo,projectId:l.allocationProjectId,lineType:l.lineType,description:l.description,
    materialId:l.materialId,materialCode:l.materialCodeSnapshot,quantity:l.quantity.toFixed(4),uomId:l.uomId,uomCode:l.uomCodeSnapshot,
    unitPrice:l.unitPrice.toFixed(4),amount:l.amount.toFixed(8),wbsId:l.wbsId,costCodeId:l.costCodeId,remarks:l.remarks}))};
 });
}
// Held read adapters: no controller registration or new runtime ACL.

export async function readXpRoot(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,rootId:string){
 validateId(rootId);
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  if(!['inventory.receiving.view','inventory.receipt.view','documents.document.view'].every(p=>auth.permissions.includes(p)))deny();
  const anchor=await tx.xpDeliveryRoot.findFirst({where:{id:rootId,companyId:auth.companyId},select:{id:true,createdByUserId:true,purchaseOrderId:true}});
  if(!anchor)deny();
  const maker=anchor.createdByUserId===auth.userId&&auth.permissions.includes('inventory.receiving.capture');
  const checker=auth.roleCodes.includes('PROCUREMENT_OFFICER')&&auth.permissions.includes('inventory.receiving.check');
  if(!maker&&!checker)deny();
  const family=await bindXpPoFamily(context,access,anchor.purchaseOrderId);
  const root=await tx.xpDeliveryRoot.findFirst({where:{id:anchor.id,companyId:auth.companyId,purchaseOrderId:family.order.id},
   select:{id:true,purchaseOrderId:true,warehouseId:true,version:true,status:true,receivedAt:true,receiverName:true,externalReference:true,
    children:{orderBy:{id:'asc'},select:childShape},owners:{select:{evidence:{select:{id:true,purpose:true,signatureConfirmed:true,recordedAt:true,supersedesId:true}},
    document:{select:{isActive:true}}}}}});
  if(!root||!root.children.length||root.children.some(c=>!family.projectIds.includes(c.projectId)))deny();
  const children=root.children.map(projectXpChild);
  const evidence=root.owners.flatMap(o=>o.evidence.map(e=>({...e,active:o.document.isActive})));
  const superseded=new Set(evidence.flatMap(e=>e.supersedesId?[e.supersedesId]:[]));
  return {id:root.id,orderId:root.purchaseOrderId,warehouseId:root.warehouseId,version:root.version,status:root.status,
   receivedAt:root.receivedAt.toISOString(),receiverName:root.receiverName,externalReference:root.externalReference,
   children,evidence:evidence.map(e=>({id:e.id,purpose:e.purpose,signatureConfirmed:e.signatureConfirmed,recordedAt:e.recordedAt.toISOString(),
    active:e.active&&!superseded.has(e.id),supersedesId:e.supersedesId}))};
 });
}

export async function readXpDispatch(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,orderId:string){
 validateId(orderId);
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  if(!auth.permissions.includes('procurement.po.view'))deny();
  const family=await bindXpPoFamily(context,access,orderId);
  const projects=[...new Set(family.order.lines.map(l=>l.allocationProjectId))].sort();
  const rows=await tx.xpPoDispatchEvent.findMany({where:{companyId:auth.companyId,purchaseOrderId:orderId},
   orderBy:[{recordedAt:'asc'},{id:'asc'}],select:{id:true,projectIds:true,kind:true,channel:true,recipient:true,evidenceReference:true,pdfFileName:true,acknowledgesEventId:true,recordedAt:true}});
  if(rows.some(r=>JSON.stringify(r.projectIds)!==JSON.stringify(projects)))deny();
  return rows.map(r=>({id:r.id,kind:r.kind,channel:r.channel,recipient:r.recipient,evidenceReference:r.evidenceReference,
   pdfFileName:r.pdfFileName,acknowledgesEventId:r.acknowledgesEventId,recordedAt:r.recordedAt.toISOString()}));
 });
}
