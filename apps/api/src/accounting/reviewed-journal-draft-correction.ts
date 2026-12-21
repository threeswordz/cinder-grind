// Independent exact satang comparison of persisted, unposted reviewed draft
// versions. This is a reconciliation receipt, not a posting/reversal command.
import {createHash} from 'node:crypto';
const hold=():never=>{throw Error('SYNTHETIC_REVIEWED_DRAFT_CORRECTION_HOLD');};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const pin=/^[0-9a-f]{64}$/;
const max=999999999999999999n;
type Direction='DEBIT'|'CREDIT';
type Draft=Readonly<{id:string;sourceEventKey:string;periodId:string;version:number;lines:unknown}>;
type Delta={accountId:string;projectId:string|null;side:Direction;amountSatang:string};
function persistedFacts(lines:unknown){
 if(!Array.isArray(lines)||lines.length<2||lines.length>1000)return hold();
 let debit=0n,credit=0n;
 const projects=new Set<string>(),net=new Map<string,bigint>();
 for(const row of lines){
  if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).length!==4||
   typeof row.accountId!=='string'||!uuid.test(row.accountId)||
   (row.projectId!==null&&(typeof row.projectId!=='string'||!uuid.test(row.projectId)))||
   !['DEBIT','CREDIT'].includes(row.side)||typeof row.amount!=='string'||
   !/^(0|[1-9]\d{0,15})\.\d{2}$/.test(row.amount))return hold();
  const n=BigInt(row.amount.replace('.',''));
  if(n<=0n||n>max)return hold();
  if(row.projectId!==null)projects.add(row.projectId);
  const key=JSON.stringify([row.accountId,row.projectId]);
  if(row.side==='DEBIT')debit+=n;else credit+=n;
  net.set(key,(net.get(key)??0n)+(row.side==='DEBIT'?n:-n));
 }
 if(debit!==credit||debit>max)return hold();
 return {debit,credit,net,projects};
}
export function reviewedDraftProjectIds(lines:unknown){return [...persistedFacts(lines).projects].sort();}
export function reconcileReviewedDraftCorrection(previous:Draft,next:Draft,previousPin:string,commandPin:string){
 if(!previous||!next||!uuid.test(previous.id)||!uuid.test(next.id)||previous.id===next.id||
    !uuid.test(previous.periodId)||previous.periodId!==next.periodId||
    typeof previous.sourceEventKey!=='string'||!previous.sourceEventKey.startsWith('SYNTHETIC:')||!uuid.test(previous.sourceEventKey.slice(10))||
    previous.sourceEventKey!==next.sourceEventKey||!Number.isSafeInteger(previous.version)||previous.version<1||
    next.version!==previous.version+1||typeof previousPin!=='string'||!pin.test(previousPin)||
    typeof commandPin!=='string'||!pin.test(commandPin)||commandPin===previousPin)return hold();
 const before=persistedFacts(previous.lines),after=persistedFacts(next.lines);
 const offsets:Delta[]=[];
 let debit=0n,credit=0n;
 for(const key of [...new Set([...before.net.keys(),...after.net.keys()])].sort()){
  const n=(after.net.get(key)??0n)-(before.net.get(key)??0n);
  if(n===0n)continue;
  const [accountId,projectId]=JSON.parse(key) as [string,string|null];
  const side=n>0n?'DEBIT':'CREDIT',amount=n>0n?n:-n;
  if(side==='DEBIT')debit+=amount;else credit+=amount;
  offsets.push({accountId,projectId,side,amountSatang:amount.toString()});
 }
 if(debit!==credit)return hold();
 // Pin both immutable row identities, exact facts and the offset vector.
 const correctionPin=createHash('sha256').update(JSON.stringify([
  'SYNTHETIC_REVIEWED_DRAFT_CORRECTION_V1',previous.id,next.id,previous.sourceEventKey,previous.periodId,
  previous.version,next.version,previousPin,commandPin,previous.lines,next.lines,offsets,
 ])).digest('hex');
 return {previousDraftId:previous.id,replacementDraftId:next.id,periodId:next.periodId,previousVersion:previous.version,
  replacementVersion:next.version,previousCommandPin:previousPin,replacementCommandPin:commandPin,
  previousDebitSatang:before.debit.toString(),previousCreditSatang:before.credit.toString(),
  replacementDebitSatang:after.debit.toString(),replacementCreditSatang:after.credit.toString(),
  basisDeltaSatang:(after.debit-before.debit).toString(),offsetDebitSatang:debit.toString(),offsetCreditSatang:credit.toString(),
  offsets,correctionPin,postingAuthorized:false as const,journalPosted:false as const};
}
