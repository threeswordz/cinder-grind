import {createHash} from 'node:crypto';
import {postingUuid} from './operational-gl-policy';
import {satangText,thbSatang} from './ledger-contract';
import {reconcileCanonicalPaymentSettlement} from './settlement-draft-preview';
import type {readCanonicalPaymentSettlementSource} from './settlement-draft-reader';
import type {buildOperationalPaymentHandoff} from './operational-payment-handoff';

type Handoff=ReturnType<typeof buildOperationalPaymentHandoff>;
type Source=Awaited<ReturnType<typeof readCanonicalPaymentSettlementSource>>;
export type AllocationSource=Readonly<{paymentId:string;source:Source|null;heldReason:'UNSUPPORTED_PAYMENT_SOURCE'|'NO_AP_AR_ALLOCATIONS'|null}>;
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const settlementHold=():never=>{throw Error('OPERATIONAL_SETTLEMENT_REVIEW_HOLD');};
const invalid=():never=>{throw Error('OPERATIONAL_SETTLEMENT_COMMAND_INVALID');};
const pin=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const keys=['companyId','projectId','periodId','expectedHandoffPin','expectedReviewPin'];
export function settlementCommand(raw:unknown){
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return invalid();
 const c=raw as Record<string,unknown>;
 if(!postingUuid(c.companyId)||!postingUuid(c.projectId)||!postingUuid(c.periodId)||!pin(c.expectedHandoffPin)||(c.expectedReviewPin!==null&&!pin(c.expectedReviewPin)))return invalid();
 return {companyId:c.companyId,projectId:c.projectId,periodId:c.periodId,expectedHandoffPin:c.expectedHandoffPin,expectedReviewPin:c.expectedReviewPin};
}
export const MAX_SETTLEMENT_PAYMENTS=100;
const zeroOrMinor=(v:string)=>v==='0.00'?0n:thbSatang(v);
type InvoiceRow={invoiceId:string;kind:'AP'|'AR';basis:string;gross:bigint;current:bigint;selected:bigint;posted:bigint;proof:string;approved:Map<string,{paymentId:string;amount:bigint}>;selectedIds:Set<string>};
const tupleKey=(kind:string,id:string)=>kind+':'+id;
const order=(a:string,b:string)=>a<b?-1:a>b?1:0;
/** Read-only aggregate of all approved events in the selected Project/period.
 * The invoice-side population is CURRENT, including approved allocations in
 * other periods. Do not treat these balances as historical period-end balances,
 * bank-cleared amounts, recognition, or authority to post or change invoices. */
export function buildSettlementReview(cmd:ReturnType<typeof settlementCommand>,handoff:Handoff,sources:readonly AllocationSource[]){
 const {scope}=handoff;
 if(scope.companyId!==cmd.companyId||scope.projectId!==cmd.projectId||scope.periodId!==cmd.periodId||handoff.rows.length>MAX_SETTLEMENT_PAYMENTS)return settlementHold();
 if(handoff.snapshotPin!==cmd.expectedHandoffPin)throw Error('OPERATIONAL_SETTLEMENT_REVIEW_CHANGED');
 const input=new Map(sources.map(s=>[s.paymentId,s]));
 if(input.size!==sources.length||sources.length!==handoff.rows.length)return settlementHold();
 const invoiceMap=new Map<string,InvoiceRow>(),paymentIds=new Set<string>(),allocationIds=new Set<string>();
 const payments=[];let proofRows=0;
 for(const row of handoff.rows){
  if(paymentIds.has(row.paymentId)||!postingUuid(row.paymentId))return settlementHold();
  paymentIds.add(row.paymentId);
  const item=input.get(row.paymentId);
  if(!item)return settlementHold();
  const raw=item.source;
  const fixed={paymentId:row.paymentId,date:row.postingDate,direction:row.direction,kind:row.kind,amount:row.amount,journalState:row.state,journalId:row.journalId};
  if(!raw){
   if(row.journalId||row.state==='POSTED'||item.heldReason!== (row.kind==='OTHER'?'UNSUPPORTED_PAYMENT_SOURCE':'NO_AP_AR_ALLOCATIONS'))return settlementHold();
   payments.push({...fixed,status:'HELD' as const,heldReason:item.heldReason,sourcePin:null,allocations:[]});continue;
  }
  if(item.heldReason!==null||row.kind==='OTHER'||raw.payment.id!==row.paymentId||raw.payment.companyId!==scope.companyId||raw.payment.projectId!==scope.projectId||
   raw.payment.direction!==row.direction||raw.paymentDate!==row.postingDate)return settlementHold();
  proofRows+=raw.byInvoice.length;
  if(proofRows>10000)return settlementHold();
  const canonical=reconcileCanonicalPaymentSettlement(raw.payment,raw.byPayment,raw.byInvoice,raw.invoices);
  if(canonical.total!==row.amount)return settlementHold();
  const kind=row.kind as 'AP'|'AR';
  const allocations=canonical.pins.map(p=>{
   if(!postingUuid(p.allocationId)||!postingUuid(p.invoiceId)||allocationIds.has(p.allocationId))return settlementHold();
   allocationIds.add(p.allocationId);
   const i=raw.invoices.find(i=>i.id===p.invoiceId);
   if(!i)return settlementHold();
   const approvedRows=raw.byInvoice.filter(a=>a.invoiceId===i.id).sort((a,b)=>order(a.id,b.id));
   const approved=new Map(approvedRows.map(a=>[a.id,{paymentId:a.paymentId,amount:thbSatang(a.amount)}]));
   const key=tupleKey(kind,p.invoiceId),proof=digest(['INVOICE_ALLOCATION_V1',canonical.sourceInvoices.find(a=>a[0]===p.invoiceId),approvedRows.map(a=>[a.id,a.paymentId,satangText(thbSatang(a.amount))])]);
   const balance=canonical.invoiceBalances.find(b=>b.invoiceId===p.invoiceId);
   if(!balance)return settlementHold();
   const prior=invoiceMap.get(key),gross=thbSatang(balance.invoiceAmount),current=thbSatang(balance.approvedAllocated);
   if(prior&&(prior.proof!==proof||prior.gross!==gross||prior.current!==current||prior.basis!==i.basis))return settlementHold();
   const target=prior??{invoiceId:i.id,kind,basis:i.basis,gross,current,selected:0n,posted:0n,proof,approved,selectedIds:new Set<string>()};
   const n=thbSatang(p.amount);
   if(target.selectedIds.has(p.allocationId)||target.selected+n>current)return settlementHold();
   target.selectedIds.add(p.allocationId);target.selected+=n;if(row.state==='POSTED')target.posted+=n;
   invoiceMap.set(key,target);
   return {...p};
  });
  payments.push({...fixed,status:'RECONCILED' as const,heldReason:null,sourcePin:digest(['CANONICAL_PAYMENT_SETTLEMENT_V1',canonical.sourceHeader,canonical.sourceInvoices,canonical.sourceAllocations,canonical.pins]),allocations});
 }
 // The invoice-side readback must not contain a member of this period's census
 // that was omitted from its own payment reconciliation (including held rows).
 for(const target of invoiceMap.values()){
  for(const [id,a] of target.approved)if(paymentIds.has(a.paymentId)!==target.selectedIds.has(id))return settlementHold();
 }
 let totalInbound=0n,totalOutbound=0n,reconciledInbound=0n,reconciledOutbound=0n,postedInbound=0n,postedOutbound=0n;
 for(const p of payments){const n=thbSatang(p.amount);
  if(p.direction==='INBOUND'){totalInbound+=n;if(p.status==='RECONCILED')reconciledInbound+=n;if(p.journalState==='POSTED')postedInbound+=n;}
  else if(p.direction==='OUTBOUND'){totalOutbound+=n;if(p.status==='RECONCILED')reconciledOutbound+=n;if(p.journalState==='POSTED')postedOutbound+=n;}
  else return settlementHold();
 }
 const invoices=[...invoiceMap.values()].sort((a,b)=>order(tupleKey(a.kind,a.invoiceId),tupleKey(b.kind,b.invoiceId))).map(i=>({
  invoiceId:i.invoiceId,kind:i.kind,basis:i.basis,invoiceAmount:satangText(i.gross),periodAllocated:satangText(i.selected),
  postedPeriodAllocated:satangText(i.posted),unpostedPeriodAllocated:satangText(i.selected-i.posted),
  otherCurrentApprovedAllocated:satangText(i.current-i.selected),currentApprovedAllocated:satangText(i.current),
  currentOutstanding:satangText(i.gross-i.current),invoiceEvidencePin:i.proof
 }));
 if(invoices.length>1000||satangText(totalInbound)!==handoff.totals.approvedInbound||satangText(totalOutbound)!==handoff.totals.approvedOutbound||
    satangText(postedInbound)!==handoff.totals.postedInbound||satangText(postedOutbound)!==handoff.totals.postedOutbound)return settlementHold();
 for(const [kind,selected,posted] of [['AP',reconciledOutbound,postedOutbound],['AR',reconciledInbound,postedInbound]] as const){
  const items=invoices.filter(i=>i.kind===kind);
  if(items.reduce((n,i)=>n+thbSatang(i.periodAllocated),0n)!==selected||items.reduce((n,i)=>n+zeroOrMinor(i.postedPeriodAllocated),0n)!==posted)return settlementHold();
 }
 const summary=(total:bigint,reconciled:bigint,posted:bigint)=>({approved:satangText(total),reconciled:satangText(reconciled),held:satangText(total-reconciled),posted:satangText(posted),unpostedReconciled:satangText(reconciled-posted)});
 const result={scope,basis:'PROJECT_PERIOD_PAYMENT_ALLOCATIONS_CURRENT_INVOICE_BALANCES' as const,currencyCode:'THB' as const,handoffPin:handoff.snapshotPin,
  paymentCount:payments.length,reconciledPaymentCount:payments.filter(p=>p.status==='RECONCILED').length,heldPaymentCount:payments.filter(p=>p.status==='HELD').length,
  allocationCount:allocationIds.size,payments,invoices,inbound:summary(totalInbound,reconciledInbound,postedInbound),outbound:summary(totalOutbound,reconciledOutbound,postedOutbound),
  bankSettlementVerified:false as const,periodEndBalancesVerified:false as const,postingAuthorized:false as const,periodCloseAuthorized:false as const};
 const reviewPin=digest(['OPERATIONAL_SETTLEMENT_REVIEW_V1',result]);
 if(cmd.expectedReviewPin!==null&&cmd.expectedReviewPin!==reviewPin)throw Error('OPERATIONAL_SETTLEMENT_REVIEW_CHANGED');
 return {...result,reviewPin};
}
