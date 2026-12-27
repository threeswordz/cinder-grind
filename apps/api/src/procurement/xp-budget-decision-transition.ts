// Bounded post-decision invariant over canonical D02 evidence, under the
// same project writer fence as the domain decision. No rounding/Number math.
type Exposure = Readonly<{approvedBudget:string;recognizedActual:string;remainingCommitment:string;pendingReservation:string;exposure:string}>;
type Project = Exposure & Readonly<{projectId:string;categories:readonly (Exposure & {category:string})[]}>;
type Decision = 'REJECTION'|'CANCELLATION'|'AMENDMENT_APPROVAL';
function amount(value: string): [bigint,number] | null {
 if(typeof value!=='string'||value.length>100||!/^\d+(?:\.\d+)?$/.test(value))return null;
 const [whole,fraction='']=value.split('.');
 return [BigInt(whole+fraction),fraction.length];
}
function compare(a:string,b:string):number|null {
 const x=amount(a),y=amount(b);
 if(!x||!y)return null;
 const scale=Math.max(x[1],y[1]);
 const left=x[0]*10n**BigInt(scale-x[1]),right=y[0]*10n**BigInt(scale-y[1]);
 return left===right?0:left>right?1:-1;
}
// Reconcile every observed exposure independently. A forged/stale total or
// dropped category cannot legitimize a replacement even when it decreases.
function sumsTo(values:readonly string[],total:string):boolean {
 const parts=[...values,total].map(amount);
 if(parts.some(p=>p===null))return false;
 const scale=Math.max(...parts.map(p=>p![1]));
 const exact=parts.map(p=>p![0]*10n**BigInt(scale-p![1]));
 return exact.slice(0,-1).reduce((sum,n)=>sum+n,0n)===exact.at(-1);
}
const fields=['approvedBudget','recognizedActual','remainingCommitment','pendingReservation','exposure'] as const;
function consistent(e:Exposure):boolean {
 return sumsTo([e.recognizedActual,e.remainingCommitment,e.pendingReservation],e.exposure)&&
  compare(e.exposure,e.approvedBudget)!==null&&compare(e.exposure,e.approvedBudget)!<=0;
}
function complete(p:Project):boolean {
 return !!p.projectId&&p.categories.length>0&&consistent(p)&&
  p.categories.every(c=>!!c.category&&consistent(c))&&
  fields.every(f=>sumsTo(p.categories.map(c=>c[f]),p[f]));
}
const same=(a:string,b:string)=>compare(a,b)===0;
const nonincrease=(a:string,b:string)=>{const c=compare(a,b);return c!==null&&c<=0;};
function admissible(before:Exposure,after:Exposure,decision:Decision){
 return same(before.approvedBudget,after.approvedBudget)&&same(before.recognizedActual,after.recognizedActual)&&
  nonincrease(after.pendingReservation,before.pendingReservation)&&nonincrease(after.exposure,before.exposure)&&
  (decision==='REJECTION'?same(before.remainingCommitment,after.remainingCommitment):
   decision==='CANCELLATION'?nonincrease(after.remainingCommitment,before.remainingCommitment):
   compare(after.remainingCommitment,before.remainingCommitment)!==null);
}
export function validD02DecisionTransition(before:readonly Project[],after:readonly Project[],decision:Decision):boolean{
 if(!['REJECTION','CANCELLATION','AMENDMENT_APPROVAL'].includes(decision)||!before.length||before.length!==after.length||
  new Set(before.map(p=>p.projectId)).size!==before.length||new Set(after.map(p=>p.projectId)).size!==after.length)return false;
 return before.every(prior=>{
  const next=after.find(p=>p.projectId===prior.projectId);
  return !!next&&complete(prior)&&complete(next)&&admissible(prior,next,decision)&&prior.categories.length===next.categories.length&&
   new Set(prior.categories.map(c=>c.category)).size===prior.categories.length&&
   new Set(next.categories.map(c=>c.category)).size===next.categories.length&&prior.categories.every(c=>{
    const row=next.categories.find(r=>r.category===c.category);
    return !!row&&admissible(c,row,decision);
   });
 });
}

// Match the monetary source family, not only the aggregate exposure. An
// unrelated PO must not release capacity to make a target decision appear safe.
type FamilyHead = Readonly<{poNumber:string;orderId:string;revisionNo:number;cancelled:boolean;currencyCode:string;lineCount:number;approvalInstanceId:string}>;
type Commitment = Readonly<{orderId:string;revisionNo:number;projectId:string;currencyCode:string;quotationAwardId:string;line:Readonly<{id:string;amount:string;wbsId:string|null;costCodeId:string|null}>}>;
type FamilySnapshot = Readonly<{familyHeads:readonly FamilyHead[];commitments:readonly Commitment[];affectedProjectIds:readonly string[]}>;
type PoDecisionSnapshot = FamilySnapshot & Readonly<{budgets:readonly unknown[]}>;
export function validD02PoFamilyTransition(before:PoDecisionSnapshot,after:PoDecisionSnapshot,targetId:string,decision:'CANCELLATION'|'AMENDMENT_APPROVAL'):boolean {
 // A decision cannot replace the selected Cost BOQ, its reciprocal approval,
 // or its line evidence even when the resulting budget total is identical.
 if(!Array.isArray(before.budgets)||!before.budgets.length||!Array.isArray(after.budgets)||
    JSON.stringify(before.budgets)!==JSON.stringify(after.budgets))return false;
 const target=after.familyHeads.find(h=>h.orderId===targetId);
 if(!targetId||!target||before.familyHeads.length!==after.familyHeads.length||
    new Set(before.familyHeads.map(h=>h.poNumber)).size!==before.familyHeads.length||
    new Set(after.familyHeads.map(h=>h.poNumber)).size!==after.familyHeads.length||
    new Set(before.familyHeads.map(h=>h.orderId)).size!==before.familyHeads.length||
    new Set(after.familyHeads.map(h=>h.orderId)).size!==after.familyHeads.length)return false;
 const prior=before.familyHeads.find(h=>h.poNumber===target.poNumber);
 if(!prior||prior.cancelled||prior.currencyCode!==target.currencyCode||target.currencyCode!=='THB')return false;
 const sameRows=(a:readonly unknown[],b:readonly unknown[])=>JSON.stringify(a.map(v=>JSON.stringify(v)).sort())===JSON.stringify(b.map(v=>JSON.stringify(v)).sort());
 if(!sameRows(before.affectedProjectIds,after.affectedProjectIds)||
    !sameRows(before.familyHeads.filter(h=>h.poNumber!==target.poNumber),after.familyHeads.filter(h=>h.poNumber!==target.poNumber))||
    !sameRows(before.commitments.filter(c=>c.orderId!==prior.orderId),after.commitments.filter(c=>c.orderId!==targetId)))return false;
 const oldLines=before.commitments.filter(c=>c.orderId===prior.orderId),newLines=after.commitments.filter(c=>c.orderId===targetId);
 const validLines=(lines:readonly Commitment[],head:FamilyHead,projects:readonly string[]) =>
  new Set(lines.map(c=>c.quotationAwardId)).size===lines.length&&
  new Set(lines.map(c=>c.line.id)).size===lines.length&&
  lines.every(c=>!!c.quotationAwardId&&!!c.line.id&&projects.includes(c.projectId)&&
    c.revisionNo===head.revisionNo&&c.currencyCode===head.currencyCode&&amount(c.line.amount)!==null);
 if(!oldLines.length||oldLines.length!==prior.lineCount||
    !validLines(oldLines,prior,before.affectedProjectIds)||
    !validLines(newLines,target,after.affectedProjectIds))return false;
 if(decision==='CANCELLATION')return target.cancelled&&target.orderId===prior.orderId&&target.revisionNo===prior.revisionNo&&
    target.approvalInstanceId===prior.approvalInstanceId&&target.lineCount===prior.lineCount&&newLines.length===0;
 if(decision!=='AMENDMENT_APPROVAL'||target.cancelled||target.orderId===prior.orderId||target.revisionNo!==prior.revisionNo+1||
    target.approvalInstanceId===prior.approvalInstanceId||newLines.length!==target.lineCount||!newLines.length)return false;
 // The existing bounded D02 contract holds removed or remapped lineage;
 // retain that rule here and tie each old award to its new revision.
 return oldLines.every(old=>{
   const next=newLines.find(n=>n.quotationAwardId===old.quotationAwardId);
   return !!next&&old.projectId===next.projectId&&old.currencyCode===next.currencyCode&&
     old.line.wbsId===next.line.wbsId&&old.line.costCodeId===next.line.costCodeId;
 });
}

// A selected PO decision must not alter exposure in unrelated Projects or
// cost categories. The canonical totals check still governs target categories.
export function validD02PoDecisionScope(before:PoDecisionSnapshot,after:PoDecisionSnapshot,
 beforeEvidence:readonly Project[],afterEvidence:readonly Project[],targetId:string,
 decision:'CANCELLATION'|'AMENDMENT_APPROVAL'):boolean {
 if(!validD02PoFamilyTransition(before,after,targetId,decision)||
    !validD02DecisionTransition(beforeEvidence,afterEvidence,decision))return false;
 const target=after.familyHeads.find(h=>h.orderId===targetId)!;
 const prior=before.familyHeads.find(h=>h.poNumber===target.poNumber)!;
 const scope=new Map<string,Set<string>>();
 for(const row of [...before.commitments.filter(c=>c.orderId===prior.orderId),
   ...after.commitments.filter(c=>c.orderId===targetId)]){
   if(!row.line.wbsId||!row.line.costCodeId)return false;
   const categories=scope.get(row.projectId)??new Set<string>();
   categories.add(JSON.stringify([row.line.wbsId,row.line.costCodeId]));
   scope.set(row.projectId,categories);
 }
 if([...scope].some(([id,categories])=>{
   const project=beforeEvidence.find(p=>p.projectId===id);
   return !project||[...categories].some(c=>!project.categories.some(r=>r.category===c));
 }))return false;
 return beforeEvidence.every(a=>{
   const b=afterEvidence.find(p=>p.projectId===a.projectId)!;
   const categories=scope.get(a.projectId);
   if(!categories)return fields.every(f=>same(a[f],b[f]));
   return a.categories.every(x=>categories.has(x.category)||
     fields.every(f=>same(x[f],b.categories.find(y=>y.category===x.category)![f])));
 });
}

// The canonical reader returns only selected approved families, commitments
// and reviewed budget revisions, in deterministic order. A rejected pending
// revision must never be an approved source or change any of those rows.
export function validD02PoRejectionTransition(before:FamilySnapshot,after:FamilySnapshot,targetId:string):boolean {
 return !!targetId && !before.familyHeads.some(h=>h.orderId===targetId) &&
  !after.familyHeads.some(h=>h.orderId===targetId) &&
  !before.commitments.some(c=>c.orderId===targetId) && !after.commitments.some(c=>c.orderId===targetId) &&
  JSON.stringify(before)===JSON.stringify(after);
}

// A submitted, reviewed and fully mapped certification is inside the
// existing approved WO remaining commitment. The held reader corroborates
// its exact claim-line allocation and the ceiling; it cannot create or
// release exposure as a side effect of submission.
export function validD02CoveredCertificationSubmission(before:readonly Project[],after:readonly Project[]):boolean {
 if(!validD02DecisionTransition(before,after,'REJECTION'))return false;
 return before.every(p=>{
  const n=after.find(x=>x.projectId===p.projectId)!;
  return fields.every(f=>same(p[f],n[f]))&&p.categories.every(c=>{
   const next=n.categories.find(x=>x.category===c.category)!;
   return fields.every(f=>same(c[f],next[f]));
  });
 });
}

// Final reviewed revision can change ONLY the selected Cost BOQ limit. A
// moved/deleted spend category cannot be hidden behind a different aggregate.
// New/removed zero-exposure categories may appear in a reviewed revision.
type RevisionPin=Readonly<{id:string;projectId:string;revisionNo:number;currencyCode:string|null}>;
type RevisionSnapshot=FamilySnapshot&Readonly<{budgets:readonly RevisionPin[]}>;
export function validD06ReviewedBudgetRevision(before:RevisionSnapshot,after:RevisionSnapshot,
 beforeEvidence:readonly Project[],afterEvidence:readonly Project[],targetId:string):boolean {
 const target=after.budgets.find(r=>r.id===targetId);
 const prior=target&&before.budgets.find(r=>r.projectId===target.projectId);
 if(!target||!prior||target.id===prior.id||target.currencyCode!=='THB'||prior.currencyCode!=='THB'||
   !Number.isSafeInteger(target.revisionNo)||!Number.isSafeInteger(prior.revisionNo)||target.revisionNo<=prior.revisionNo||
   before.budgets.length!==after.budgets.length||
   new Set(before.budgets.map(r=>r.projectId)).size!==before.budgets.length||
   new Set(after.budgets.map(r=>r.projectId)).size!==after.budgets.length)return false;
 const stable=(x:unknown,y:unknown)=>JSON.stringify(x)===JSON.stringify(y);
 if(!stable(before.familyHeads,after.familyHeads)||!stable(before.commitments,after.commitments)||
   !stable(before.affectedProjectIds,after.affectedProjectIds)||
   !stable(before.budgets.filter(r=>r.projectId!==target.projectId),after.budgets.filter(r=>r.projectId!==target.projectId)))return false;
 if(!beforeEvidence.length||beforeEvidence.length!==afterEvidence.length||
   new Set(beforeEvidence.map(r=>r.projectId)).size!==beforeEvidence.length||
   new Set(afterEvidence.map(r=>r.projectId)).size!==afterEvidence.length||
   !beforeEvidence.some(r=>r.projectId===target.projectId))return false;
 const exposureFields=['recognizedActual','remainingCommitment','pendingReservation','exposure'] as const;
 const zeroExposure=(r:Exposure)=>exposureFields.every(f=>same(r[f],'0'));
 return beforeEvidence.every(a=>{
  const b=afterEvidence.find(r=>r.projectId===a.projectId);
  if(!b||!complete(a)||!complete(b)||
   new Set(a.categories.map(r=>r.category)).size!==a.categories.length||
   new Set(b.categories.map(r=>r.category)).size!==b.categories.length)return false;
  if(a.projectId!==target.projectId)return validD02CoveredCertificationSubmission([a],[b]);
  if(!exposureFields.every(f=>same(a[f],b[f])))return false;
  return a.categories.every(x=>{
   const y=b.categories.find(r=>r.category===x.category);
   return y?exposureFields.every(f=>same(x[f],y[f])):zeroExposure(x);
  })&&b.categories.every(y=>a.categories.some(x=>x.category===y.category)||zeroExposure(y));
 });
}

// Covered certification decisions must exchange precisely the reviewed
// work-order allocation for actual cost (approval), or leave all exposure
// unchanged (rejection). No release or change of other source/category.
export function validD04MappedCertificationDecision(before:readonly Project[],after:readonly Project[],
 targetProject:string,gross:string,allocations:readonly {category:string;amount:string}[],decision:'APPROVE'|'REJECT'):boolean {
 if(!targetProject||!allocations.length||!['APPROVE','REJECT'].includes(decision)||
   !sumsTo(allocations.map(r=>r.amount),gross)||new Set(allocations.map(r=>r.category)).size!==allocations.length||
   allocations.some(r=>!r.category)||!before.some(r=>r.projectId===targetProject)||
   before.length!==after.length||new Set(before.map(r=>r.projectId)).size!==before.length||
   new Set(after.map(r=>r.projectId)).size!==after.length)return false;
 const exchange=(a:Exposure,b:Exposure,value:string)=>same(a.approvedBudget,b.approvedBudget)&&
  same(a.pendingReservation,b.pendingReservation)&&same(a.exposure,b.exposure)&&
  sumsTo([a.recognizedActual,value],b.recognizedActual)&&sumsTo([b.remainingCommitment,value],a.remainingCommitment);
 return before.every(a=>{
  const b=after.find(r=>r.projectId===a.projectId);
  if(!b||!complete(a)||!complete(b)||
   new Set(a.categories.map(r=>r.category)).size!==a.categories.length||
   new Set(b.categories.map(r=>r.category)).size!==b.categories.length||a.categories.length!==b.categories.length)return false;
  if(a.projectId!==targetProject)return validD02CoveredCertificationSubmission([a],[b]);
  if(!allocations.every(r=>a.categories.some(c=>c.category===r.category)))return false;
  if(decision==='REJECT')return validD02CoveredCertificationSubmission([a],[b]);
  return exchange(a,b,gross)&&a.categories.every(x=>{
   const y=b.categories.find(r=>r.category===x.category);
   return !!y&&exchange(x,y,allocations.find(r=>r.category===x.category)?.amount??'0');
  });
 });
}

// D04 release: the target alone may leave. "before" carries the categories
// already computed WITHOUT the target, so an exact match afterwards proves no
// other agreement, work order, certification or category moved with it. The
// canonical report totals must shift by precisely the retained target value.
type ReleaseView=Readonly<{projectId:string;actual:string;remaining:string;otherExposure:string;
 categories:readonly Readonly<{category:string;actual:string;remaining:string}>[]}>;
export function validD04SubcontractRelease(before:readonly ReleaseView[],after:readonly ReleaseView[],
 target:Readonly<{projectId:string;actual:string;released:string;restored:string}>):boolean {
 const unique=(rows:readonly string[])=>new Set(rows).size===rows.length;
 const balance=(a:string,plus:string,b:string,also:string)=>{
  const parts=[a,plus,b,also].map(amount);
  if(parts.some(p=>p===null))return false;
  const scale=Math.max(...parts.map(p=>p![1]));
  const exact=parts.map(p=>p![0]*10n**BigInt(scale-p![1]));
  return (exact[0]!+exact[1]!)===(exact[2]!+exact[3]!);
 };
 if(!target.projectId||before.length!==after.length||!unique(before.map(p=>p.projectId))||!unique(after.map(p=>p.projectId))||
   !before.some(p=>p.projectId===target.projectId))return false;
 return before.every(a=>{
  const b=after.find(p=>p.projectId===a.projectId);
  if(!b||a.otherExposure!==b.otherExposure||a.categories.length!==b.categories.length||
   !unique(a.categories.map(c=>c.category))||!unique(b.categories.map(c=>c.category))||
   !sumsTo(b.categories.map(c=>c.actual),b.actual)||!sumsTo(b.categories.map(c=>c.remaining),b.remaining)||
   !a.categories.every(c=>{const row=b.categories.find(r=>r.category===c.category);
    return !!row&&same(c.actual,row.actual)&&same(c.remaining,row.remaining);}))return false;
  const shift=a.projectId===target.projectId?target:{actual:'0',released:'0',restored:'0'};
  return balance(a.actual,'0',b.actual,shift.actual)&&balance(a.remaining,shift.restored,b.remaining,shift.released);
 });
}
