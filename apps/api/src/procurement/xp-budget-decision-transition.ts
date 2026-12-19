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
