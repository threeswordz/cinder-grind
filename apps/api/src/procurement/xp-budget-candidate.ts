// Consume the complete, already validated family from bindXpPoFamily. This
// detached candidate is evidence only, never a user supplied approval input.
type Line=Readonly<{id:string;allocationCompanyId:string|null;allocationProjectId:string|null;quotationAwardId:string;
 amount:{toFixed():string};wbsId:string|null;costCodeId:string|null}>;
type FamilyRow=Readonly<{id:string;companyId:string;poNumber:string;revisionNo:number;previousRevisionId:string|null;
 scopeKind:string;projectId:string|null;supplierId:string;currencyCode:string|null;cancelledAt:Date|null;
 approvalInstanceId:string|null;approvalInstance:{approvalState:string}|null;submittedAt:Date|null;submittedByUserId:string|null;lines:readonly Line[]}>;
const hold=():never=>{throw Error('XP_BUDGET_CANDIDATE_HOLD');};
const nonblank=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.trim()===v;

export function buildXpBudgetCandidate(companyId:string,orderId:string,family:readonly FamilyRow[],lockedProjectIds:readonly string[]){
 if(!nonblank(companyId)||!nonblank(orderId)||!family.length||!lockedProjectIds.length||
    lockedProjectIds.some(id=>!nonblank(id))||new Set(lockedProjectIds).size!==lockedProjectIds.length)hold();
 const locked=new Set(lockedProjectIds),current=family.at(-1);
 if(!current||current.id!==orderId||current.cancelledAt!==null||current.currencyCode!=='THB'||
    !nonblank(current.poNumber)||!nonblank(current.supplierId))return hold();
 const state=current.approvalInstance?.approvalState;
 if(state==='SUBMITTED'){
  if(!current.approvalInstanceId||!current.submittedAt||!current.submittedByUserId)hold();
 }else if(current.approvalInstance!==null||current.approvalInstanceId!==null||current.submittedAt!==null||current.submittedByUserId!==null)hold();
 const ids=new Set<string>(),lineIds=new Set<string>();
 for(let i=0;i<family.length;i++){
  const row=family[i]!;
  if(!nonblank(row.id)||ids.has(row.id)||row.companyId!==companyId||row.poNumber!==current.poNumber||
     row.scopeKind!=='CONSOLIDATED'||row.projectId!==null||row.supplierId!==current.supplierId||row.currencyCode!==current.currencyCode||
     row.revisionNo!==i||row.previousRevisionId!==(i===0?null:family[i-1]!.id)||!row.lines.length)hold();
  ids.add(row.id);const awards=new Set<string>(),projects=new Set<string>();
  for(const line of row.lines){
   const pid=line.allocationProjectId;
   if(line.allocationCompanyId!==companyId||!nonblank(pid)||!locked.has(pid)||!nonblank(line.id)||lineIds.has(line.id)||
      !nonblank(line.quotationAwardId)||awards.has(line.quotationAwardId))hold();
   lineIds.add(line.id);awards.add(line.quotationAwardId);projects.add(pid!);
  }
  if(projects.size<2)hold(); // existing consolidated submission minimum
 }
 const previous=[...family.slice(0,-1)].reverse().find(row=>row.approvalInstance?.approvalState==='APPROVED');
 if(previous&&previous.cancelledAt!==null)hold();
 return {companyId,poNumber:current.poNumber,orderId:current.id,revisionNo:current.revisionNo,previousApprovedOrderId:previous?.id??null,
  lines:current.lines.map(l=>({orderId:current.id,revisionNo:current.revisionNo,projectId:l.allocationProjectId!,currencyCode:'THB',
   quotationAwardId:l.quotationAwardId,line:{id:l.id,amount:l.amount.toFixed(),wbsId:l.wbsId,costCodeId:l.costCodeId}}))};
}
