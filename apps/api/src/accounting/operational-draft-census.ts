import {createHash} from 'node:crypto';
type Draft={id:string;companyId:string;sourceEventKey:string;version:number;periodId:string;journal:{id:string;periodId:string;sealedAt:Date|null}|null};
export type LatestDraftFact={draftId:string;companyId:string;sourceEventKey:string;version:number;periodId:string;journalId:string|null;journalPeriodId:string|null;sealed:boolean};
const hold=():never=>{throw Error('OPERATIONAL_CLOSE_REVIEW_HOLD');};
const order=(a:string,b:string)=>a<b?-1:a>b?1:0;
const tuple=(d:LatestDraftFact)=>[d.draftId,d.companyId,d.sourceEventKey,d.version,d.periodId,d.journalId,d.journalPeriodId,d.sealed];
/** Independent latest-version SQL membership across all Company periods.
 * Only a count and opaque proof enter the close result, not held draft facts. */
export function reconcileLatestDraftCensus(companyId:string,periodId:string,drafts:readonly Draft[],facts:readonly LatestDraftFact[]){
 if(drafts.length>1000||facts.length>1000)return hold();
 const latest=new Map<string,Draft>(),ids=new Set<string>(),versions=new Set<string>();
 for(const d of drafts){
  const key=JSON.stringify([d.sourceEventKey,d.version]);
  if(d.companyId!==companyId||ids.has(d.id)||versions.has(key)||!Number.isSafeInteger(d.version)||d.version<1||!d.sourceEventKey||d.journal&&d.journal.periodId!==d.periodId)return hold();
  ids.add(d.id);versions.add(key);
  const prev=latest.get(d.sourceEventKey);if(!prev||prev.version<d.version)latest.set(d.sourceEventKey,d);
 }
 if(latest.size!==facts.length)return hold();
 for(const d of drafts)if(d.journal&&latest.get(d.sourceEventKey)?.id!==d.id)return hold();
 const seen=new Set<string>();let unposted=0;
 for(const f of facts){
  const d=latest.get(f.sourceEventKey);
  if(!d||seen.has(f.sourceEventKey)||JSON.stringify(tuple(f))!==JSON.stringify([d.id,d.companyId,d.sourceEventKey,d.version,d.periodId,d.journal?.id??null,d.journal?.periodId??null,!!d.journal?.sealedAt]))return hold();
  seen.add(f.sourceEventKey);
  if(f.periodId===periodId&&!f.sealed)unposted++;
 }
 return {unposted,pin:createHash('sha256').update(JSON.stringify(['ACC08_LATEST_DRAFT_CENSUS_V1',companyId,periodId,[...facts].sort((a,b)=>order(a.draftId,b.draftId)).map(tuple)])).digest('hex')};
}
