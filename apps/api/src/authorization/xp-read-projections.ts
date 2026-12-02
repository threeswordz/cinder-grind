import {ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {PrismaService} from '../prisma/prisma.service';
import {AuthenticatedUserContext} from '../auth/auth.types';
import {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead,XpAuthorityReadTransaction} from './xp-authority-transaction';
import {resolveXpAffectedRevisionScope} from './xp-allocation-source';
import {bindXpPoFamily} from '../procurement/xp-po-lifecycle';
import {readXpDispatchEvidenceInFence} from '../procurement/xp-po-dispatch';
import {receivingDeadline} from '../inventory/receiving-contract';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function deny():never{throw new ForbiddenException({code:'XP_READ_DENIED',detail:'Current authority does not permit this operation.'});}
function validateId(id:string){if(typeof id!=='string'||!uuid.test(id))deny();}

export function currentApprovedXpOrderId(family:readonly {
 id:string;cancelledAt:Date|null;approvalInstance:{approvalState:string}|null;
}[]){
 // The callers validate ascending revision order. Cancellation of the latest
 // approved revision closes the commitment without reviving an earlier revision.
 const approved=family.filter(row=>row.approvalInstance?.approvalState==='APPROVED').at(-1);
 return approved&&approved.cancelledAt===null?approved.id:null;
}

const childShape=Prisma.validator<Prisma.ReceivingDeliverySelect>()({
 id:true,companyId:true,projectId:true,warehouseId:true,receivedAt:true,poLinkDueAt:true,linkedAt:true,status:true,version:true,
 qualityRequired:true,xpRootId:true,purchaseOrderId:true,
 purchaseOrder:{select:{id:true,companyId:true,scopeKind:true,projectId:true}},
 xpRoot:{select:{id:true,companyId:true,purchaseOrderId:true,warehouseId:true}},
 goodsReceipt:{select:{id:true,companyId:true,projectId:true,warehouseId:true,purchaseOrderId:true,receiptNumber:true,submittedAt:true,postedAt:true,reversedAt:true,approvalInstance:{select:{approvalState:true}}}},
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
 const gr=child.goodsReceipt;
 if(gr&&(gr.companyId!==child.companyId||gr.projectId!==child.projectId||gr.warehouseId!==child.warehouseId||gr.purchaseOrderId!==child.purchaseOrderId))deny();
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
  deadline:receivingDeadline(child.poLinkDueAt,child.linkedAt),
  status:child.status,version:child.version,qualityRequired:child.qualityRequired,
  receipt:gr?{id:gr.id,receiptNumber:gr.receiptNumber,submittedAt:gr.submittedAt?.toISOString()??null,
   postedAt:gr.postedAt?.toISOString()??null,reversedAt:gr.reversedAt?.toISOString()??null,approvalState:gr.approvalInstance?.approvalState??null}:null,lines};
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

// Shared current-commitment read, called only after the enclosing fenced
// reader has authorized the complete set of supplied line IDs and Project.
async function xpCurrentReceiptQuantities(tx:Prisma.TransactionClient,companyId:string,projectId:string,lines:readonly {id:string;quantity:Prisma.Decimal}[]){
 if(!lines.length)return new Map<string,{receivedQuantity:string;remainingReceiptQuantity:string}>();
   const received=await tx.$queryRaw<{id:string;quantity:Prisma.Decimal}[]>(Prisma.sql`
    SELECT current_line.id,COALESCE(SUM(item.quantity),0) AS quantity
    FROM public.purchase_order_lines current_line
    JOIN public.purchase_orders current_order ON current_order.id=current_line.purchase_order_id
    JOIN public.purchase_order_lines original_line
      ON original_line.quotation_award_id=current_line.quotation_award_id
      AND original_line.allocation_company_id=current_line.allocation_company_id
      AND original_line.allocation_project_id=current_line.allocation_project_id
      AND original_line.uom_id=current_line.uom_id
    JOIN public.purchase_orders original_order ON original_order.id=original_line.purchase_order_id
      AND original_order.company_id=current_order.company_id AND original_order.po_number=current_order.po_number
      AND original_order.scope_kind='CONSOLIDATED' AND original_order.project_id IS NULL
      AND original_order.currency_code='THB' AND original_order.revision_no<=current_order.revision_no
    JOIN public.goods_receipt_items item ON item.purchase_order_line_id=original_line.id
      AND item.quotation_award_id=original_line.quotation_award_id AND item.uom_id=original_line.uom_id
    JOIN public.goods_receipts receipt ON receipt.id=item.goods_receipt_id
      AND receipt.purchase_order_id=original_order.id AND receipt.company_id=current_order.company_id
      AND receipt.project_id=current_line.allocation_project_id
    WHERE current_line.id=ANY(${lines.map(row=>row.id)}::uuid[])
      AND current_line.allocation_company_id=${companyId}::uuid AND current_line.allocation_project_id=${projectId}::uuid
      AND current_order.company_id=current_line.allocation_company_id AND current_order.scope_kind='CONSOLIDATED'
      AND current_order.project_id IS NULL AND current_order.currency_code='THB' AND current_order.cancelled_at IS NULL
      AND receipt.posted_at IS NOT NULL AND receipt.reversed_at IS NULL
    GROUP BY current_line.id`);
   const quantities=new Map(received.map(row=>[row.id,row.quantity]));
   if(quantities.size!==received.length||received.some(row=>!lines.some(line=>line.id===row.id)||
     !row.quantity.isFinite()||row.quantity.lt(0)||row.quantity.decimalPlaces()>4))deny();

 const result=new Map<string,{receivedQuantity:string;remainingReceiptQuantity:string}>();
 for(const line of lines){
  const received=quantities.get(line.id)??new Prisma.Decimal(0);
  if(received.gt(line.quantity))deny();
  result.set(line.id,{receivedQuantity:received.toFixed(4),remainingReceiptQuantity:line.quantity.minus(received).toFixed(4)});
 }
 return result;
}

const orderShape=Prisma.validator<Prisma.PurchaseOrderSelect>()({
 id:true,poNumber:true,displayNumber:true,scopeKind:true,projectId:true,currencyCode:true,supplierId:true,
 revisionNo:true,previousRevisionId:true,updatedAt:true,cancelledAt:true,submittedAt:true,remarks:true,
 deliveryLocation:true,deliveryContact:true,deliveryTerms:true,paymentTerms:true,creditTerms:true,
 discountAmount:true,freightAmount:true,additionalChargeAmount:true,vatRatePercent:true,supplierQuoteExceptionReason:true,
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
   orderBy:{revisionNo:'asc'},select:{id:true,scopeKind:true,projectId:true,revisionNo:true,previousRevisionId:true,cancelledAt:true,approvalInstance:{select:{approvalState:true}}}});
  if(!family.length||family.some((r,i)=>r.scopeKind!=='CONSOLIDATED'||r.projectId!==null||r.revisionNo!==i||
   r.previousRevisionId!==(i===0?null:family[i-1]!.id)))deny();
  // Full family union required before loading commercial content. No partial PO DTO.
  const projects=await resolveXpAffectedRevisionScope(context,access,anchor.id,family.map(r=>r.id));
  const order=await tx.purchaseOrder.findFirst({where:{id:anchor.id,companyId:auth.companyId,scopeKind:'CONSOLIDATED',projectId:null},select:orderShape});
  if(!order||order.currencyCode!=='THB'||!order.lines.length||order.lines.some(l=>l.allocationCompanyId!==auth.companyId||
   !l.allocationProjectId||!projects.includes(l.allocationProjectId)))deny();
  const projectDetails=await tx.project.findMany({where:{companyId:auth.companyId,isActive:true,id:{in:[...projects]}},
   select:{id:true,projectCode:true,projectName:true}});
  if(projectDetails.length!==projects.length||projects.some(id=>!projectDetails.some(p=>p.id===id)))deny();
  const current=order.id===currentApprovedXpOrderId(family);
  const receipts=new Map<string,{receivedQuantity:string;remainingReceiptQuantity:string}>();
  if(current&&auth.permissions.includes('inventory.receipt.view')){
   for(const projectId of projects){
    const own=order.lines.filter(l=>l.allocationProjectId===projectId&&l.lineType==='MATERIAL');
    for(const [lineId,quantity] of await xpCurrentReceiptQuantities(tx,auth.companyId,projectId,own))receipts.set(lineId,quantity);
   }
  }
  return {id:order.id,poNumber:order.poNumber,displayNumber:order.displayNumber,revisionNo:order.revisionNo,
   currencyCode:order.currencyCode,supplierId:order.supplierId,updatedAt:order.updatedAt.toISOString(),
   cancelledAt:order.cancelledAt?.toISOString()??null,submittedAt:order.submittedAt?.toISOString()??null,
   approvalState:order.approvalInstance?.approvalState??null,isLatest:order.id===family.at(-1)?.id,
   isCurrentApproved:current,
   supplierQuoteExceptionReason:order.supplierQuoteExceptionReason,remarks:order.remarks,
   deliveryLocation:order.deliveryLocation,deliveryContact:order.deliveryContact,deliveryTerms:order.deliveryTerms,
   paymentTerms:order.paymentTerms,creditTerms:order.creditTerms,discountAmount:order.discountAmount?.toFixed(2)??null,
   freightAmount:order.freightAmount?.toFixed(2)??null,additionalChargeAmount:order.additionalChargeAmount?.toFixed(2)??null,
   vatRatePercent:order.vatRatePercent?.toFixed(2)??null,
   lines:order.lines.map(l=>{
    const project=projectDetails.find(p=>p.id===l.allocationProjectId);if(!project)deny();
    const quantity=receipts.get(l.id);
    return {id:l.id,lineNo:l.lineNo,projectId:l.allocationProjectId,projectCode:project.projectCode,projectName:project.projectName,
    receivedQuantity:quantity?.receivedQuantity??null,remainingReceiptQuantity:quantity?.remainingReceiptQuantity??null,
    lineType:l.lineType,description:l.description,
    materialId:l.materialId,materialCode:l.materialCodeSnapshot,quantity:l.quantity.toFixed(4),uomId:l.uomId,uomCode:l.uomCodeSnapshot,
    unitPrice:l.unitPrice.toFixed(4),amount:l.amount.toFixed(8),wbsId:l.wbsId,costCodeId:l.costCodeId,remarks:l.remarks};})};
 });
}
// Held read adapters: no controller registration or new runtime ACL.

export async function bindXpRootRead(context:XpAuthorityReadTransaction,access:ProjectAccessService,rootId:string){
 validateId(rootId);
 const {tx,auth}=context;
 if(!['inventory.receiving.view','inventory.receipt.view','documents.document.view'].every(p=>auth.permissions.includes(p)))deny();
 const anchor=await tx.xpDeliveryRoot.findFirst({where:{id:rootId,companyId:auth.companyId},select:{id:true,createdByUserId:true,purchaseOrderId:true}});
 if(!anchor)deny();
 const maker=anchor.createdByUserId===auth.userId&&auth.permissions.includes('inventory.receiving.capture');
 const checker=auth.roleCodes.includes('PROCUREMENT_OFFICER')&&auth.permissions.includes('inventory.receiving.check');
 if(!maker&&!checker)deny();
 const family=await bindXpPoFamily(context,access,anchor.purchaseOrderId);
 return {anchor,maker,checker,family};
}

export async function readXpRoot(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,rootId:string){
 validateId(rootId);
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  const {anchor,maker,checker,family}=await bindXpRootRead(context,access,rootId);
  const root=await tx.xpDeliveryRoot.findFirst({where:{id:anchor.id,companyId:auth.companyId,purchaseOrderId:family.order.id},
   select:{id:true,purchaseOrderId:true,warehouseId:true,version:true,status:true,receivedAt:true,receiverName:true,externalReference:true,
    replacements:{select:{id:true}},children:{orderBy:{id:'asc'},select:childShape},owners:{select:{evidence:{select:{id:true,purpose:true,signatureConfirmed:true,recordedAt:true,supersedesId:true}},
    document:{select:{isActive:true}}}}}});
  if(!root||!root.children.length||root.children.some(c=>!family.projectIds.includes(c.projectId)))deny();
  const children=root.children.map(projectXpChild);
  const unbound=children.every(c=>!c.receipt);
  const current=!family.order.cancelledAt&&family.order.approvalInstance?.approvalState==='APPROVED'&&!family.family.some(o=>o.revisionNo>family.order.revisionNo&&o.approvalInstance?.approvalState==='APPROVED');
  const mutable=unbound&&current&&['HELD','CHECKED'].includes(root.status)&&children.every(c=>c.status===root.status);
  const edit=maker&&auth.permissions.includes('inventory.receiving.edit');
  const evidence=root.owners.flatMap(o=>o.evidence.map(e=>({...e,active:o.document.isActive})));
  const superseded=new Set(evidence.flatMap(e=>e.supersedesId?[e.supersedesId]:[]));
  return {id:root.id,orderId:root.purchaseOrderId,warehouseId:root.warehouseId,version:root.version,status:root.status,
   receivedAt:root.receivedAt.toISOString(),receiverName:root.receiverName,externalReference:root.externalReference,
   canAttach:mutable&&maker&&root.status==='HELD'&&['inventory.receiving.edit','documents.document.upload','documents.document.link'].every(p=>auth.permissions.includes(p)),
   canCheck:mutable&&checker&&anchor.createdByUserId!==auth.userId&&root.status==='HELD',
   canReturn:mutable&&checker&&anchor.createdByUserId!==auth.userId,
   canVoid:mutable&&edit,
   canReplace:current&&unbound&&edit&&root.status==='VOID'&&children.every(c=>c.status==='VOID')&&!root.replacements.length&&auth.permissions.includes('inventory.receiving.link_po'),
   children,evidence:evidence.map(e=>({id:e.id,purpose:e.purpose,signatureConfirmed:e.signatureConfirmed,recordedAt:e.recordedAt.toISOString(),
    active:e.active&&!superseded.has(e.id),supersedesId:e.supersedesId}))};
 });
}

export async function readXpDispatch(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,orderId:string){
 validateId(orderId);
 try{return await withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  if(!auth.permissions.includes('procurement.po.view'))deny();
  const family=await bindXpPoFamily(context,access,orderId);
  const projects=[...new Set(family.order.lines.map(l=>l.allocationProjectId))].sort();
  const rows=await tx.xpPoDispatchEvent.findMany({where:{companyId:auth.companyId,purchaseOrderId:orderId},
   orderBy:[{recordedAt:'asc'},{id:'asc'}],select:{id:true,projectIds:true,kind:true,channel:true,recipient:true,evidenceReference:true,pdfFileName:true,acknowledgesEventId:true,recordedAt:true}});
  if(rows.some(r=>JSON.stringify(r.projectIds)!==JSON.stringify(projects)))deny();
  return Promise.all(rows.map(async r=>{
   const evidence=auth.permissions.includes('documents.document.view')?await readXpDispatchEvidenceInFence(context,orderId,projects,r.id):null;
   return {id:r.id,kind:r.kind,channel:r.channel,recipient:r.recipient,evidenceReference:r.evidenceReference,
    pdfFileName:r.pdfFileName,acknowledgesEventId:r.acknowledgesEventId,recordedAt:r.recordedAt.toISOString(),
    attachment:evidence?{fileName:evidence.fileName,mimeType:evidence.mimeType,fileSizeBytes:evidence.fileSizeBytes}:null};
  }));
 });}catch(error){
  // A rolled-back lock/serialization conflict is a reload hint, never
  // authorization or an instruction to replay any command or download.
  if(error instanceof Prisma.PrismaClientKnownRequestError&&
   (error.code==='P2034'||(error.code==='P2010'&&['40001','40P01','55P03'].includes(String(error.meta?.code)))))
   throw new ConflictException({code:'XP_PO_RETRY',detail:'Reload the supplier dispatch history.'});
  throw error;
 }
}

// All rows are filtered before pagination. An inaccessible revision anywhere
// in the family excludes the entire family from the commercial register.
export async function listXpOrders(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,after?:string){
 if(after!==undefined)validateId(after);
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  if(!auth.permissions.includes('procurement.po.view'))deny();
  const scope=await access.scopeWhere(auth,tx);
  const visible=await tx.project.findMany({where:{AND:[scope,{companyId:auth.companyId,isActive:true}]},select:{id:true}});
  if(!visible.length)return {items:[],nextCursor:null};
  const ids=visible.map(v=>v.id);
  const rows=await tx.$queryRaw<{id:string;poNumber:string}[]>(Prisma.sql`
   SELECT o.id,o.po_number AS "poNumber" FROM public.purchase_orders o
   WHERE o.company_id=${auth.companyId}::uuid AND o.scope_kind='CONSOLIDATED' AND o.project_id IS NULL AND o.currency_code='THB'
   ${after?Prisma.sql`AND o.id>${after}::uuid`:Prisma.empty}
   AND NOT EXISTS (SELECT 1 FROM public.purchase_orders f WHERE f.company_id=o.company_id AND f.po_number=o.po_number
     AND (f.scope_kind<>'CONSOLIDATED' OR f.project_id IS NOT NULL OR f.currency_code IS DISTINCT FROM 'THB'
       OR (SELECT count(DISTINCT l.allocation_project_id) FROM public.purchase_order_lines l WHERE l.purchase_order_id=f.id)
          < CASE WHEN f.approval_instance_id IS NULL AND f.submitted_at IS NULL AND f.submitted_by_user_id IS NULL AND f.cancelled_at IS NULL THEN 1 ELSE 2 END
       OR EXISTS(SELECT 1 FROM public.purchase_order_lines l WHERE l.purchase_order_id=f.id
        AND (l.allocation_company_id IS DISTINCT FROM o.company_id OR l.allocation_project_id IS NULL OR NOT (l.allocation_project_id=ANY(${ids}::uuid[]))))))
   ORDER BY o.id LIMIT 51`);
  const items=[];
  for(const row of rows.slice(0,50)){
   const family=await tx.purchaseOrder.findMany({where:{companyId:auth.companyId,poNumber:row.poNumber},orderBy:{revisionNo:'asc'},
    select:{id:true,revisionNo:true,previousRevisionId:true,supplierId:true,displayNumber:true,poNumber:true,submittedAt:true,cancelledAt:true,
      approvalInstance:{select:{approvalState:true}}}});
   if(!family.length||family.some((f,i)=>f.revisionNo!==i||f.previousRevisionId!==(i===0?null:family[i-1]!.id)))deny();
   await resolveXpAffectedRevisionScope(context,access,row.id,family.map(f=>f.id));
   const o=family.find(f=>f.id===row.id);if(!o)deny();
   items.push({id:o.id,number:o.displayNumber??o.poNumber,revisionNo:o.revisionNo,supplierId:o.supplierId,
    submittedAt:o.submittedAt?.toISOString()??null,cancelledAt:o.cancelledAt?.toISOString()??null,
    approvalState:o.approvalInstance?.approvalState??null,isLatest:o.id===family.at(-1)?.id,
    isCurrentApproved:o.id===currentApprovedXpOrderId(family)});
  }
  return {items,nextCursor:rows.length>50?items.at(-1)!.id:null};
 });
}

export async function listXpChildren(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,projectId:string,after?:string){
 validateId(projectId);if(after!==undefined)validateId(after);
 return withXpAuthorityRead(prisma,request,async({tx,auth})=>{
  if(!auth.permissions.includes('inventory.receiving.view')||!auth.permissions.includes('inventory.receipt.view'))deny();
  const scope=await access.scopeWhere(auth,tx);
  if(!await tx.project.findFirst({where:{AND:[scope,{id:projectId,companyId:auth.companyId,isActive:true}]},select:{id:true}}))deny();
  const children=await tx.receivingDelivery.findMany({where:{companyId:auth.companyId,projectId,xpRootId:{not:null},
   purchaseOrder:{is:{scopeKind:'CONSOLIDATED',projectId:null,companyId:auth.companyId}},...(after?{id:{gt:after}}:{})},
   orderBy:{id:'asc'},take:51,select:childShape});
  const items=children.slice(0,50).map(projectXpChild).map(c=>({id:c.id,projectId:c.projectId,warehouseId:c.warehouseId,
   receivedAt:c.receivedAt,deadline:c.deadline,status:c.status,version:c.version,receipt:c.receipt}));
  return {items,nextCursor:children.length>50?items.at(-1)!.id:null};
 });
}

export async function listXpRoots(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,orderId:string){
 validateId(orderId);
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  if(!['inventory.receiving.view','inventory.receipt.view','documents.document.view'].every(p=>auth.permissions.includes(p)))deny();
  const checker=auth.roleCodes.includes('PROCUREMENT_OFFICER')&&auth.permissions.includes('inventory.receiving.check');
  if(!checker&&!auth.permissions.includes('inventory.receiving.capture'))deny();
  await bindXpPoFamily(context,access,orderId);
  const rows=await tx.xpDeliveryRoot.findMany({where:{companyId:auth.companyId,purchaseOrderId:orderId,...(checker?{}:{createdByUserId:auth.userId})},
   orderBy:[{receivedAt:'desc'},{id:'asc'}],take:100,select:{id:true,version:true,status:true,receivedAt:true}});
  return rows.map(r=>({id:r.id,version:r.version,status:r.status,receivedAt:r.receivedAt.toISOString()}));
 });
}

const allocationShape=Prisma.validator<Prisma.PurchaseOrderLineSelect>()({
 id:true,allocationCompanyId:true,allocationProjectId:true,purchaseOrderId:true,purchaseRequestLineId:true,
 materialId:true,materialCodeSnapshot:true,description:true,quantity:true,uomId:true,uomCodeSnapshot:true,unitPrice:true,amount:true,
 purchaseOrder:{select:{id:true,companyId:true,scopeKind:true,projectId:true,currencyCode:true,supplierId:true,cancelledAt:true,
  approvalInstance:{select:{companyId:true,entityType:true,entityId:true,approvalState:true,completedAt:true}}}},
 purchaseRequestLine:{select:{purchaseRequest:{select:{companyId:true,projectId:true}}}},
 rfq:{select:{companyId:true,projectId:true}},supplierQuotation:{select:{companyId:true,supplierId:true}},
});
type ProjectAllocation=Prisma.PurchaseOrderLineGetPayload<{select:typeof allocationShape}>;
// An allocation is an exact historical approved line, not a full PO, family,
// current commitment, or on-hand stock balance. No global revision ordinal,
// order ID, supplier, header, hidden counts, other lines or case information.
export function projectXpAllocation(line:ProjectAllocation,companyId:string,projectId:string,canViewRequest:boolean,receivedQuantity:string|null){
 const o=line.purchaseOrder,a=o.approvalInstance;
 if(line.allocationCompanyId!==companyId||line.allocationProjectId!==projectId||line.purchaseOrderId!==o.id||
  o.companyId!==companyId||o.scopeKind!=='CONSOLIDATED'||o.projectId!==null||o.currencyCode!=='THB'||
  a?.companyId!==companyId||a.entityType!=='PURCHASE_ORDER'||a.entityId!==o.id||a.approvalState!=='APPROVED'||!a.completedAt||
  line.purchaseRequestLine.purchaseRequest.companyId!==companyId||line.purchaseRequestLine.purchaseRequest.projectId!==projectId||
  line.rfq.companyId!==companyId||line.rfq.projectId!==projectId||line.supplierQuotation.companyId!==companyId||
  line.supplierQuotation.supplierId!==o.supplierId)deny();
 return {id:line.id,projectId,materialId:line.materialId,materialCode:line.materialCodeSnapshot,description:line.description,
  quantity:line.quantity.toFixed(4),uomId:line.uomId,uomCode:line.uomCodeSnapshot,unitPrice:line.unitPrice.toFixed(4),
  amount:line.amount.toFixed(8),currencyCode:'THB' as const,approvedAt:a.completedAt.toISOString(),
  cancelled:o.cancelledAt!==null,receivedQuantity,remainingReceiptQuantity:null as string|null,requestLineId:canViewRequest?line.purchaseRequestLineId:null};
}
export async function listXpAllocationProjects(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService){
 return withXpAuthorityRead(prisma,request,async({tx,auth})=>{
  if(!auth.permissions.includes('procurement.po.view'))deny();
  const scope=await access.scopeWhere(auth,tx);
  return tx.project.findMany({where:{AND:[scope,{companyId:auth.companyId,isActive:true}]},
   orderBy:[{projectCode:'asc'},{id:'asc'}],select:{id:true,projectCode:true,projectName:true}});
 });
}
export async function listXpProjectAllocations(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,projectId:string,after?:string,currentOnly=false){
 validateId(projectId);if(after!==undefined)validateId(after);
 return withXpAuthorityRead(prisma,request,async({tx,auth})=>{
  if(!auth.permissions.includes('procurement.po.view'))deny();
  const scope=await access.scopeWhere(auth,tx);
  if(!await tx.project.findFirst({where:{AND:[scope,{id:projectId,companyId:auth.companyId,isActive:true}]},select:{id:true}}))deny();
  // Apply Company, Project, source and approval visibility predicates before
  // keyset paging. The cursor is an own allocation ID, never a family ID.
  // Select the latest approved revision across the whole family, not the
  // latest revision containing this Project. Cancellation never revives history.
  const currentIds=currentOnly?await tx.$queryRaw<{id:string}[]>(Prisma.sql`
   SELECT l.id FROM public.purchase_order_lines l
   JOIN public.purchase_orders o ON o.id=l.purchase_order_id
   JOIN public.approval_instances a ON a.id=o.approval_instance_id
   WHERE l.allocation_company_id=${auth.companyId}::uuid AND l.allocation_project_id=${projectId}::uuid
    AND o.company_id=l.allocation_company_id AND o.scope_kind='CONSOLIDATED' AND o.project_id IS NULL
    AND o.currency_code='THB' AND o.cancelled_at IS NULL
    AND a.company_id=o.company_id AND a.entity_type='PURCHASE_ORDER' AND a.entity_id=o.id
    AND a.approval_state='APPROVED' AND a.completed_at IS NOT NULL
    ${after?Prisma.sql`AND l.id>${after}::uuid`:Prisma.empty}
    AND NOT EXISTS (SELECT 1 FROM public.purchase_orders newer
      JOIN public.approval_instances na ON na.id=newer.approval_instance_id
      WHERE newer.company_id=o.company_id AND newer.po_number=o.po_number AND newer.revision_no>o.revision_no
       AND na.approval_state='APPROVED')
   ORDER BY l.id LIMIT 51`):null;
  if(currentIds?.length===0)return {items:[],nextCursor:null};
  const rows=await tx.purchaseOrderLine.findMany({where:{allocationCompanyId:auth.companyId,allocationProjectId:projectId,
   ...(currentIds?{id:{in:currentIds.map(r=>r.id)}}:after?{id:{gt:after}}:{}),
   purchaseOrder:{is:{companyId:auth.companyId,scopeKind:'CONSOLIDATED',projectId:null,currencyCode:'THB',
    approvalInstance:{is:{companyId:auth.companyId,entityType:'PURCHASE_ORDER',approvalState:'APPROVED',completedAt:{not:null}}}}},
   purchaseRequestLine:{is:{purchaseRequest:{is:{companyId:auth.companyId,projectId}}}},
   rfq:{is:{companyId:auth.companyId,projectId}},supplierQuotation:{is:{companyId:auth.companyId}}},
   orderBy:{id:'asc'},take:51,select:allocationShape});
  // Repeat scope/source predicates during hydration and fail closed on mismatch.
  if(currentIds&&(rows.length!==currentIds.length||rows.some((r,i)=>r.id!==currentIds[i]!.id||r.purchaseOrder.cancelledAt!==null)))deny();
  const page=rows.slice(0,50);
  const canViewRequest=auth.permissions.includes('procurement.pr.view');
  // Validate the whole visible page before looking up receipt data.
  const items=page.map(row=>projectXpAllocation(row,auth.companyId,projectId,canViewRequest,null));
  if(items.length&&auth.permissions.includes('inventory.receipt.view')&&currentOnly){
   // Current commitment quantities follow the immutable award across the PO
   // family, not the new revision's line ID. Join the receipt to its exact
   // original line/revision and constrain both sides to the authorized Project.
   // Historical mode below intentionally continues to show exact-revision totals.
   const quantities=await xpCurrentReceiptQuantities(tx,auth.companyId,projectId,page);
   for(const item of items){
    const quantity=quantities.get(item.id);if(!quantity)deny();
    item.receivedQuantity=quantity.receivedQuantity;
    item.remainingReceiptQuantity=quantity.remainingReceiptQuantity;
   }
  }else if(items.length&&auth.permissions.includes('inventory.receipt.view')){
   const received=await tx.goodsReceiptItem.groupBy({by:['purchaseOrderLineId'],where:{
    goodsReceipt:{is:{companyId:auth.companyId,projectId,postedAt:{not:null},reversedAt:null}},
    OR:page.map(row=>({purchaseOrderLineId:row.id,goodsReceipt:{is:{purchaseOrderId:row.purchaseOrderId}}})),
   },_sum:{quantity:true}});
   const quantities=new Map(received.map(row=>[row.purchaseOrderLineId,row._sum.quantity?.toFixed(4)]));
   for(const item of items)item.receivedQuantity=quantities.get(item.id)??'0.0000';
  }
  return {items,nextCursor:rows.length>50?items.at(-1)!.id:null};
 });
}
