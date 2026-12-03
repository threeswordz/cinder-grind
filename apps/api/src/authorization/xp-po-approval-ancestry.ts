// Historical PO approval must identify its exact source; workflow changes do
// not invalidate an otherwise genuine historical approval.
export const xpPoApprovalSelect={id:true,companyId:true,entityType:true,entityId:true,approvalState:true,completedAt:true} as const;
type Approval={id:string;companyId:string;entityType:string;entityId:string;approvalState:string;completedAt:Date|null};
type Order={id:string;companyId:string;approvalInstanceId:string|null;approvalInstance:Approval|null};
const date=(v:unknown)=>v instanceof Date&&Number.isFinite(v.getTime());
export function hasXpPoApprovalAncestry(order:Order,companyId:string):boolean{
 if(!companyId||!order.id||order.companyId!==companyId)return false;
 const a=order.approvalInstance;
 if(order.approvalInstanceId===null)return a===null;
 if(!order.approvalInstanceId||!a||a.id!==order.approvalInstanceId||a.companyId!==companyId||a.entityType!=='PURCHASE_ORDER'||a.entityId!==order.id)return false;
 if(a.approvalState==='SUBMITTED')return a.completedAt===null;
 return ['APPROVED','REJECTED','RETURNED','CANCELLED'].includes(a.approvalState)&&date(a.completedAt);
}
export function hasXpApprovedPo(order:Order,companyId:string):boolean{
 return hasXpPoApprovalAncestry(order,companyId)&&order.approvalInstance?.approvalState==='APPROVED';
}

// Both existing PO revision commands admit only approved or retained rejected
// sources. A draft, pending, returned or cancelled approval cannot be a
// predecessor of a persisted revision. Do not infer current actor authority.
export function hasXpRevisionSourceApproval(order:Order,companyId:string):boolean{
 return hasXpPoApprovalAncestry(order,companyId)&&
  (order.approvalInstance?.approvalState==='APPROVED'||order.approvalInstance?.approvalState==='REJECTED');
}
