import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ProjectAccessService } from '../projects/project-access.service';
import { XpAuthorityReadTransaction } from './xp-authority-transaction';
import { resolveXpAffectedRevisionScope } from './xp-allocation-source';
import {hasXpPoApprovalAncestry,hasXpRevisionSourceApproval,xpPoApprovalSelect} from './xp-po-approval-ancestry';
import {validXpSinglePoFamily} from './xp-single-po-family';
import { assertXpApprovalEntry, XpApprovalAction, XpApprovalSource } from './xp-approval-entry';

type Entity = XpApprovalSource['entityType'];
function deny():never { throw new ForbiddenException({code:'XP_APPROVAL_ENTRY_DENIED',detail:'Current authority does not permit this operation.'}); }

async function tryLock(context:XpAuthorityReadTransaction,key:string):Promise<void>{
 const rows=await context.tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(${key})) AS acquired`;
 if(rows.length!==1||rows[0]?.acquired!==true)throw new ConflictException({code:'XP_APPROVAL_RETRY',detail:'Retry the complete approval operation.'});
}

// Canonical shared adapter for persisted single-Project records. No client
// supplies maker, Project, approval instance, family or source pins.
// Consolidated mode remains HOLD until its actual allocation schema and
// revision union resolver are implemented; never substitute an anchor Project.
// Must be invoked under withXpAuthorityRead before any domain/approval lock.
export async function bindXpApprovalSource(
 context:XpAuthorityReadTransaction, access:ProjectAccessService, entity:Entity,
 entityId:string, action:XpApprovalAction,
):Promise<XpApprovalSource>{
 const {tx,auth}=context;
 const capability=entity==='PURCHASE_ORDER'?(action==='APPROVE'?'procurement.po.approve':'procurement.po.reject'):'inventory.receipt.approve';
 if(!['PURCHASE_ORDER','GOODS_RECEIPT'].includes(entity)||!['APPROVE','REJECT'].includes(action)||
    !auth.permissions.includes(capability)) deny();
 // Discovery is untrusted until the family and exact entity rows are locked.
 const gr=entity==='GOODS_RECEIPT'?await tx.goodsReceipt.findFirst({where:{id:entityId,companyId:auth.companyId},
   select:{purchaseOrderId:true,deliveryId:true}}):null;
 if(entity==='GOODS_RECEIPT'&&!gr)deny();
 const poId=entity==='PURCHASE_ORDER'?entityId:gr!.purchaseOrderId;
 const po=await tx.purchaseOrder.findFirst({where:{id:poId,companyId:auth.companyId},
   select:{id:true,poNumber:true,scopeKind:true,projectId:true}});
 if(!po||po.scopeKind!=='SINGLE_PROJECT'||!po.projectId)deny();
 // Authorize discovered Project before taking family locks. Recheck all
 // persisted identity/scope again after lock, within the fenced snapshot.
 const scope=await access.scopeWhere(auth,tx);
 if(!await tx.project.findFirst({where:{AND:[scope,{id:po.projectId,companyId:auth.companyId,isActive:true}]},select:{id:true}}))deny();
 // PUR10 cancel/revise already own the purchase-order key before PO rows.
 // Acquire both existing family keys without backward waiting. A conflict
 // aborts this transaction; no retry inside a stale SERIALIZABLE snapshot.
 await tryLock(context,'purchase-order:'+po.poNumber);
 await tryLock(context,'receipt-po:'+auth.companyId+':'+po.poNumber);
 const orderRows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.purchase_orders WHERE id=${po.id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE NOWAIT`;
 if(orderRows.length!==1||orderRows[0]?.id!==po.id)deny();
 const order=await tx.purchaseOrder.findFirst({where:{id:po.id,companyId:auth.companyId},select:{
  id:true,poNumber:true,scopeKind:true,projectId:true,supplierId:true,cancelledAt:true,approvalInstanceId:true,
  createdByUserId:true,submittedByUserId:true,submittedAt:true,previousRevisionId:true}});
 if(!order||!order.projectId||order.id!==poId||order.scopeKind!=='SINGLE_PROJECT'||order.poNumber!==po.poNumber||order.projectId!==po.projectId||order.cancelledAt)deny();
 // For legacy revisions, every prior persisted member must have the same
 // Company and Project. A malformed family is denied, never silently narrowed.
 const family=await tx.purchaseOrder.findMany({where:{companyId:auth.companyId,poNumber:order.poNumber},
   orderBy:{revisionNo:'asc'},select:{id:true,companyId:true,poNumber:true,scopeKind:true,projectId:true,revisionNo:true,previousRevisionId:true,
    cancelledAt:true,approvalInstanceId:true,approvalInstance:{select:xpPoApprovalSelect}}});
 if(!validXpSinglePoFamily(auth.companyId,order.projectId,order.poNumber,order.id,family,entity)||
    family.find(row=>row.id===order.id)?.approvalInstanceId!==order.approvalInstanceId)deny();
 // Keep award keys ahead of the custody child and approval row. No new
 // locks are requested by the legacy final callback in the opposite order.
 const awards=entity==='PURCHASE_ORDER'
  ? await tx.purchaseOrderLine.findMany({where:{purchaseOrderId:order.id},select:{quotationAwardId:true}})
  : await tx.goodsReceiptItem.findMany({where:{goodsReceiptId:entityId},select:{quotationAwardId:true}});
 for(const award of [...new Set(awards.map(row=>row.quotationAwardId))].sort())await tryLock(context,'receipt-award:'+award);
 if(gr?.deliveryId){
  const child=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.receiving_deliveries WHERE id=${gr.deliveryId}::uuid AND company_id=${auth.companyId}::uuid AND xp_root_id IS NULL FOR UPDATE NOWAIT`;
  if(child.length!==1||child[0]?.id!==gr.deliveryId)deny();
 }
 let result:XpApprovalSource;
 if(entity==='PURCHASE_ORDER'){
   if(!order.approvalInstanceId||!order.submittedByUserId||!order.submittedAt)deny();
   result={entityType:entity,entityId:order.id,approvalInstanceId:order.approvalInstanceId,
     makerUserIds:[order.createdByUserId,order.submittedByUserId],projectIds:[order.projectId]};
 }else{
   const rows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.goods_receipts WHERE id=${entityId}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE NOWAIT`;
   if(rows.length!==1||rows[0]?.id!==entityId)deny();
   const receipt=await tx.goodsReceipt.findFirst({where:{id:entityId,companyId:auth.companyId},select:{
    id:true,projectId:true,purchaseOrderId:true,supplierId:true,approvalInstanceId:true,createdByUserId:true,
    submittedByUserId:true,submittedAt:true,postedAt:true,reversedAt:true,deliveryId:true}});
   if(!receipt||receipt.id!==entityId||receipt.deliveryId!==gr!.deliveryId||receipt.purchaseOrderId!==order.id||receipt.projectId!==order.projectId||
      receipt.supplierId!==order.supplierId||!receipt.approvalInstanceId||!receipt.submittedByUserId||
      !receipt.submittedAt||receipt.postedAt||receipt.reversedAt)deny();
   result={entityType:entity,entityId:receipt.id,approvalInstanceId:receipt.approvalInstanceId,
     makerUserIds:[receipt.createdByUserId,receipt.submittedByUserId],projectIds:[receipt.projectId]};
 }
 // Family -> PO -> awards -> optional custody child/GR -> exact approval row. Never acquire this
 // lock before the family. The domain adapter must preserve that ordering.
 const approvalRows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.approval_instances WHERE id=${result.approvalInstanceId}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE NOWAIT`;
 if(approvalRows.length!==1||approvalRows[0]?.id!==result.approvalInstanceId)deny();
 await assertXpApprovalEntry(context,access,result,action);
 return result;
}


// Separate internal consolidated binding. Existing legacy adapter must continue
// to reject this scope kind. No controller or approval callback invokes this
// until nullable-header migration, domain effects and security admission pass.
// The entire persisted family is authorized, not a caller-chosen revision list.
export async function bindXpConsolidatedPoApprovalSource(
 context:XpAuthorityReadTransaction, access:ProjectAccessService,
 orderId:string, action:XpApprovalAction,
):Promise<XpApprovalSource>{
 const {tx,auth}=context;
 const capability=action==='APPROVE'?'procurement.po.approve':action==='REJECT'?'procurement.po.reject':null;
 if(!capability||!auth.permissions.includes(capability))deny();
 const anchor=await tx.purchaseOrder.findFirst({where:{id:orderId,companyId:auth.companyId,scopeKind:'CONSOLIDATED'},
   select:{id:true,poNumber:true,projectId:true,supplierId:true,currencyCode:true}});
 if(!anchor||anchor.id!==orderId||anchor.projectId!==null||anchor.currencyCode!=='THB')deny();
 // Discovery only. Never return IDs or distinguish missing scope. Acquire
 // existing family keys before row locks, and rederive all persisted members.
 await tryLock(context,'purchase-order:'+anchor.poNumber);
 await tryLock(context,'receipt-po:'+auth.companyId+':'+anchor.poNumber);
 const family=await tx.purchaseOrder.findMany({where:{companyId:auth.companyId,poNumber:anchor.poNumber},
   orderBy:{revisionNo:'asc'},select:{id:true,companyId:true,scopeKind:true,projectId:true,supplierId:true,currencyCode:true,
    revisionNo:true,previousRevisionId:true,cancelledAt:true,approvalInstanceId:true,approvalInstance:{select:xpPoApprovalSelect},createdByUserId:true,
    submittedByUserId:true,submittedAt:true}});
 if(!family.length||family.some((r,i)=>r.scopeKind!=='CONSOLIDATED'||r.projectId!==null||
   r.supplierId!==anchor.supplierId||r.currencyCode!==anchor.currencyCode||!hasXpPoApprovalAncestry(r,auth.companyId)||(i<family.length-1&&!hasXpRevisionSourceApproval(r,auth.companyId))||
   r.revisionNo!==i||r.previousRevisionId!==(i===0?null:family[i-1]!.id)))deny();
 const order=family.find(r=>r.id===orderId);
 // A superseded revision is never an approval target; approval of a pending
 // successor does not invalidate its predecessor until canonical final effects.
 if(!order||order.id!==family.at(-1)?.id||order.cancelledAt||!order.approvalInstanceId||
    !order.submittedByUserId||!order.submittedAt)deny();
 const revisionIds=family.map(r=>r.id);
 const projects=await resolveXpAffectedRevisionScope(context,access,orderId,revisionIds);
 const expected=[...revisionIds].sort();
 const locked=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.purchase_orders WHERE company_id=${auth.companyId}::uuid AND po_number=${anchor.poNumber} ORDER BY id FOR UPDATE NOWAIT`;
 const actual=locked.map(r=>r.id).sort();
 if(actual.length!==expected.length||actual.some((id,i)=>id!==expected[i]))deny();
 const awards=await tx.purchaseOrderLine.findMany({where:{purchaseOrderId:{in:revisionIds}},select:{quotationAwardId:true}});
 if(!awards.length||awards.some(a=>!a.quotationAwardId))deny();
 // Same award namespaces as create and receiving, acquired without waiting.
 const awardIds=[...new Set(awards.map(a=>a.quotationAwardId))].sort();
 for(const award of awardIds)await tryLock(context,'po-award:'+award);
 for(const award of awardIds)await tryLock(context,'receipt-award:'+award);
 const source:XpApprovalSource={entityType:'PURCHASE_ORDER',entityId:order.id,approvalInstanceId:order.approvalInstanceId,
   makerUserIds:[order.createdByUserId,order.submittedByUserId],projectIds:projects};
 const approvalRows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.approval_instances WHERE id=${source.approvalInstanceId}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE NOWAIT`;
 if(approvalRows.length!==1||approvalRows[0]?.id!==source.approvalInstanceId)deny();
 await assertXpApprovalEntry(context,access,source,action);
 return source;
}
