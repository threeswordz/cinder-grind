import {createHash} from 'node:crypto';
import {postingUuid,postingDate,PAYMENT_POSTING_SOURCE} from './operational-gl-policy';
import {satangText} from './ledger-contract';
import {INVOICE_POSTING_SOURCE,type InvoiceCloseMember} from './operational-invoice-close';
import type {InvoiceCensus} from './operational-invoice-census';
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
 * Only protected payment and corroborated invoice journals enter their respective movement summaries; other journals and drafts remain held. */
export function buildOperationalCloseReview(scope:Scope,payments:readonly Payment[],journals:readonly Journal[],handoffs:readonly Handoff[],unpostedDraftCount:number,contentProof:string,invoiceMembers:readonly InvoiceCloseMember[],invoiceCensus:InvoiceCensus){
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
 const invoiceJournals=journals.filter(j=>j.sourceType===INVOICE_POSTING_SOURCE);
 if(!unique(invoiceMembers.map(m=>m.journalId))||!unique(invoiceMembers.map(m=>m.kind+':'+m.invoiceId))||
  !equal(invoiceJournals.map(j=>j.id),invoiceMembers.map(m=>m.journalId))||invoiceCensus.candidateCensusComplete!==true||invoiceCensus.unpostedRecognitionPeriodVerified!==false||
  !pin(invoiceCensus.censusPin)||invoiceCensus.counts.postedSelected!==invoiceMembers.length||
  !equal(invoiceMembers.map(m=>m.journalId),invoiceCensus.rows.filter(r=>r.status==='POSTED_SELECTED_PERIOD').map(r=>r.journalId??'')))return closeReviewHold();
 let ap=0n,ar=0n,apCount=0,arCount=0,vatInput=0n,vatOutput=0n,inputCount=0,outputCount=0;
 for(const m of invoiceMembers){
  const j=invoiceJournals.find(x=>x.id===m.journalId);
  const source=invoiceCensus.rows.find(r=>r.journalId===m.journalId);
  if(m.periodId!==scope.periodId||source?.kind!==m.kind||source.invoiceId!==m.invoiceId||source.projectId!==m.projectId||source.journalPeriodId!==m.periodId||source.gross!==m.amount||!j?.sealed||j.projectIds.length!==1||j.projectIds[0]!==m.projectId||!postingUuid(m.projectId)||!postingUuid(m.invoiceId)||!pin(m.evidencePin)||
     !/^(0|[1-9][0-9]{0,15})\.[0-9]{2}$/.test(m.amount)||BigInt(m.amount.replace('.',''))<=0n)return closeReviewHold();
  if(m.vat){if(!postingUuid(m.vat.taxAccountId)||!pin(m.vat.taxReviewPin)||!postingDate(m.vat.documentDate)||!postingDate(m.vat.postingDate)||m.vat.postingDate<scope.from||m.vat.postingDate>scope.through||!/^[1-9][0-9]{0,15}\.[0-9]{2}$|^0\.[0-9]{2}$/.test(m.vat.base)||BigInt(m.vat.base.replace('.',''))<=0n||!/^(0|[1-9][0-9]{0,15})\.[0-9]{2}$/.test(m.vat.amount)||BigInt(m.vat.amount.replace('.',''))<=0n||BigInt(m.vat.amount.replace('.',''))>=BigInt(m.amount.replace('.',''))||BigInt(m.vat.base.replace('.',''))+BigInt(m.vat.amount.replace('.',''))!==BigInt(m.amount.replace('.',''))||m.vat.treatment!==(m.kind==='AP'?'VAT_INPUT':'VAT_OUTPUT'))return closeReviewHold();const tax=BigInt(m.vat.amount.replace('.',''));if(m.kind==='AP'){vatInput+=tax;inputCount++;}else{vatOutput+=tax;outputCount++;}}
  if(m.kind==='AP'){ap+=BigInt(m.amount.replace('.',''));apCount++;}else if(m.kind==='AR'){ar+=BigInt(m.amount.replace('.',''));arCount++;}else return closeReviewHold();
 }
 const invoiceMovement={postedAP:apCount,postedAR:arCount,ap:satangText(ap),ar:satangText(ar),totalDebit:satangText(ap+ar),totalCredit:satangText(ap+ar),postedVATInput:inputCount,postedVATOutput:outputCount,vatInput:satangText(vatInput),vatOutput:satangText(vatOutput),sourceCompletenessVerified:false as const};
 const vatRows=[...invoiceMembers].sort((a,b)=>ascending(a.journalId,b.journalId)).flatMap(m=>m.vat?[{journalId:m.journalId,invoiceId:m.invoiceId,kind:m.kind,projectId:m.projectId,gross:m.amount,invoiceEvidencePin:m.evidencePin,...m.vat}]:[]);
 const vatCoverage={basis:'PROTECTED_POSTED_VAT_ALLOCATIONS_ONLY' as const,rows:vatRows,documentWindowCount:vatRows.filter(r=>r.documentDate>=scope.from&&r.documentDate<=scope.through).length,
  censusPin:createHash('sha256').update(JSON.stringify(['ACC08_POSTED_VAT_CENSUS_V1',scope,vatRows])).digest('hex'),taxPointVerified:false as const,filingAuthorized:false as const};
 const counts={projects:projects.size,approvedPayments:payments.length,postedPayments:posted,unpostedPayments:payments.length-posted,unsupportedPayments:unsupported,
  paymentJournals:paymentJournals.length,invoiceJournals:invoiceJournals.length,otherJournals:journals.length-paymentJournals.length-invoiceJournals.length,unsealedJournals:journals.filter(j=>!j.sealed).length,unpostedDrafts:unpostedDraftCount,atomicBatches:batches};
 const blockers=['BANK_RECONCILIATION_UNVERIFIED','STATUTORY_ASSET_PAYROLL_REVIEW_UNAPPROVED','OPENING_BALANCES_UNVERIFIED','FINANCIAL_CLOSE_NOT_AUTHORIZED','INVOICE_POSTING_COMPLETENESS_UNVERIFIED'];
 if(invoiceCensus.counts.unpostedAP+invoiceCensus.counts.unpostedIssuedAR)blockers.push('INVOICE_CANDIDATE_POSTING_GAPS');
 if(invoiceCensus.counts.legacyAR)blockers.push('LEGACY_AR_RECOGNITION_UNRESOLVED');
 if(counts.unpostedPayments)blockers.push('PAYMENT_POSTING_GAPS');
 if(counts.otherJournals)blockers.push('OTHER_JOURNAL_SOURCES_NOT_ADMITTED');
 if(counts.unsealedJournals)blockers.push('UNSEALED_JOURNALS');
 if(counts.unpostedDrafts)blockers.push('UNPOSTED_DRAFTS');
 const paymentMovement={inbound:satangText(inbound),outbound:satangText(outbound),totalDebit:satangText(inbound+outbound),totalCredit:satangText(inbound+outbound)};
 const projectReviews=[...handoffs].sort((a,b)=>ascending(a.scope.projectId,b.scope.projectId)).map(h=>({projectId:h.scope.projectId,snapshotPin:h.snapshotPin,approvedPayments:h.approvedPaymentCount,postedPayments:h.postedPaymentCount,atomicBatches:h.atomicBatchCount}));
 const reviewPin=createHash('sha256').update(JSON.stringify(['OPERATIONAL_COMPANY_CLOSE_V4',scope,counts,paymentMovement,invoiceMovement,vatCoverage,invoiceCensus,[...invoiceMembers].sort((a,b)=>ascending(a.journalId,b.journalId)),projectReviews,blockers,contentProof])).digest('hex');
 return {scope,basis:'PAYMENT_AND_CORROBORATED_INVOICE_MOVEMENTS_ONLY' as const,currencyCode:'THB' as const,counts,paymentMovement,invoiceMovement,vatCoverage,invoiceCensus,projectReviews,blockers,reviewPin,
  bankSettlementVerified:false as const,fullLedgerComplete:false as const,periodCloseAuthorized:false as const};
}
