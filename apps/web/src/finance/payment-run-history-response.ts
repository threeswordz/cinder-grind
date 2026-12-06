// Keep corrupt or wrong-Project transport data out of the payment review panel.
export type PaymentRunHistory = {
  projectId:string;
  hasMore:boolean;
  runs:{id:string;submittedAt:string;workflowCode:string;members:{paymentId:string;paymentNumber:string;amount:string;currencyCode:'THB';state:string}[]}[];
};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const shape=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const invalid=():never=>{throw Error('PAYMENT_RUN_HISTORY_INVALID');};
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=max;
const validId=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const validDate=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
export function parsePaymentRunHistory(raw:unknown,expectedProjectId:string,after?:string):{data:PaymentRunHistory}{
 if(after!==undefined&&!validId(after))return invalid();
 if(!shape(raw,['data'])||!shape(raw.data,['projectId','hasMore','runs']))return invalid();
 const d=raw.data;
 if(!validId(d.projectId)||d.projectId!==expectedProjectId||typeof d.hasMore!=='boolean'||!Array.isArray(d.runs)||d.runs.length>20||(d.hasMore&&d.runs.length!==20))return invalid();
 const groupIds=new Set<string>(),paymentIds=new Set<string>();const runs:PaymentRunHistory['runs']=[];
 let priorTime=Infinity;
 for(const r of d.runs){
  if(!shape(r,['id','submittedAt','workflowCode','members'])||!validId(r.id)||r.id===after||groupIds.has(r.id)||!validDate(r.submittedAt)||!text(r.workflowCode,80)||!Array.isArray(r.members)||r.members.length<1||r.members.length>25)return invalid();
  // Database timestamps can be more precise than serialized JS milliseconds.
  // Reject increasing time, not UUID order within the same serialized millisecond.
  const time=Date.parse(r.submittedAt);if(time>priorTime)return invalid();priorTime=time;
  groupIds.add(r.id);
  const members:PaymentRunHistory['runs'][number]['members']=[];
  for(const m of r.members){
   if(!shape(m,['paymentId','paymentNumber','amount','currencyCode','state'])||!validId(m.paymentId)||paymentIds.has(m.paymentId)||!text(m.paymentNumber,120)||typeof m.amount!=='string'||!/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/.test(m.amount)||!/[1-9]/.test(m.amount)||m.currencyCode!=='THB'||typeof m.state!=='string'||!['SUBMITTED','APPROVED','REJECTED','CANCELLED'].includes(m.state))return invalid();
   paymentIds.add(m.paymentId);members.push({paymentId:m.paymentId,paymentNumber:m.paymentNumber,amount:m.amount,currencyCode:m.currencyCode,state:m.state});
  }
  runs.push({id:r.id,submittedAt:r.submittedAt,workflowCode:r.workflowCode,members});
 }
 return {data:{projectId:d.projectId,hasMore:d.hasMore,runs}};
}

/** Current-state amounts of the selected recorded submission group only.
 * Rejected/cancelled members remain historical amounts, never settlement. */
export function summarizeRecordedPaymentGroup(members:readonly PaymentRunHistory['runs'][number]['members'][number][]) {
 if(!Array.isArray(members)||members.length<1||members.length>25)return null;
 const seen=new Set<string>();
 const states=['SUBMITTED','APPROVED','REJECTED','CANCELLED'] as const;
 const totals=new Map<string,{count:number;minor:bigint}>(states.map(state=>[state,{count:0,minor:0n}]));
 let sum=0n;
 for(const member of members){
  if(!member||!validId(member.paymentId)||seen.has(member.paymentId)||member.currencyCode!=='THB'||typeof member.amount!=='string'||!/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/.test(member.amount))return null;
  const t=totals.get(member.state);if(!t)return null;
  const [whole,fraction='']=member.amount.split('.');
  const minor=BigInt(whole!)*100n+BigInt(fraction.padEnd(2,'0'));
  if(minor<=0n)return null;
  seen.add(member.paymentId);t.count++;t.minor+=minor;sum+=minor;
 }
 const format=(v:bigint)=>`${v/100n}.${(v%100n).toString().padStart(2,'0')}`;
 return {count:members.length,amount:format(sum),states:states.map(state=>{const t=totals.get(state)!;return {state,count:t.count,amount:format(t.minor)};})};
}
