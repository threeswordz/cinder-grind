// Pure command binding for disposable, source-reviewed asset/payroll drafts.
// A complete period/rule partition is required, not caller supplied totals.
import {createHash} from 'node:crypto';
export type ReviewedLine=Readonly<{periodId:string;ruleId:string;accountId:string;projectId:string|null;side:'DEBIT'|'CREDIT';amountTHB:string}>;
export type DraftTarget=Readonly<{periodId:string;ruleId:string;draftId:string;expectedVersion:number;fixturePostingDate:string;previous?:Readonly<{draftId:string;commandPin:string}>}>;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hold=():never=>{throw Error('SYNTHETIC_REVIEWED_DRAFT_COMMAND_HOLD');};
const group=(periodId:string,ruleId:string)=>periodId+'/'+ruleId;
const day=(v:string)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const normalized=(value:string)=>{
 if(typeof value!=='string'||!/^\d{1,17}(?:\.\d{1,2})?$/.test(value))return hold();
 const [whole,fraction='']=value.split('.'),n=BigInt(whole!)*100n+BigInt(fraction.padEnd(2,'0'));
 if(n<=0n||n>9223372036854775807n)return hold();
 return {n,text:(n/100n).toString()+'.'+(n%100n).toString().padStart(2,'0')};
};
function sourceEventKey(identity:readonly string[]){
 const h=createHash('sha256').update(JSON.stringify(identity)).digest('hex');
 return 'SYNTHETIC:'+h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);
}
export function reviewedAssetRegisterEventKey(companyId:string,periodId:string){
 if(!uuid.test(companyId)||!uuid.test(periodId))return hold();
 return sourceEventKey(['SYNTHETIC_REVIEWED_ASSET_SOURCE_V2',companyId,'REGISTER',periodId]);
}
export function prepareReviewedJournalDraftCommands(kind:'ASSET'|'PAYROLL',companyId:string,actorId:string,reviewPin:string,sourceKey:string,
 lines:readonly ReviewedLine[],targets:readonly DraftTarget[]){
 if(!['ASSET','PAYROLL'].includes(kind)||(kind==='ASSET'?sourceKey!=='REGISTER':!day(sourceKey))||!uuid.test(companyId)||!uuid.test(actorId)||!/^[a-f0-9]{64}$/.test(reviewPin)||
  !Array.isArray(lines)||lines.length<2||lines.length>10000||!Array.isArray(targets)||!targets.length||targets.length>100||
  (kind==='PAYROLL'&&targets.length!==1))return hold();
 const byGroup=new Map<string,{accountId:string;projectId:string|null;side:'DEBIT'|'CREDIT';amount:string;n:bigint}[]>();
 for(const line of lines){
  if(!line||![line.periodId,line.ruleId,line.accountId].every(x=>uuid.test(x))||
     (line.projectId!==null&&!uuid.test(line.projectId))||!['DEBIT','CREDIT'].includes(line.side))return hold();
  const key=group(line.periodId,line.ruleId),arr=byGroup.get(key)??[],amount=normalized(line.amountTHB);
  arr.push({accountId:line.accountId,projectId:line.projectId,side:line.side,amount:amount.text,n:amount.n});
  byGroup.set(key,arr);
 }
 // Validate the complete target/predecessor graph before sorting or building
 // any command. A predecessor must be external to this batch and cannot be
 // consumed by two selected period replacements.
 const ids=new Set<string>(),priorIds=new Set<string>(),assetPeriods=new Set<string>();
 for(const t of targets){
  if(!t||![t.periodId,t.ruleId,t.draftId].every(x=>typeof x==='string'&&uuid.test(x))||ids.has(t.draftId)||
    !Number.isSafeInteger(t.expectedVersion)||t.expectedVersion<0||t.expectedVersion>=2147483647||!day(t.fixturePostingDate))return hold();
  if(t.expectedVersion===0?t.previous!==undefined:
    (!t.previous||typeof t.previous.draftId!=='string'||!uuid.test(t.previous.draftId)||
      typeof t.previous.commandPin!=='string'||!/^[a-f0-9]{64}$/.test(t.previous.commandPin)||priorIds.has(t.previous.draftId)))return hold();
  ids.add(t.draftId);
  if(t.previous)priorIds.add(t.previous.draftId);
 }
 if([...priorIds].some(id=>ids.has(id)))return hold();
 const commands=[...targets].sort((a,b)=>group(a.periodId,a.ruleId).localeCompare(group(b.periodId,b.ruleId))).map(t=>{
  // A persisted asset register draft owns the entire selected period.
  // Alternative or split rule mappings cannot create parallel versions.
  if(kind==='ASSET'&&assetPeriods.has(t.periodId))return hold();
  assetPeriods.add(t.periodId);
  const key=group(t.periodId,t.ruleId),rows=byGroup.get(key);
  if(!rows||rows.length<2||rows.length>1000)return hold();
  byGroup.delete(key);
  const debit=rows.filter(l=>l.side==='DEBIT').reduce((sum,l)=>sum+l.n,0n);
  const credit=rows.filter(l=>l.side==='CREDIT').reduce((sum,l)=>sum+l.n,0n);
  if(debit<=0n||debit!==credit||debit>9223372036854775807n)return hold();
  // One reviewed payroll population per Company/payroll period. A fresh
  // GL rule or alternate target period is mapping metadata, not a new
  // payroll source event; allow only the existing append-only version chain.
  // Asset register custody is one reviewed register per Company/GL period.
  const eventKey=kind==='PAYROLL'?sourceEventKey(['SYNTHETIC_REVIEWED_PAYROLL_SOURCE_V2',companyId,sourceKey]):
   reviewedAssetRegisterEventKey(companyId,t.periodId);
  return {draftId:t.draftId,expectedVersion:t.expectedVersion,...(t.previous?{previous:{draftId:t.previous.draftId,commandPin:t.previous.commandPin}}:{}),command:{sourceEventKey:eventKey,
   periodId:t.periodId,ruleRevisionId:t.ruleId,postingDate:t.fixturePostingDate,
   lines:rows.map(({n,...l})=>l).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))}};
 });
 if(byGroup.size)return hold();
 const commandPin=createHash('sha256').update(JSON.stringify(['SYNTHETIC_REVIEWED_JOURNAL_COMMAND_V2',kind,companyId,actorId,reviewPin,commands])).digest('hex');
 return {commands,commandPin};
}

// The asset fixture reviews exact canonical GL period dates. The held save
// must not accept a different date within that period merely because the
// generic draft command would accept it. This is only a synthetic anchor,
// not an operational depreciation posting-date policy.
export function assertReviewedAssetPostingDates(periods:readonly Readonly<{id:string;startDate:string}>[],targets:readonly DraftTarget[]):void {
 if(!Array.isArray(periods)||!periods.length||!Array.isArray(targets)||!targets.length||
    periods.some(p=>!p||!uuid.test(p.id)||!day(p.startDate))||new Set(periods.map(p=>p.id)).size!==periods.length)return hold();
 const dates=new Map(periods.map(p=>[p.id,p.startDate]));
 if(targets.some(t=>!t||dates.get(t.periodId)!==t.fixturePostingDate)||
    new Set(targets.map(t=>t.periodId)).size!==dates.size)return hold();
}
