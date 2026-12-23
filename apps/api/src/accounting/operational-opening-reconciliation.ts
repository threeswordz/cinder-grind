import {createHash} from 'node:crypto';
import {satangText} from './ledger-contract';
import {postingUuid,postingDate} from './operational-gl-policy';
import type {attachOperationalLedgerMovement} from './operational-ledger-census';
type Review=ReturnType<typeof attachOperationalLedgerMovement>;
export type HistoricalJournalGroup={periodId:string;journalCount:number};
const hold=():never=>{throw Error('OPERATIONAL_CLOSE_REVIEW_HOLD');};
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
const count=(v:number)=>Number.isSafeInteger(v)&&v>=0;
const minor=(s:string)=>/^(0|[1-9]\d{0,21})\.\d{2}$/.test(s)?BigInt(s.replace('.','')):hold();
const nextDay=(s:string)=>new Date(Date.parse(s+'T00:00:00.000Z')+86400000).toISOString().slice(0,10);
const net=(d:bigint,c:bigint)=>({debit:d>c?d-c:0n,credit:c>d?c-d:0n});
type Movement={accountId:string;code:string;name:string;accountType:string;priorDebit:bigint;priorCredit:bigint;periodDebit:bigint;periodCredit:bigint};
/** Recorded movements only. Reuse the scoped, source-corroborated period
 * reviews; independently tie all pre-cutoff journal headers to those periods.
 * Never assume a zero initial balance, a financial-year rollover, or a
 * verified actual opening. Unknown sources are counted, not disclosed. */
export function reconcileRecordedOpening(selected:Review,history:readonly Review[],groups:readonly HistoricalJournalGroup[]){
 const {scope}=selected;
 if(!postingUuid(scope.companyId)||!postingUuid(scope.periodId)||!postingDate(scope.from)||history.length>24||groups.length>24||!hash(selected.reviewPin))return hold();
 const ordered=[...history].sort((a,b)=>cmp(a.scope.from,b.scope.from)),periodIds=new Set<string>(),byPeriod=new Map<string,number>(),accounts=new Map<string,Movement>();
 for(const g of groups){if(!postingUuid(g.periodId)||!count(g.journalCount)||g.journalCount<1||byPeriod.has(g.periodId))return hold();byPeriod.set(g.periodId,g.journalCount);}
 let historicalDebit=0n,historicalCredit=0n,periodDebit=0n,periodCredit=0n,priorJournalCount=0,heldJournalCount=0,unpostedPayments=0,unpostedDrafts=0,openPeriods=0,gapWindows=0;
 let preceding:string|null=null;
 const periods=[];
 function append(r:Review,prior:boolean){
  const s=r.scope,l=r.ledgerMovement;
  if(s.companyId!==scope.companyId||!hash(r.reviewPin)||!hash(l.censusPin)||l.recordedJournalCensusReconciled!==true||l.openingBalancesVerified!==false||l.fullLedgerComplete!==false||l.rows.length>1000)return hold();
  let dr=0n,cr=0n;const seen=new Set<string>();
  for(const row of l.rows){
   if(seen.has(row.accountId))return hold();seen.add(row.accountId);
   const d=minor(row.debit),c=minor(row.credit);dr+=d;cr+=c;
   const a=accounts.get(row.accountId)??{accountId:row.accountId,code:row.code,name:row.name,accountType:row.accountType,priorDebit:0n,priorCredit:0n,periodDebit:0n,periodCredit:0n};
   if(a.code!==row.code||a.name!==row.name||a.accountType!==row.accountType)return hold();
   if(prior){a.priorDebit+=d;a.priorCredit+=c;}else{a.periodDebit+=d;a.periodCredit+=c;}
   accounts.set(row.accountId,a);
  }
  if(dr!==cr||dr!==minor(l.totalDebit)||cr!==minor(l.totalCredit))return hold();
  if(prior){historicalDebit+=dr;historicalCredit+=cr;}else{periodDebit+=dr;periodCredit+=cr;}
 }
 for(const r of ordered){
  const s=r.scope,l=r.ledgerMovement;
  if(!postingUuid(s.periodId)||s.periodId===scope.periodId||periodIds.has(s.periodId)||!postingDate(s.from)||!postingDate(s.through)||s.from>s.through||s.through>=scope.from||preceding!==null&&s.from<=preceding||
   (byPeriod.get(s.periodId)??0)!==l.journalCount)return hold();
  if(preceding!==null&&nextDay(preceding)!==s.from)gapWindows++;
  preceding=s.through;periodIds.add(s.periodId);byPeriod.delete(s.periodId);
  append(r,true);
  priorJournalCount+=l.journalCount;heldJournalCount+=l.heldSealedJournalCount+l.heldUnsealedJournalCount;
  unpostedPayments+=r.counts.unpostedPayments;unpostedDrafts+=r.counts.unpostedDrafts;if(!s.closedAt)openPeriods++;
  periods.push({periodId:s.periodId,from:s.from,through:s.through,recordedLocked:!!s.closedAt,journalCount:l.journalCount,admittedJournalCount:l.admittedJournalCount,heldJournalCount:l.heldSealedJournalCount+l.heldUnsealedJournalCount,unpostedPayments:r.counts.unpostedPayments,unpostedDrafts:r.counts.unpostedDrafts,debit:l.totalDebit,credit:l.totalCredit,reviewPin:r.reviewPin});
 }
 if(byPeriod.size||priorJournalCount>1000||accounts.size>1000)return hold();
 if(preceding!==null&&nextDay(preceding)!==scope.from)gapWindows++;
 append(selected,false);
 let openingD=0n,openingC=0n,endingD=0n,endingC=0n;
 const rows=[...accounts.values()].sort((a,b)=>cmp(a.code,b.code)||cmp(a.accountId,b.accountId)).map(a=>{
  const o=net(a.priorDebit,a.priorCredit),e=net(a.priorDebit+a.periodDebit,a.priorCredit+a.periodCredit);
  openingD+=o.debit;openingC+=o.credit;endingD+=e.debit;endingC+=e.credit;
  return {accountId:a.accountId,code:a.code,name:a.name,accountType:a.accountType,priorDebit:satangText(a.priorDebit),priorCredit:satangText(a.priorCredit),openingDebit:satangText(o.debit),openingCredit:satangText(o.credit),periodDebit:satangText(a.periodDebit),periodCredit:satangText(a.periodCredit),endingDebit:satangText(e.debit),endingCredit:satangText(e.credit)};
 });
 if(openingD!==openingC||endingD!==endingC||historicalDebit!==historicalCredit||periodDebit!==periodCredit)return hold();
 const facts={basis:'CORROBORATED_RECORDED_MOVEMENTS_ONLY' as const,cutoff:scope.from,recordedHistoryReconciled:true as const,initialBalanceVerified:false as const,openingBalancesVerified:false as const,financialYearRolloverApplied:false as const,fullLedgerComplete:false as const,
  priorPeriodCount:periods.length,priorJournalCount,heldJournalCount,unpostedPayments,unpostedDrafts,openPeriods,gapWindows,periods,rows,
  priorDebit:satangText(historicalDebit),priorCredit:satangText(historicalCredit),openingDebit:satangText(openingD),openingCredit:satangText(openingC),periodDebit:satangText(periodDebit),periodCredit:satangText(periodCredit),endingDebit:satangText(endingD),endingCredit:satangText(endingC)};
 const openingPin=createHash('sha256').update(JSON.stringify(['ACC08_RECORDED_OPENING_RECONCILIATION_V1',scope,selected.reviewPin,facts])).digest('hex');
 return {...selected,openingReconciliation:{...facts,openingPin},reviewPin:createHash('sha256').update(JSON.stringify(['ACC08_CLOSE_WITH_RECORDED_OPENING_V1',selected.reviewPin,openingPin])).digest('hex')};
}
