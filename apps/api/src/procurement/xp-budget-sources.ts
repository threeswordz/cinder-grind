// Internal raw source snapshot, not a spending decision or an HTTP projection.
// Preserve canonical stored decimal text; never choose a VAT/freight/availability basis.
export type Approval = Readonly<{id:string;companyId:string;entityType:string;entityId:string;approvalState:string;completedAt:Date|null}>;
export type SourceLine = Readonly<{id:string;amount:string;wbsId:string|null;costCodeId:string|null}>;
export type BudgetRevision = Readonly<{id:string;companyId:string;projectId:string;revisionNo:number;currencyCode:string|null;approvalInstanceId:string|null;approvalInstance:Approval|null;lines:readonly SourceLine[]}>;
export type PoLine = SourceLine & Readonly<{allocationCompanyId:string|null;allocationProjectId:string|null;quotationAwardId:string}>;
export type PoRevision = Readonly<{id:string;companyId:string;poNumber:string;revisionNo:number;projectId:string|null;scopeKind:string;currencyCode:string|null;cancelledAt:Date|null;approvalInstanceId:string|null;approvalInstance:Approval|null;lines:readonly PoLine[]}>;
const nonblank=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.trim()===v;
const validDate=(v:unknown):v is Date=>v instanceof Date&&Number.isFinite(v.getTime());
const validRevision=(v:number)=>Number.isSafeInteger(v)&&v>=0;
const validAmount=(v:string,scale:number)=>typeof v==='string'&&new RegExp('^[0-9]+(?:\\.[0-9]{1,'+scale+'})?$').test(v);
const validCurrency=(v:string|null):v is string=>typeof v==='string'&&/^[A-Z]{3}$/.test(v);
const hold=()=>{throw new Error('XP_BUDGET_SOURCE_HOLD');};
function approved(r:{id:string;companyId:string;approvalInstanceId:string|null;approvalInstance:Approval|null},entityType:string){
 const a=r.approvalInstance;
 return !!a&&nonblank(r.approvalInstanceId)&&a.id===r.approvalInstanceId&&a.companyId===r.companyId&&a.entityType===entityType&&a.entityId===r.id&&a.approvalState==='APPROVED'&&validDate(a.completedAt);
}
function unique(v:readonly string[]){return v.every(nonblank)&&new Set(v).size===v.length;}
function lineValid(l:SourceLine,scale:number){return nonblank(l.id)&&validAmount(l.amount,scale)&&(l.wbsId===null||nonblank(l.wbsId))&&(l.costCodeId===null||nonblank(l.costCodeId));}

// Input contains all APPROVED rows for selected budgets and entire affected PO
// families, including cancelled approved successors. Pending drafts are not
// supplied by the canonical reader. Never fall back behind a cancellation.
export function selectXpBudgetSources(companyId:string,projectIds:readonly string[],budgets:readonly BudgetRevision[],orders:readonly PoRevision[]){
 if(!nonblank(companyId)||!projectIds.length||!unique(projectIds))hold();
 const projects=new Set(projectIds), budgetKeys=new Set<string>(), poKeys=new Set<string>(), entityIds=new Set<string>(), lineIds=new Set<string>();
 const currentBudgets=new Map<string,BudgetRevision>(), currentOrders=new Map<string,PoRevision>();
 const affected=new Set<string>();
 for(const r of budgets){
  const k=JSON.stringify([r.projectId,r.revisionNo]);
  if(r.companyId!==companyId||!projects.has(r.projectId)||!nonblank(r.id)||entityIds.has(r.id)||!validRevision(r.revisionNo)||!validCurrency(r.currencyCode)||!approved(r,'BUDGET_REVISION')||budgetKeys.has(k)||!r.lines.length)hold();
  budgetKeys.add(k);entityIds.add(r.id);
  for(const l of r.lines){if(!lineValid(l,4)||lineIds.has(l.id))hold();lineIds.add(l.id);}
  const old=currentBudgets.get(r.projectId);if(!old||r.revisionNo>old.revisionNo)currentBudgets.set(r.projectId,r);
 }
 if(currentBudgets.size!==projects.size)hold();
 const familyShape=new Map<string,string>();
 for(const r of orders){
  const k=JSON.stringify([r.poNumber,r.revisionNo]);
  if(r.companyId!==companyId||!nonblank(r.id)||entityIds.has(r.id)||!nonblank(r.poNumber)||!validRevision(r.revisionNo)||!validCurrency(r.currencyCode)||!approved(r,'PURCHASE_ORDER')||poKeys.has(k)||!r.lines.length||(r.cancelledAt!==null&&!validDate(r.cancelledAt)))hold();
  poKeys.add(k);entityIds.add(r.id);
  if(r.scopeKind==='SINGLE_PROJECT'? !nonblank(r.projectId):r.scopeKind!=='CONSOLIDATED'||r.projectId!==null)hold();
  const shape=JSON.stringify([r.scopeKind,r.projectId,r.currencyCode]);
  if(familyShape.has(r.poNumber)&&familyShape.get(r.poNumber)!==shape)hold();familyShape.set(r.poNumber,shape);
  const awards=new Set<string>(), rowProjects=new Set<string>();
  for(const l of r.lines){
   if(!lineValid(l,8)||lineIds.has(l.id)||!nonblank(l.quotationAwardId)||awards.has(l.quotationAwardId))hold();
   lineIds.add(l.id);awards.add(l.quotationAwardId);
   const pid=r.scopeKind==='SINGLE_PROJECT'?r.projectId:l.allocationProjectId;
   if(!nonblank(pid)||(r.scopeKind==='SINGLE_PROJECT'?(l.allocationCompanyId!==null||l.allocationProjectId!==null):l.allocationCompanyId!==companyId))hold();
   rowProjects.add(pid!);affected.add(pid!);
  }
  if(r.scopeKind==='CONSOLIDATED'&&rowProjects.size<2)hold();
  const old=currentOrders.get(r.poNumber);if(!old||r.revisionNo>old.revisionNo)currentOrders.set(r.poNumber,r);
 }
 // One award must not fund two current commitments, even across different POs.
 const usedAwards=new Set<string>();
 const commitments:Array<{orderId:string;revisionNo:number;projectId:string;currencyCode:string;line:SourceLine;quotationAwardId:string}>=[];
 for(const r of currentOrders.values()){
  if(r.cancelledAt!==null)continue;
  for(const l of r.lines){
   if(usedAwards.has(l.quotationAwardId))hold();usedAwards.add(l.quotationAwardId);
   const pid=(r.scopeKind==='SINGLE_PROJECT'?r.projectId:l.allocationProjectId)!;
   if(!projects.has(pid))continue;
   commitments.push({orderId:r.id,revisionNo:r.revisionNo,projectId:pid,currencyCode:r.currencyCode!,quotationAwardId:l.quotationAwardId,line:{id:l.id,amount:l.amount,wbsId:l.wbsId,costCodeId:l.costCodeId}});
  }
 }
 const familyHeads=[...currentOrders.values()].map(r=>({poNumber:r.poNumber,orderId:r.id,revisionNo:r.revisionNo,cancelled:r.cancelledAt!==null,currencyCode:r.currencyCode!,lineCount:r.lines.length,approvalInstanceId:r.approvalInstanceId!})).sort((a,b)=>a.poNumber.localeCompare(b.poNumber));
 return {familyHeads,budgets:[...currentBudgets.values()].sort((a,b)=>a.projectId.localeCompare(b.projectId)),commitments:commitments.sort((a,b)=>a.line.id.localeCompare(b.line.id)),affectedProjectIds:[...affected].sort(),completeBudgetAvailability:false as const};
}
