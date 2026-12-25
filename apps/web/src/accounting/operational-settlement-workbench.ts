import type {CloseScope,CloseReview} from './operational-close-workbench';
export type SettlementCommand=Readonly<{companyId:string;projectId:string;periodId:string;expectedHandoffPin:string;expectedReviewPin:string|null}>;
const hold=():never=>{throw Error('OPERATIONAL_SETTLEMENT_WORKBENCH_HOLD');};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const shape=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const minor=(v:unknown)=>typeof v==='string'&&/^(0|[1-9][0-9]{0,19})\.[0-9]{2}$/.test(v)?BigInt(v.replace('.','')):hold();
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=10000;
export function pinSettlementCommand(scope:CloseScope,close:CloseReview,projectId:string,expectedReviewPin:string|null):SettlementCommand{
 const p=close.projectReviews.find(p=>p.projectId===projectId);
 if(!p||p.approvedPayments>100||scope.companyId!==close.scope.companyId||!uuid(scope.companyId)||!uuid(scope.userId)||!uuid(projectId)||!uuid(close.scope.periodId)||!hash(p.snapshotPin)||(expectedReviewPin!==null&&!hash(expectedReviewPin)))return hold();
 return {companyId:scope.companyId,projectId,periodId:close.scope.periodId,expectedHandoffPin:p.snapshotPin,expectedReviewPin};
}
export function validateSettlementReview(cmd:SettlementCommand,close:CloseReview,raw:unknown){
 if(!shape(raw,['scope','basis','currencyCode','handoffPin','paymentCount','reconciledPaymentCount','heldPaymentCount','allocationCount','payments','invoices','inbound','outbound','bankSettlementVerified','periodEndBalancesVerified','postingAuthorized','periodCloseAuthorized','reviewPin'])||
 raw.basis!=='PROJECT_PERIOD_PAYMENT_ALLOCATIONS_CURRENT_INVOICE_BALANCES'||raw.currencyCode!=='THB'||raw.handoffPin!==cmd.expectedHandoffPin||!hash(raw.reviewPin)||(cmd.expectedReviewPin!==null&&raw.reviewPin!==cmd.expectedReviewPin)||
 raw.bankSettlementVerified!==false||raw.periodEndBalancesVerified!==false||raw.postingAuthorized!==false||raw.periodCloseAuthorized!==false||!Array.isArray(raw.payments)||raw.payments.length>100||!Array.isArray(raw.invoices)||raw.invoices.length>1000||
 ![raw.paymentCount,raw.reconciledPaymentCount,raw.heldPaymentCount,raw.allocationCount].every(count))return hold();
 const s=raw.scope,p=close.projectReviews.find(p=>p.projectId===cmd.projectId);
 if(!p||!shape(s,['companyId','projectId','periodId','from','through','locked'])||s.companyId!==cmd.companyId||s.projectId!==cmd.projectId||s.periodId!==cmd.periodId||s.from!==close.scope.from||s.through!==close.scope.through||s.locked!==!!close.scope.closedAt||p.snapshotPin!==cmd.expectedHandoffPin||
 raw.payments.length!==p.approvedPayments||raw.paymentCount!==raw.payments.length)return hold();
 const ids=new Set<string>(),allocationIds=new Set<string>(),journalIds=new Set<string>(),byInvoice=new Map<string,{period:bigint;posted:bigint}>();
 const totals={INBOUND:{approved:0n,reconciled:0n,held:0n,posted:0n,unpostedReconciled:0n},OUTBOUND:{approved:0n,reconciled:0n,held:0n,posted:0n,unpostedReconciled:0n}};
 let reconciled=0,held=0;
 const payments=raw.payments.map(r=>{
  if(!shape(r,['paymentId','date','direction','kind','amount','journalState','journalId','status','heldReason','sourcePin','allocations'])||!uuid(r.paymentId)||ids.has(r.paymentId)||!day(r.date)||r.date<close.scope.from||r.date>close.scope.through||
   (r.direction!=='INBOUND'&&r.direction!=='OUTBOUND')||!['AP','AR','OTHER'].includes(String(r.kind))||(r.kind==='AP'&&r.direction!=='OUTBOUND')||(r.kind==='AR'&&r.direction!=='INBOUND')||typeof r.amount!=='string'||
   !['POSTED','NOT_POSTED','UNSUPPORTED_SOURCE'].includes(String(r.journalState))||(r.kind==='OTHER')!==(r.journalState==='UNSUPPORTED_SOURCE')||!Array.isArray(r.allocations)||r.allocations.length>1000)return hold();
  ids.add(r.paymentId);const value=minor(r.amount),t=totals[r.direction];if(value<=0n)return hold();t.approved+=value;
  if(r.journalState==='POSTED'){if(!uuid(r.journalId)||journalIds.has(r.journalId))return hold();journalIds.add(r.journalId);t.posted+=value;}else if(r.journalId!==null)return hold();
  if(r.status==='HELD'){
   if(r.journalState==='POSTED'||r.sourcePin!==null||r.allocations.length||r.heldReason!==(r.kind==='OTHER'?'UNSUPPORTED_PAYMENT_SOURCE':'NO_AP_AR_ALLOCATIONS'))return hold();
   held++;t.held+=value;
  }else if(r.status==='RECONCILED'){
   if(r.kind==='OTHER'||r.heldReason!==null||!hash(r.sourcePin)||!r.allocations.length)return hold();
   reconciled++;t.reconciled+=value;if(r.journalState!=='POSTED')t.unpostedReconciled+=value;
  }else return hold();
  let allocated=0n;const targets=new Set<string>();
  const allocations=r.allocations.map(a=>{
   if(!shape(a,['allocationId','invoiceId','amount'])||!uuid(a.allocationId)||allocationIds.has(a.allocationId)||!uuid(a.invoiceId)||targets.has(a.invoiceId)||typeof a.amount!=='string')return hold();
   const n=minor(a.amount);if(n<=0n)return hold();allocationIds.add(a.allocationId);targets.add(a.invoiceId);allocated+=n;
   const key=String(r.kind)+':'+a.invoiceId,old=byInvoice.get(key)??{period:0n,posted:0n};old.period+=n;if(r.journalState==='POSTED')old.posted+=n;byInvoice.set(key,old);
   return {allocationId:a.allocationId,invoiceId:a.invoiceId,amount:a.amount};
  });
  if(r.status==='RECONCILED'&&allocated!==value)return hold();
  return {paymentId:r.paymentId,date:r.date,direction:r.direction,kind:String(r.kind),amount:r.amount,journalState:String(r.journalState),journalId:r.journalId as string|null,status:String(r.status),heldReason:r.heldReason as string|null,sourcePin:r.sourcePin as string|null,allocations};
 });
 if(journalIds.size!==p.postedPayments||reconciled!==raw.reconciledPaymentCount||held!==raw.heldPaymentCount||allocationIds.size!==raw.allocationCount||reconciled+held!==payments.length)return hold();
 const invoices=raw.invoices.map(i=>{
  if(!shape(i,['invoiceId','kind','basis','invoiceAmount','periodAllocated','postedPeriodAllocated','unpostedPeriodAllocated','otherCurrentApprovedAllocated','currentApprovedAllocated','currentOutstanding','invoiceEvidencePin'])||
   !uuid(i.invoiceId)||(i.kind!=='AP'&&i.kind!=='AR')||(i.kind==='AP'?i.basis!=='APPROVED':!['LEGACY_APPROVED','CONFIRMED_ISSUED'].includes(String(i.basis)))||!hash(i.invoiceEvidencePin))return hold();
  const key=i.kind+':'+i.invoiceId,target=byInvoice.get(key);if(!target)return hold();byInvoice.delete(key);
  const gross=minor(i.invoiceAmount),period=minor(i.periodAllocated),posted=minor(i.postedPeriodAllocated),unposted=minor(i.unpostedPeriodAllocated),other=minor(i.otherCurrentApprovedAllocated),current=minor(i.currentApprovedAllocated),outstanding=minor(i.currentOutstanding);
  if(gross<=0n||period<=0n||period!==target.period||posted!==target.posted||period!==posted+unposted||current!==period+other||gross!==current+outstanding)return hold();
  return {invoiceId:i.invoiceId,kind:i.kind,basis:String(i.basis),invoiceAmount:String(i.invoiceAmount),periodAllocated:String(i.periodAllocated),postedPeriodAllocated:String(i.postedPeriodAllocated),unpostedPeriodAllocated:String(i.unpostedPeriodAllocated),
   otherCurrentApprovedAllocated:String(i.otherCurrentApprovedAllocated),currentApprovedAllocated:String(i.currentApprovedAllocated),currentOutstanding:String(i.currentOutstanding),invoiceEvidencePin:i.invoiceEvidencePin};
 });
 if(byInvoice.size)return hold();
 const summary=(v:unknown,t:typeof totals.INBOUND)=>{
  if(!shape(v,['approved','reconciled','held','posted','unpostedReconciled'])||Object.entries(t).some(([k,n])=>minor(v[k])!==n))return hold();
  return {approved:String(v.approved),reconciled:String(v.reconciled),held:String(v.held),posted:String(v.posted),unpostedReconciled:String(v.unpostedReconciled)};
 };
 return {payments,invoices,reconciledPaymentCount:reconciled,heldPaymentCount:held,allocationCount:allocationIds.size,inbound:summary(raw.inbound,totals.INBOUND),outbound:summary(raw.outbound,totals.OUTBOUND),reviewPin:raw.reviewPin};
}
export type SettlementReview=ReturnType<typeof validateSettlementReview>;
export type SettlementPort=(scope:CloseScope,close:CloseReview,cmd:SettlementCommand)=>Promise<SettlementReview>;
export function createOperationalSettlementPort(request:(path:string,init:RequestInit)=>Promise<unknown>,scope:CloseScope):SettlementPort{
 const identity=Object.freeze({...scope});
 return async(s,close,cmd)=>{
  if(s.companyId!==identity.companyId||s.userId!==identity.userId||cmd.companyId!==identity.companyId||cmd.periodId!==close.scope.periodId)return hold();
  const body=pinSettlementCommand(identity,close,cmd.projectId,cmd.expectedReviewPin);if(body.expectedHandoffPin!==cmd.expectedHandoffPin)return hold();
  const r=await request('/accounting/operational/close/allocations/review',{method:'POST',cache:'no-store',body:JSON.stringify(body)});
  if(!shape(r,['data']))return hold();return validateSettlementReview(body,close,r.data);
 };
}
