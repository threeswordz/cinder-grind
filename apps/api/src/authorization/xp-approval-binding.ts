import { ForbiddenException } from '@nestjs/common';
import { ProjectAccessService } from '../projects/project-access.service';
import { XpAuthorityReadTransaction } from './xp-authority-transaction';
import { assertXpApprovalEntry, XpApprovalAction, XpApprovalSource } from './xp-approval-entry';

type Entity = XpApprovalSource['entityType'];
function deny():never { throw new ForbiddenException({code:'XP_APPROVAL_ENTRY_DENIED',detail:'Current authority does not permit this operation.'}); }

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
   select:{purchaseOrderId:true}}):null;
 if(entity==='GOODS_RECEIPT'&&!gr)deny();
 const poId=entity==='PURCHASE_ORDER'?entityId:gr!.purchaseOrderId;
 const po=await tx.purchaseOrder.findFirst({where:{id:poId,companyId:auth.companyId},
   select:{id:true,poNumber:true,scopeKind:true,projectId:true}});
 if(!po||po.scopeKind!=='SINGLE_PROJECT')deny();
 // Authorize discovered Project before taking family locks. Recheck all
 // persisted identity/scope again after lock, within the fenced snapshot.
 const scope=await access.scopeWhere(auth,tx);
 if(!await tx.project.findFirst({where:{AND:[scope,{id:po.projectId,companyId:auth.companyId,isActive:true}]},select:{id:true}}))deny();
 await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'receipt-po:'+auth.companyId+':'+po.poNumber}))`;
 const orderRows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.purchase_orders WHERE id=${po.id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
 if(orderRows.length!==1||orderRows[0]?.id!==po.id)deny();
 const order=await tx.purchaseOrder.findFirst({where:{id:po.id,companyId:auth.companyId},select:{
  id:true,poNumber:true,scopeKind:true,projectId:true,supplierId:true,cancelledAt:true,approvalInstanceId:true,
  createdByUserId:true,submittedByUserId:true,submittedAt:true,previousRevisionId:true}});
 if(!order||order.id!==poId||order.scopeKind!=='SINGLE_PROJECT'||order.poNumber!==po.poNumber||order.projectId!==po.projectId||order.cancelledAt)deny();
 // For legacy revisions, every prior persisted member must have the same
 // Company and Project. A malformed family is denied, never silently narrowed.
 const family=await tx.purchaseOrder.findMany({where:{companyId:auth.companyId,poNumber:order.poNumber},
   select:{id:true,scopeKind:true,projectId:true}});
 if(!family.length||!family.some(row=>row.id===order.id)||family.some(row=>row.scopeKind!=='SINGLE_PROJECT'||row.projectId!==order.projectId))deny();
 let result:XpApprovalSource;
 if(entity==='PURCHASE_ORDER'){
   if(!order.approvalInstanceId||!order.submittedByUserId||!order.submittedAt)deny();
   result={entityType:entity,entityId:order.id,approvalInstanceId:order.approvalInstanceId,
     makerUserIds:[order.createdByUserId,order.submittedByUserId],projectIds:[order.projectId]};
 }else{
   const rows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.goods_receipts WHERE id=${entityId}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
   if(rows.length!==1||rows[0]?.id!==entityId)deny();
   const receipt=await tx.goodsReceipt.findFirst({where:{id:entityId,companyId:auth.companyId},select:{
    id:true,projectId:true,purchaseOrderId:true,supplierId:true,approvalInstanceId:true,createdByUserId:true,
    submittedByUserId:true,submittedAt:true,postedAt:true,reversedAt:true}});
   if(!receipt||receipt.id!==entityId||receipt.purchaseOrderId!==order.id||receipt.projectId!==order.projectId||
      receipt.supplierId!==order.supplierId||!receipt.approvalInstanceId||!receipt.submittedByUserId||
      !receipt.submittedAt||receipt.postedAt||receipt.reversedAt)deny();
   result={entityType:entity,entityId:receipt.id,approvalInstanceId:receipt.approvalInstanceId,
     makerUserIds:[receipt.createdByUserId,receipt.submittedByUserId],projectIds:[receipt.projectId]};
 }
 // Family -> PO -> optional GR -> exact approval row. Never acquire this
 // lock before the family. The domain adapter must preserve that ordering.
 const approvalRows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM public.approval_instances WHERE id=${result.approvalInstanceId}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
 if(approvalRows.length!==1||approvalRows[0]?.id!==result.approvalInstanceId)deny();
 await assertXpApprovalEntry(context,access,result,action);
 return result;
}
