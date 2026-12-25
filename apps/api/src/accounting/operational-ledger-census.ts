import {createHash} from 'node:crypto';
import {satangText} from './ledger-contract';
import {PAYMENT_POSTING_SOURCE,postingUuid,postingDate} from './operational-gl-policy';
import {INVOICE_POSTING_SOURCE} from './operational-invoice-close';
import type {buildOperationalCloseReview} from './operational-close-review';
const hold=():never=>{throw Error('OPERATIONAL_CLOSE_REVIEW_HOLD');};
const pin=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const sorted=(a:string,b:string)=>a<b?-1:a>b?1:0;
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
type Scope={companyId:string;periodId:string;from:string;through:string};
type Journal={id:string;companyId:string;periodId:string;postingDate:Date;sourceType:string;sealedAt:Date|null;lines:readonly {id:string;companyId:string;journalId:string;accountId:string;side:string;amountSatang:bigint}[]};
type Account={id:string;companyId:string;code:string;name:string;accountType:string};
export type LedgerCensusGroup={journalId:string;companyId:string;periodId:string;postingDate:string;sourceType:string;sealed:boolean;accountId:string|null;side:string|null;lineCount:number;amountSatang:string};
type Sum={debit:bigint;credit:bigint};
const zero=()=>({debit:0n,credit:0n});
const add=(s:Sum,side:string,value:bigint)=>{if(side==='DEBIT')s.debit+=value;else if(side==='CREDIT')s.credit+=value;else hold();};
const rowKey=(r:Pick<LedgerCensusGroup,'journalId'|'accountId'|'side'>)=>JSON.stringify([r.journalId,r.accountId,r.side]);
function groupFacts(r:LedgerCensusGroup){return [r.journalId,r.companyId,r.periodId,r.postingDate,r.sourceType,r.sealed,r.accountId,r.side,r.lineCount,r.amountSatang];}
/**
 * Reconcile independent SQL posting-date/period census and grouped journal
 * line facts against the bounded ORM journal snapshot. Only corroborated
 * invoice and payment movements are exposed; other sources are counted,
 * not disclosed, admitted or used to assert opening/closing balances.
 */
export function reconcileLedgerCensus(scope:Scope,journals:readonly Journal[],accounts:readonly Account[],groups:readonly LedgerCensusGroup[]){
 if(!postingUuid(scope.companyId)||!postingUuid(scope.periodId)||!postingDate(scope.from)||!postingDate(scope.through)||scope.from>scope.through||journals.length>1000||accounts.length>1000||groups.length>100000)return hold();
 const expected=new Map<string,LedgerCensusGroup>(),journalIds=new Set<string>(),lineIds=new Set<string>(),accountMap=new Map<string,Account>();
 for(const a of accounts){if(!postingUuid(a.id)||a.companyId!==scope.companyId||accountMap.has(a.id)||!a.code||!a.name||!a.accountType)return hold();accountMap.set(a.id,a);}
 const movement=new Map<string,{payment:Sum;invoice:Sum}>(),held={sealed:0,unsealed:0};
 let lineCount=0,admittedLineCount=0,admittedJournalCount=0;const payment=zero(),invoice=zero();
 for(const j of journals){
  const day=j.postingDate.toISOString().slice(0,10);
  if(!postingUuid(j.id)||journalIds.has(j.id)||j.companyId!==scope.companyId||j.periodId!==scope.periodId||day<scope.from||day>scope.through||!j.sourceType||j.lines.length>1000)return hold();
  journalIds.add(j.id);
  const admitted=j.sourceType===PAYMENT_POSTING_SOURCE||j.sourceType===INVOICE_POSTING_SOURCE;
  if(admitted&&!j.sealedAt)return hold();
  if(admitted)admittedJournalCount++;else if(j.sealedAt)held.sealed++;else held.unsealed++;
  const common={journalId:j.id,companyId:j.companyId,periodId:j.periodId,postingDate:day,sourceType:j.sourceType,sealed:!!j.sealedAt},balance=zero();
  if(!j.lines.length){const r={...common,accountId:null,side:null,lineCount:0,amountSatang:'0'};expected.set(rowKey(r),r);}
  for(const l of j.lines){
   if(!postingUuid(l.id)||lineIds.has(l.id)||l.companyId!==scope.companyId||l.journalId!==j.id||!accountMap.has(l.accountId)||!['DEBIT','CREDIT'].includes(l.side)||typeof l.amountSatang!=='bigint'||l.amountSatang<=0n)return hold();
   lineIds.add(l.id);lineCount++;add(balance,l.side,l.amountSatang);
   const r={...common,accountId:l.accountId,side:l.side,lineCount:1,amountSatang:l.amountSatang.toString()},key=rowKey(r),prior=expected.get(key);
   expected.set(key,prior?{...r,lineCount:prior.lineCount+1,amountSatang:(BigInt(prior.amountSatang)+l.amountSatang).toString()}:r);
   if(admitted){
    admittedLineCount++;
    const m=movement.get(l.accountId)??{payment:zero(),invoice:zero()};
    if(j.sourceType===PAYMENT_POSTING_SOURCE){add(m.payment,l.side,l.amountSatang);add(payment,l.side,l.amountSatang);}else{add(m.invoice,l.side,l.amountSatang);add(invoice,l.side,l.amountSatang);}
    movement.set(l.accountId,m);
   }
  }
  if(j.sealedAt&&(balance.debit<=0n||balance.debit!==balance.credit))return hold();
 }
 if(expected.size!==groups.length||expected.size>100000)return hold();
 const matched=new Set<string>();
 for(const g of groups){
  const key=rowKey(g),r=expected.get(key);
  if(!r||matched.has(key)||JSON.stringify(groupFacts(g))!==JSON.stringify(groupFacts(r)))return hold();
  matched.add(key);
 }
 if(matched.size!==expected.size||payment.debit!==payment.credit||invoice.debit!==invoice.credit)return hold();
 const rows=[...movement.entries()].map(([accountId,m])=>{
  const a=accountMap.get(accountId)!;
  return {accountId,code:a.code,name:a.name,accountType:a.accountType,paymentDebit:satangText(m.payment.debit),paymentCredit:satangText(m.payment.credit),invoiceDebit:satangText(m.invoice.debit),invoiceCredit:satangText(m.invoice.credit),debit:satangText(m.payment.debit+m.invoice.debit),credit:satangText(m.payment.credit+m.invoice.credit)};
 }).sort((a,b)=>sorted(a.code,b.code)||sorted(a.accountId,b.accountId));
 return {basis:'SELECTED_PERIOD_RECORDED_JOURNAL_CENSUS' as const,recordedJournalCensusReconciled:true as const,openingBalancesVerified:false as const,fullLedgerComplete:false as const,
  journalCount:journals.length,admittedJournalCount,heldSealedJournalCount:held.sealed,heldUnsealedJournalCount:held.unsealed,lineCount,admittedLineCount,heldLineCount:lineCount-admittedLineCount,
  paymentDebit:satangText(payment.debit),paymentCredit:satangText(payment.credit),invoiceDebit:satangText(invoice.debit),invoiceCredit:satangText(invoice.credit),
  totalDebit:satangText(payment.debit+invoice.debit),totalCredit:satangText(payment.credit+invoice.credit),rows,
  censusPin:digest(['ACC08_RECORDED_SELECTED_PERIOD_LEDGER_CENSUS_V1',scope,[...expected.entries()].sort(([a],[b])=>sorted(a,b)).map(([,g])=>groupFacts(g)),rows])};
}
export function attachOperationalLedgerMovement(close:ReturnType<typeof buildOperationalCloseReview>,ledger:ReturnType<typeof reconcileLedgerCensus>){
 const c=close.counts;
 if(!pin(ledger.censusPin)||ledger.recordedJournalCensusReconciled!==true||ledger.openingBalancesVerified!==false||ledger.fullLedgerComplete!==false||
 ledger.journalCount!==c.paymentJournals+c.invoiceJournals+c.otherJournals||ledger.admittedJournalCount!==c.paymentJournals+c.invoiceJournals||
 ledger.heldUnsealedJournalCount!==c.unsealedJournals||ledger.heldSealedJournalCount+ledger.heldUnsealedJournalCount!==c.otherJournals||
 ledger.paymentDebit!==close.paymentMovement.totalDebit||ledger.paymentCredit!==close.paymentMovement.totalCredit||ledger.invoiceDebit!==close.invoiceMovement.totalDebit||ledger.invoiceCredit!==close.invoiceMovement.totalCredit)return hold();
 const totals=new Map<string,{debit:bigint;credit:bigint}>();
 for(const v of close.vatCoverage.rows){const t=totals.get(v.taxAccountId)??{debit:0n,credit:0n};t[v.kind==='AP'?'debit':'credit']+=BigInt(v.amount.replace('.',''));totals.set(v.taxAccountId,t);}
 for(const [accountId,t] of totals){const row=ledger.rows.find(a=>a.accountId===accountId);if(!row||BigInt(row.invoiceDebit.replace('.',''))<t.debit||BigInt(row.invoiceCredit.replace('.',''))<t.credit)return hold();}
 return {...close,ledgerMovement:ledger,reviewPin:digest(['ACC08_CLOSE_WITH_RECORDED_LEDGER_CENSUS_V1',close.reviewPin,ledger])};
}
