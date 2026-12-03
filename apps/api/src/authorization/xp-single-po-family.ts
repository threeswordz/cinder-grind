import {hasXpPoApprovalAncestry,hasXpApprovedPo,hasXpRevisionSourceApproval} from './xp-po-approval-ancestry';
type ApprovalSource=Parameters<typeof hasXpPoApprovalAncestry>[0];
type Row=ApprovalSource&Readonly<{poNumber:string;scopeKind:string;projectId:string|null;revisionNo:number;previousRevisionId:string|null;cancelledAt:Date|null}>;
// Called with the complete persisted family under existing family locks.
// Historical approved receipt sources remain eligible; this guard does not
// decide quantity floors or replace existing receiving/cancellation policies.
export function validXpSinglePoFamily(companyId:string,projectId:string,poNumber:string,orderId:string,rows:readonly Row[],mode:'PURCHASE_ORDER'|'GOODS_RECEIPT'):boolean{
 if(!companyId||!projectId||!poNumber||!orderId||!rows.length||!['PURCHASE_ORDER','GOODS_RECEIPT'].includes(mode))return false;
 const seen=new Set<string>();
 for(let i=0;i<rows.length;i++){
  const row=rows[i]!;
  if(!row.id||seen.has(row.id)||row.poNumber!==poNumber||row.scopeKind!=='SINGLE_PROJECT'||row.projectId!==projectId||
   row.revisionNo!==i||row.previousRevisionId!==(i===0?null:rows[i-1]!.id)||!hasXpPoApprovalAncestry(row,companyId)||
   (i<rows.length-1&&!hasXpRevisionSourceApproval(row,companyId)))return false;
  seen.add(row.id);
 }
 const target=rows.find(row=>row.id===orderId);
 if(!target||target.cancelledAt!==null)return false;
 return mode==='PURCHASE_ORDER'?target.id===rows.at(-1)?.id&&target.approvalInstance?.approvalState==='SUBMITTED':hasXpApprovedPo(target,companyId);
}
