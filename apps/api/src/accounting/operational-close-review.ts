import {createHash} from 'node:crypto';
import {postingUuid,PAYMENT_POSTING_SOURCE} from './operational-gl-policy';
import {satangText} from './ledger-contract';
import type {buildOperationalPaymentHandoff} from './operational-payment-handoff';

export const OPERATIONAL_CLOSE_REVIEW='accounting.operational.close.review';
export const closeReviewHold=():never=>{throw Error('OPERATIONAL_CLOSE_REVIEW_HOLD');};
const pin=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export type CloseCommand=Readonly<{companyId:string;periodId:string;expectedReviewPin:string|null}>;
export function closeCommand(raw:unknown):CloseCommand{
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==3||
 !['companyId','periodId','expectedReviewPin'].every(k=>Object.hasOwn(raw,k)&&Object.hasOwn(Object.getOwnPropertyDescriptor(raw,k)!,'value')))throw Error('OPERATIONAL_CLOSE_COMMAND_INVALID');
 const r=raw as CloseCommand;
 if(!postingUuid(r.companyId)||!postingUuid(r.periodId)||(r.expectedReviewPin!==null&&!pin(r.expectedReviewPin)))throw Error('OPERATIONAL_CLOSE_COMMAND_INVALID');
 return Object.freeze({...r});
}
type Scope=Readonly<{companyId:string;periodId:string;from:string;through:string;closedAt:string|null}>;
type Payment=Readonly<{id:string;projectId:string}>;
type Journal=Readonly<{id:string;sourceType:string;sealed:boolean;projectIds:readonly (string|null)[]}>;
type Handoff=ReturnType<typeof buildOperationalPaymentHandoff>;
const ascending=(a:string,b:string)=>a<b?-1:a>b?1:0;
const unique=(v:readonly string[])=>new Set(v).size===v.length;
const sorted=(v:readonly string[])=>[...v].sort(ascending);
const equal=(a:readonly string[],b:readonly string[])=>JSON.stringify(sorted(a))===JSON.stringify(sorted(b));

/** Independently enumerated Company census must exactly match all Project handoffs.
 * Nonpayment journals and unposted drafts are evidence, never recognized movements. */
export function buildOperationalCloseReview(scope:Scope,payments:readonly Payment[],journals:readonly Journal[],handoffs:readonly Handoff[],unpostedDraftCount:number,contentProof:string){
 if(!postingUuid(scope.companyId)||!postingUuid(scope.periodId)||payments.length>1000||journals.length>1000||handoffs.length>1000||
 !Number.isSafeInteger(unpostedDraftCount)||unpostedDraftCount<0||!contentProof||
 !unique(payments.map(p=>p.id))||!unique(journals.map(j=>j.id))||!unique(handoffs.map(h=>h.scope.projectId)))return closeReviewHold();
 const paymentJournals=journals.filter(j=>j.sourceType===PAYMENT_POSTING_SOURCE);
 if(paymentJournals.some(j=>!j.sealed||j.projectIds.length!==1||!postingUuid(j.projectIds[0])))return closeReviewHold();
 const projects=new Set([...payments.map(p=>p.projectId),...paymentJournals.map(j=>j.projectIds[0]!)]);
 if(!equal([...projects],handoffs.map(h=>h.scope.projectId)))return closeReviewHold();
 const seenPayments:string[]=[],seenJournals:string[]=[];
 let inbound=0n,outbound=0n,posted=0,unsupported=0,batches=0;
 for(const h of handoffs){
  if(h.scope.companyId!==scope.companyId||h.scope.periodId!==scope.periodId||h.scope.from!==scope.from||h.scope.through!==scope.through||
   h.scope.locked!==!!scope.closedAt||h.bankSettlementVerified!==false||h.periodCloseAuthorized!==false||!pin(h.snapshotPin))return closeReviewHold();
  const projectId=h.scope.projectId;
  const pids=h.rows.map(r=>r.paymentId),jids=h.rows.flatMap(r=>r.journalId?[r.journalId]:[]);
  if(!unique(pids)||!unique(jids)||!equal(pids,payments.filter(p=>p.projectId===projectId).map(p=>p.id))||
   !equal(jids,paymentJournals.filter(j=>j.projectIds[0]===projectId).map(j=>j.id)))return closeReviewHold();
  // Reconcile the declared handoff census against its actual member rows before aggregation.
  if(h.approvedPaymentCount!==pids.length||h.postedPaymentCount!==jids.length||
   !Number.isSafeInteger(h.atomicBatchCount)||h.atomicBatchCount<0||h.atomicBatchCount>jids.length||
   !/^(0|[1-9][0-9]*)\.[0-9]{2}$/.test(h.totals.postedInbound)||! /^(0|[1-9][0-9]*)\.[0-9]{2}$/.test(h.totals.postedOutbound)||
   (jids.length===0&&(h.totals.postedInbound!=='0.00'||h.totals.postedOutbound!=='0.00')))return closeReviewHold();
  seenPayments.push(...pids);seenJournals.push(...jids);
  posted+=h.postedPaymentCount;unsupported+=h.rows.filter(r=>r.state==='UNSUPPORTED_SOURCE').length;batches+=h.atomicBatchCount;
  inbound+=BigInt(h.totals.postedInbound.replace('.',''));outbound+=BigInt(h.totals.postedOutbound.replace('.',''));
 }
 if(!unique(seenPayments)||!unique(seenJournals)||seenPayments.length!==payments.length||seenJournals.length!==paymentJournals.length||posted!==paymentJournals.length)return closeReviewHold();
 const counts={projects:projects.size,approvedPayments:payments.length,postedPayments:posted,unpostedPayments:payments.length-posted,unsupportedPayments:unsupported,
  paymentJournals:paymentJournals.length,otherJournals:journals.length-paymentJournals.length,unsealedJournals:journals.filter(j=>!j.sealed).length,unpostedDrafts:unpostedDraftCount,atomicBatches:batches};
 const blockers=['BANK_RECONCILIATION_UNVERIFIED','STATUTORY_ASSET_PAYROLL_REVIEW_UNAPPROVED','OPENING_BALANCES_UNVERIFIED','FINANCIAL_CLOSE_NOT_AUTHORIZED'];
 if(counts.unpostedPayments)blockers.push('PAYMENT_POSTING_GAPS');
 if(counts.otherJournals)blockers.push('OTHER_JOURNAL_SOURCES_NOT_ADMITTED');
 if(counts.unsealedJournals)blockers.push('UNSEALED_JOURNALS');
 if(counts.unpostedDrafts)blockers.push('UNPOSTED_DRAFTS');
 const paymentMovement={inbound:satangText(inbound),outbound:satangText(outbound),totalDebit:satangText(inbound+outbound),totalCredit:satangText(inbound+outbound)};
 const projectReviews=[...handoffs].sort((a,b)=>ascending(a.scope.projectId,b.scope.projectId)).map(h=>({projectId:h.scope.projectId,snapshotPin:h.snapshotPin,approvedPayments:h.approvedPaymentCount,postedPayments:h.postedPaymentCount,atomicBatches:h.atomicBatchCount}));
 const reviewPin=createHash('sha256').update(JSON.stringify(['OPERATIONAL_COMPANY_CLOSE_V1',scope,counts,paymentMovement,projectReviews,blockers,contentProof])).digest('hex');
 return {scope,basis:'APPROVED_PAYMENT_MOVEMENTS_ONLY' as const,currencyCode:'THB' as const,counts,paymentMovement,projectReviews,blockers,reviewPin,
  bankSettlementVerified:false as const,fullLedgerComplete:false as const,periodCloseAuthorized:false as const};
}
