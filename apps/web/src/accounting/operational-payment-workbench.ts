type Scope=Readonly<{companyId:string;projectId:string;userId:string}>;
type Direction='INBOUND'|'OUTBOUND';
type Choice=Readonly<{paymentId:string;direction:Direction}>;
type Selection=Choice&Readonly<{companyId:string;projectId:string}>;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const hold=():never=>{throw Error('OPERATIONAL_PAYMENT_WORKBENCH_HOLD');};
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>record(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const amt=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9]\d{0,19})\.\d{2}$/.test(v);
const minor=(v:unknown)=>{if(!amt(v))return hold();return BigInt(v.replace('.',''));};
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
export const paymentCapabilities=(permissions:readonly string[])=>{
 const preview=['accounting.operational.preview','finance.payment.view','finance.ap.view','finance.ar.view'].every(p=>permissions.includes(p));
 return {preview,post:preview&&permissions.includes('accounting.operational.post')};
};
export function pinPaymentChoices(scope:Scope,choices:readonly Choice[]){
 if(![scope.companyId,scope.projectId,scope.userId].every(uuid)||!Array.isArray(choices)||choices.length<1||choices.length>20||new Set(choices.map(c=>c.paymentId)).size!==choices.length)return hold();
 return Object.freeze(choices.map(c=>{
  if(!uuid(c.paymentId)||!['INBOUND','OUTBOUND'].includes(c.direction))return hold();
  return Object.freeze({companyId:scope.companyId,projectId:scope.projectId,paymentId:c.paymentId,direction:c.direction});
 }).sort((a,b)=>a.paymentId<b.paymentId?-1:a.paymentId>b.paymentId?1:0));
}
function member(s:Selection,p:unknown){
 if(!record(p)||p.companyId!==s.companyId||p.projectId!==s.projectId||p.paymentId!==s.paymentId||p.direction!==s.direction||
 p.sourceEventKey!=='OPERATIONAL_PAYMENT:'+s.paymentId||p.sourceType!=='OPERATIONAL_PAYMENT_APPROVED'||p.currencyCode!=='THB'||p.bankSettlementVerified!==false||
 !uuid(p.periodId)||!uuid(p.ruleRevisionId)||!day(p.postingDate)||!hash(p.reviewPin)||!hash(p.ruleDigest)||!amt(p.totalDebit)||p.totalDebit!==p.totalCredit||minor(p.totalDebit)<=0n)return hold();
 const lines=p.lines;
 if(!Array.isArray(lines)||lines.length!==2||lines.some((l,i)=>!exact(l,['accountId','projectId','side','amount'])||!uuid(l.accountId)||l.projectId!==s.projectId||l.side!==(i?'CREDIT':'DEBIT')||l.amount!==p.totalDebit)||lines[0].accountId===lines[1].accountId)return hold();
 if(!Array.isArray(p.allocationPins)||!Array.isArray(p.invoiceBalances)||!p.allocationPins.length||p.allocationPins.length!==p.invoiceBalances.length)return hold();
 const allocations=new Map<string,string>(),allocationIds=new Set<string>();let sum=0n;
 for(const a of p.allocationPins){
  if(!exact(a,['allocationId','invoiceId','amount'])||!uuid(a.allocationId)||!uuid(a.invoiceId)||!amt(a.amount)||minor(a.amount)<=0n||allocations.has(a.invoiceId)||allocationIds.has(a.allocationId))return hold();
  allocations.set(a.invoiceId,a.amount);allocationIds.add(a.allocationId);sum+=minor(a.amount);
 }
 const balances=p.invoiceBalances.map(b=>{
  if(!exact(b,['invoiceId','invoiceAmount','selectedPaymentAllocated','otherApprovedAllocated','approvedAllocated','outstandingAmount'])||
   !uuid(b.invoiceId)||allocations.get(b.invoiceId)!==b.selectedPaymentAllocated||
   minor(b.selectedPaymentAllocated)+minor(b.otherApprovedAllocated)!==minor(b.approvedAllocated)||minor(b.approvedAllocated)+minor(b.outstandingAmount)!==minor(b.invoiceAmount))return hold();
  allocations.delete(b.invoiceId);return {invoiceId:b.invoiceId,selected:String(b.selectedPaymentAllocated),outstanding:String(b.outstandingAmount)};
 });
 if(allocations.size||sum!==minor(p.totalDebit))return hold();
 return Object.freeze({paymentId:s.paymentId,direction:s.direction,periodId:p.periodId,postingDate:p.postingDate,ruleRevisionId:p.ruleRevisionId,ruleDigest:p.ruleDigest,reviewPin:p.reviewPin,amount:p.totalDebit,
  debitAccountId:lines[0].accountId as string,creditAccountId:lines[1].accountId as string,balances:Object.freeze(balances)});
}
export function validatePaymentPreview(selections:readonly Selection[],raw:unknown){
 if(!record(raw)||raw.journalPosted!==false||raw.bankSettlementVerified!==false)return hold();
 const batch=selections.length>1;
 if(raw.state!==(batch?'BATCH_READY_FOR_REVIEW':'READY_FOR_REVIEW'))return hold();
 const first=selections[0]!;
 const payload=batch?raw.payments:[raw];
 if(!Array.isArray(payload)||payload.length!==selections.length||!uuid(raw.periodId)||raw.companyId!==first.companyId||raw.projectId!==first.projectId||
 raw.currencyCode!=='THB'||!amt(raw.totalDebit)||raw.totalDebit!==raw.totalCredit)return hold();
 const members=selections.map(s=>member(s,payload.find(p=>record(p)&&p.paymentId===s.paymentId)));
 if(members.some(m=>m.periodId!==raw.periodId)||members.reduce((n,m)=>n+minor(m.amount),0n)!==minor(raw.totalDebit))return hold();
 const reviewPin=batch?raw.batchReviewPin:raw.reviewPin;if(!hash(reviewPin))return hold();
 return Object.freeze({selections:Object.freeze(selections.map(s=>Object.freeze({...s}))),reviewPin,periodId:raw.periodId,total:raw.totalDebit,members:Object.freeze(members),batch});
}
export type PaymentReview=ReturnType<typeof validatePaymentPreview>;
export function validatePaymentReceipt(review:PaymentReview,raw:unknown){
 if(!record(raw)||raw.bankSettlementVerified!==false)return hold();
 const replay=raw.state===(review.batch?'BATCH_REPLAYED':'REPLAYED');
 if(!replay&&raw.state!==(review.batch?'BATCH_POSTED':'POSTED'))return hold();
 if(review.batch&&(raw.companyId!==review.selections[0]!.companyId||raw.projectId!==review.selections[0]!.projectId||raw.periodId!==review.periodId||
 raw.batchReviewPin!==review.reviewPin||raw.totalDebit!==review.total||raw.totalCredit!==review.total||raw.currencyCode!=='THB'))return hold();
 const payload=review.batch?raw.payments:[raw];
 if(!Array.isArray(payload)||payload.length!==review.members.length)return hold();
 const journalIds=review.members.map(m=>{
  const p=payload.find(p=>record(p)&&p.paymentId===m.paymentId);
  if(!record(p)||!uuid(p.journalId)||p.state!==(replay?'REPLAYED':'POSTED')||p.bankSettlementVerified!==false||
   p.reviewPin!==m.reviewPin||p.ruleDigest!==m.ruleDigest||p.ruleRevisionId!==m.ruleRevisionId||p.periodId!==m.periodId||p.postingDate!==m.postingDate||
   p.sourceEventKey!=='OPERATIONAL_PAYMENT:'+m.paymentId||(review.batch?p.batchReviewPin!==review.reviewPin:Object.hasOwn(p,'batchReviewPin')))return hold();
  return p.journalId;
 });
 if(new Set(journalIds).size!==journalIds.length)return hold();
 return Object.freeze({replay,journalIds:Object.freeze(journalIds)});
}
type Request=(path:string,init:RequestInit)=>Promise<unknown>;
export function createOperationalPaymentPort(request:Request,identity:Scope){
 const scope=Object.freeze({...identity});
 const scoped=(s:Scope)=>{if(s.companyId!==scope.companyId||s.projectId!==scope.projectId||s.userId!==scope.userId)return hold();};
 const invoke=async(route:string,body:object)=>{
  const raw=await request('/accounting/operational/payments/'+route,{method:'POST',cache:'no-store',body:JSON.stringify(body)});
  if(!exact(raw,['data']))return hold();return raw.data;
 };
 return {preview:async(s:Scope,choices:readonly Choice[])=>{
  scoped(s);const selections=pinPaymentChoices(scope,choices),batch=selections.length>1;
  return validatePaymentPreview(selections,await invoke(batch?'batch/preview':'preview',batch?{selections}:{selection:selections[0]}));
 },post:async(s:Scope,r:PaymentReview)=>{
  scoped(s);const selections=pinPaymentChoices(scope,r.selections);
  if(!hash(r.reviewPin)||r.batch!==(selections.length>1)||r.selections.some(selection=>selection.companyId!==scope.companyId||selection.projectId!==scope.projectId))return hold();
  return validatePaymentReceipt(r,await invoke(r.batch?'batch/post':'post',r.batch?{selections,expectedBatchReviewPin:r.reviewPin}:{selection:selections[0],expectedReviewPin:r.reviewPin}));
 }};
}
export type PaymentScope=Scope;
export type PaymentChoice=Choice;
export type PaymentPort=ReturnType<typeof createOperationalPaymentPort>;
