import {createHash} from 'node:crypto';
import {postingDate,postingUuid,PAYMENT_POSTING_SOURCE,operationalPostingBatchPin} from './operational-gl-policy';
import {profitLossMovementExport,satangText,thbSatang,trialBalanceExport,type JournalLine} from './ledger-contract';

type Scope=Readonly<{companyId:string;projectId:string;periodId:string;from:string;through:string;locked:boolean}>;
type Payment=Readonly<{id:string;companyId:string;projectId:string;direction:string;date:string;currency:string;amount:string;kind:'AP'|'AR'|'OTHER'}>;
type Line=JournalLine&Readonly<{projectId:string|null;lineNo:number}>;
type Posting=Readonly<{id:string;companyId:string;periodId:string;eventKey:string;sourceType:string;date:string;currency:string;sealed:boolean;ruleRevisionId:string;lines:readonly Line[];receiptPin:string;batchReviewPin:string|null;actorUserId:string}>;
type Account=Readonly<{id:string;companyId:string;code:string;name:string;accountType:string}>;
const hold=():never=>{throw Error('OPERATIONAL_PAYMENT_HANDOFF_HOLD');};
const pin=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const sortId=<T extends {id:string}>(values:readonly T[])=>[...values].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);

/** Exact approved-payment census and sealed journal movements only. The
 * payment-date selection is the existing engine's supported event basis;
 * unposted is a custody gap, NOT an instruction to recognize a liability.
 * No opening balances, complete GL, bank reconciliation, tax or closing claim. */
export function buildOperationalPaymentHandoff(scope:Scope,payments:readonly Payment[],postings:readonly Posting[],accounts:readonly Account[]){
  if(![scope.companyId,scope.projectId,scope.periodId].every(postingUuid)||!postingDate(scope.from)||!postingDate(scope.through)||scope.from>scope.through||typeof scope.locked!=='boolean'||
    payments.length>1000||postings.length>1000||accounts.length>1000)return hold();
  const paymentMap=new Map<string,Payment>(),postedMap=new Map<string,Posting>(),journalIds=new Set<string>();
  const batchGroups=new Map<string,{payment:Payment;posting:Posting}[]>();
  let approvedInbound=0n,approvedOutbound=0n,postedInbound=0n,postedOutbound=0n;
  for(const p of sortId(payments)){
    if(!postingUuid(p.id)||paymentMap.has(p.id)||p.companyId!==scope.companyId||p.projectId!==scope.projectId||
      p.currency!=='THB'||!postingDate(p.date)||p.date<scope.from||p.date>scope.through||
      !['INBOUND','OUTBOUND'].includes(p.direction)||!['AP','AR','OTHER'].includes(p.kind)||
      (p.kind==='AP'&&p.direction!=='OUTBOUND')||(p.kind==='AR'&&p.direction!=='INBOUND'))return hold();
    const amount=thbSatang(p.amount);
    if(p.direction==='INBOUND')approvedInbound+=amount;else approvedOutbound+=amount;
    paymentMap.set(p.id,p);
  }
  for(const j of sortId(postings)){
    if(!postingUuid(j.id)||journalIds.has(j.id)||j.companyId!==scope.companyId||j.periodId!==scope.periodId||!j.sealed||
      j.sourceType!==PAYMENT_POSTING_SOURCE||j.currency!=='THB'||!postingUuid(j.ruleRevisionId)||!postingUuid(j.actorUserId)||!pin(j.receiptPin)||(j.batchReviewPin!==null&&!pin(j.batchReviewPin))||
      j.lines.length!==2||j.lines.some((l,i)=>l.companyId!==scope.companyId||l.projectId!==scope.projectId||l.lineNo!==i+1||!postingUuid(l.accountId))||
      j.lines[0]!.side!=='DEBIT'||j.lines[1]!.side!=='CREDIT'||j.lines[0]!.accountId===j.lines[1]!.accountId)return hold();
    const paymentId=j.eventKey.startsWith('OPERATIONAL_PAYMENT:')?j.eventKey.slice('OPERATIONAL_PAYMENT:'.length):'';
    const p=paymentMap.get(paymentId);
    if(!p||p.kind==='OTHER'||postedMap.has(paymentId)||p.date!==j.date||
      j.lines.some(l=>thbSatang(l.amount)!==thbSatang(p.amount)))return hold();
    if(p.direction==='INBOUND')postedInbound+=thbSatang(p.amount);else postedOutbound+=thbSatang(p.amount);
    postedMap.set(paymentId,j);journalIds.add(j.id);
    if(j.batchReviewPin!==null){const group=batchGroups.get(j.batchReviewPin)??[];group.push({payment:p,posting:j});batchGroups.set(j.batchReviewPin,group);}
  }
  // Reconstruct every complete atomic batch from the sealed, same-snapshot
  // audit population. A missing member or forged unrelated receipt changes the
  // batch hash; a mixed poster cannot be an atomic operation. Do not infer bank
  // clearance or external settlement from either a single or batch posting.
  const batches=[...batchGroups].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([batchReviewPin,group])=>{
    if(group.length<2||group.length>20||new Set(group.map(m=>m.posting.actorUserId)).size!==1)return hold();
    const sorted=[...group].sort((a,b)=>a.payment.id<b.payment.id?-1:a.payment.id>b.payment.id?1:0);
    const expected=operationalPostingBatchPin(sorted.map(({payment,posting})=>({
      selection:{companyId:scope.companyId,projectId:scope.projectId,paymentId:payment.id,direction:payment.direction as 'INBOUND'|'OUTBOUND'},
      reviewPin:posting.receiptPin,periodId:scope.periodId})));
    if(expected!==batchReviewPin)return hold();
    const sum=(direction:string)=>satangText(sorted.filter(m=>m.payment.direction===direction).reduce((n,m)=>n+thbSatang(m.payment.amount),0n));
    return {batchReviewPin,actorUserId:sorted[0]!.posting.actorUserId,memberCount:sorted.length,
      members:sorted.map(({payment,posting})=>({paymentId:payment.id,journalId:posting.id,reviewPin:posting.receiptPin,direction:payment.direction,amount:satangText(thbSatang(payment.amount))})),
      inbound:sum('INBOUND'),outbound:sum('OUTBOUND'),bankSettlementVerified:false as const};
  });
  const rows=sortId(payments).map(p=>{
    const journal=postedMap.get(p.id);
    return {paymentId:p.id,postingDate:p.date,direction:p.direction,kind:p.kind,amount:satangText(thbSatang(p.amount)),
      state:journal?'POSTED':p.kind==='OTHER'?'UNSUPPORTED_SOURCE':'NOT_POSTED',journalId:journal?.id??null,ruleRevisionId:journal?.ruleRevisionId??null,receiptPin:journal?.receiptPin??null,batchReviewPin:journal?.batchReviewPin??null};
  });
  const lines=sortId(postings).map(j=>j.lines);
  const balance=trialBalanceExport(scope.companyId,lines,accounts);
  const profitLoss=profitLossMovementExport(scope.companyId,lines,accounts);
  const totals={approvedInbound:satangText(approvedInbound),approvedOutbound:satangText(approvedOutbound),
    postedInbound:satangText(postedInbound),postedOutbound:satangText(postedOutbound),
    notPostedInbound:satangText(approvedInbound-postedInbound),notPostedOutbound:satangText(approvedOutbound-postedOutbound)};
  if(balance.totalDebit!==satangText(postedInbound+postedOutbound)||balance.totalCredit!==balance.totalDebit)return hold();
  const snapshotPin=createHash('sha256').update(JSON.stringify(['OPERATIONAL_PAYMENT_HANDOFF_V2',
    [scope.companyId,scope.projectId,scope.periodId,scope.from,scope.through,scope.locked],rows.map(r=>Object.values(r)),
    sortId(postings).map(j=>[j.id,j.lines.map(l=>[l.lineNo,l.accountId,l.side,satangText(thbSatang(l.amount))])]),
    balance.rows.map(r=>[r.accountId,r.accountCode,r.accountName,r.accountType,r.debit,r.credit,r.net]),batches])).digest('hex');
  return {scope:{...scope},basis:'APPROVED_PAYMENT_EVENT_MOVEMENTS_ONLY' as const,currencyCode:'THB' as const,rows,totals,balance,profitLoss,snapshotPin,batches,atomicBatchCount:batches.length,
    approvedPaymentCount:rows.length,postedPaymentCount:postedMap.size,notPostedPaymentCount:rows.length-postedMap.size,
    paymentCensusComplete:rows.length===postedMap.size,bankSettlementVerified:false as const,
    fullLedgerComplete:false as const,periodCloseAuthorized:false as const,statutoryReport:false as const};
}
