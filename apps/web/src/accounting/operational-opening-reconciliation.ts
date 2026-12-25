const hold=():never=>{throw Error('OPERATIONAL_CLOSE_WORKBENCH_HOLD');};
const shape=(v:unknown,ks:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=24000;
const minor=(v:unknown)=>typeof v==='string'&&/^(0|[1-9]\d{0,21})\.\d{2}$/.test(v)?BigInt(v.replace('.','')):hold();
const next=(v:string)=>new Date(Date.parse(v+'T00:00:00.000Z')+86400000).toISOString().slice(0,10);
const net=(d:bigint,c:bigint)=>[d>c?d-c:0n,c>d?c-d:0n];
type Ledger={totalDebit:string;totalCredit:string;rows:readonly {accountId:string;code:string;name:string;accountType:string;debit:string;credit:string}[]};
export function validateOpeningReconciliation(raw:unknown,scope:{periodId:string;from:string},ledger:Ledger){
 const keys=['basis','cutoff','recordedHistoryReconciled','initialBalanceVerified','openingBalancesVerified','financialYearRolloverApplied','fullLedgerComplete','priorPeriodCount','priorJournalCount','heldJournalCount','unpostedPayments','unpostedDrafts','openPeriods','gapWindows','periods','rows','priorDebit','priorCredit','openingDebit','openingCredit','periodDebit','periodCredit','endingDebit','endingCredit','openingPin'];
 if(!shape(raw,keys)||raw.basis!=='CORROBORATED_RECORDED_MOVEMENTS_ONLY'||raw.cutoff!==scope.from||raw.recordedHistoryReconciled!==true||raw.initialBalanceVerified!==false||raw.openingBalancesVerified!==false||raw.financialYearRolloverApplied!==false||raw.fullLedgerComplete!==false||!hash(raw.openingPin)||!Array.isArray(raw.periods)||raw.periods.length>24||raw.priorPeriodCount!==raw.periods.length||!Array.isArray(raw.rows)||raw.rows.length>1000)return hold();
 let journals=0,held=0,payments=0,drafts=0,open=0,gaps=0,previous:string|null=null,pd=0n,pc=0n;
 const ids=new Set<string>();
 const periods=raw.periods.map(p=>{
  if(!shape(p,['periodId','from','through','recordedLocked','journalCount','admittedJournalCount','heldJournalCount','unpostedPayments','unpostedDrafts','debit','credit','reviewPin'])||!uuid(p.periodId)||p.periodId===scope.periodId||ids.has(p.periodId)||!day(p.from)||!day(p.through)||p.from>p.through||p.through>=scope.from||previous!==null&&p.from<=previous||typeof p.recordedLocked!=='boolean'||!hash(p.reviewPin)||!count(p.journalCount)||p.journalCount>1000||!count(p.admittedJournalCount)||!count(p.heldJournalCount)||p.admittedJournalCount+p.heldJournalCount!==p.journalCount||!count(p.unpostedPayments)||!count(p.unpostedDrafts))return hold();
  if(previous!==null&&next(previous)!==p.from)gaps++;previous=p.through;ids.add(p.periodId);
  const d=minor(p.debit),c=minor(p.credit);if(d!==c||(p.admittedJournalCount===0)!==(d===0n))return hold();pd+=d;pc+=c;
  journals+=p.journalCount;held+=p.heldJournalCount;payments+=p.unpostedPayments;drafts+=p.unpostedDrafts;if(!p.recordedLocked)open++;
  return {...p,periodId:p.periodId,from:p.from,through:p.through,recordedLocked:p.recordedLocked,journalCount:p.journalCount,admittedJournalCount:p.admittedJournalCount,heldJournalCount:p.heldJournalCount,unpostedPayments:p.unpostedPayments,unpostedDrafts:p.unpostedDrafts,debit:String(p.debit),credit:String(p.credit),reviewPin:p.reviewPin};
 });
 if(previous!==null&&next(previous)!==scope.from)gaps++;
 if(journals>1000||raw.priorJournalCount!==journals||raw.heldJournalCount!==held||raw.unpostedPayments!==payments||raw.unpostedDrafts!==drafts||raw.openPeriods!==open||raw.gapWindows!==gaps||minor(raw.priorDebit)!==pd||minor(raw.priorCredit)!==pc)return hold();
 const current=new Map(ledger.rows.map(x=>[x.accountId,x])),seen=new Set<string>();let pdr=0n,pcr=0n,od=0n,oc=0n,md=0n,mc=0n,ed=0n,ec=0n,priorKey:{code:string;accountId:string}|null=null;
 const rows=raw.rows.map(a=>{
  if(!shape(a,['accountId','code','name','accountType','priorDebit','priorCredit','openingDebit','openingCredit','periodDebit','periodCredit','endingDebit','endingCredit'])||!uuid(a.accountId)||seen.has(a.accountId)||typeof a.code!=='string'||!a.code||typeof a.name!=='string'||!a.name||!['ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE'].includes(String(a.accountType))||priorKey&&(priorKey.code>a.code||priorKey.code===a.code&&priorKey.accountId>=a.accountId))return hold();
  priorKey={code:a.code,accountId:a.accountId};seen.add(a.accountId);
  const d=minor(a.priorDebit),c=minor(a.priorCredit),m=minor(a.periodDebit),n=minor(a.periodCredit),o=net(d,c),e=net(d+m,c+n);if(d+c+m+n===0n||minor(a.openingDebit)!==o[0]||minor(a.openingCredit)!==o[1]||minor(a.endingDebit)!==e[0]||minor(a.endingCredit)!==e[1])return hold();
  const actual=current.get(a.accountId);if(actual){if(actual.code!==a.code||actual.name!==a.name||actual.accountType!==a.accountType||minor(actual.debit)!==m||minor(actual.credit)!==n)return hold();current.delete(a.accountId);}else if(m!==0n||n!==0n)return hold();
  pdr+=d;pcr+=c;od+=o[0]!;oc+=o[1]!;md+=m;mc+=n;ed+=e[0]!;ec+=e[1]!;
  return {accountId:a.accountId,code:a.code,name:a.name,accountType:String(a.accountType),priorDebit:String(a.priorDebit),priorCredit:String(a.priorCredit),openingDebit:String(a.openingDebit),openingCredit:String(a.openingCredit),periodDebit:String(a.periodDebit),periodCredit:String(a.periodCredit),endingDebit:String(a.endingDebit),endingCredit:String(a.endingCredit)};
 });
 if(current.size||pdr!==pd||pcr!==pc||od!==oc||ed!==ec||minor(raw.openingDebit)!==od||minor(raw.openingCredit)!==oc||minor(raw.endingDebit)!==ed||minor(raw.endingCredit)!==ec||md!==minor(ledger.totalDebit)||mc!==minor(ledger.totalCredit)||minor(raw.periodDebit)!==md||minor(raw.periodCredit)!==mc)return hold();
 return {cutoff:scope.from,priorPeriodCount:periods.length,priorJournalCount:journals,heldJournalCount:held,unpostedPayments:payments,unpostedDrafts:drafts,openPeriods:open,gapWindows:gaps,periods,rows,openingDebit:String(raw.openingDebit),openingCredit:String(raw.openingCredit),endingDebit:String(raw.endingDebit),endingCredit:String(raw.endingCredit),openingPin:raw.openingPin};
}
