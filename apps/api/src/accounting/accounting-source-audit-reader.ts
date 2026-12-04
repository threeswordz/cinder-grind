import type { Prisma } from '@prisma/client';
import { apApprovalAuditEvidence, assetRegisterAuditEvidence } from './accounting-source-audit';

type Tx = Pick<Prisma.TransactionClient,'supplierInvoice'|'approvalInstance'|'auditLog'>;
type InvoiceAnchor = {id:string;companyId:string;projectId:string;state:string;updatedAt:Date};
type AssetVersion = Parameters<typeof assetRegisterAuditEvidence>[2][number];
const invalid=():never=>{throw Error('ACC_SOURCE_AUDIT_INVALID')};
const receiptSelect={id:true,companyId:true,entityType:true,entityId:true,action:true,actorUserId:true,occurredAt:true,actorUser:{select:{id:true,companyId:true}}} as const satisfies Prisma.AuditLogSelect;
// AuditLog's independent actor FK does not establish Company ownership.
// Do not filter out malformed receipts or require a historical actor to remain active.
function assertAuditActors(rows:readonly {actorUserId:string;actorUser:{id:string;companyId:string}}[],companyId:string){
 if(!Array.isArray(rows)||rows.length>100)return invalid();
 for(const row of rows)if(!row||!row.actorUser||row.actorUser.id!==row.actorUserId||row.actorUser.companyId!==companyId)return invalid();
}

// Internal callers must already have live Company and Project authorization
// inside the same guarded repeatable-read transaction as the canonical source.
// No independent transaction, write, audit payload disclosure or approval action.
export async function readApSourceAudit(tx:Tx,anchor:InvoiceAnchor){
 const {id,companyId,projectId,state,updatedAt}=anchor;
 const source=await tx.supplierInvoice.findFirst({where:{id,companyId,projectId},select:{id:true,companyId:true,projectId:true,state:true,updatedAt:true,approvalInstanceId:true,createdByUserId:true,approvedByUserId:true,approvedAt:true,decidedAt:true}});
 if(!source||source.id!==id||source.companyId!==companyId||source.projectId!==projectId||source.state!==state||!(source.updatedAt instanceof Date)||source.updatedAt.getTime()!==updatedAt.getTime())return invalid();
 const approval=source.approvalInstanceId===null?null:await tx.approvalInstance.findFirst({where:{id:source.approvalInstanceId,companyId,entityType:'SUPPLIER_INVOICE',entityId:id},select:{id:true,companyId:true,entityType:true,entityId:true,approvalState:true,completedAt:true}});
 const rows=await tx.auditLog.findMany({where:{companyId,entityType:'SUPPLIER_INVOICE',entityId:id,action:'APPROVE'},select:receiptSelect,orderBy:{id:'asc'},take:101});
 assertAuditActors(rows,companyId);
 return apApprovalAuditEvidence(source,approval,rows);
}

// Asset versions and audit receipts are read under the same authorized scope.
// Read only this entity's canonical RECORD_VERSION payload; never return raw JSON.
export async function readAssetSourceAudit(tx:Tx,companyId:string,equipmentId:string,versions:AssetVersion[]){
 const rows=await tx.auditLog.findMany({where:{companyId,entityType:'EQUIPMENT_ASSET_REGISTER',entityId:equipmentId,action:'RECORD_VERSION'},select:{...receiptSelect,newValues:true},orderBy:{id:'asc'},take:101});
 assertAuditActors(rows,companyId);
 return assetRegisterAuditEvidence(companyId,equipmentId,versions,rows);
}
