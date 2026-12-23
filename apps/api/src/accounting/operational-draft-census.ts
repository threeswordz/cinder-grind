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

export type DraftRevisionFact=LatestDraftFact&{latest:boolean};
/** Reconcile every revision, not just the latest population. SQL calculates
 * latest across all Company periods; the ORM independently resolves versions.
 * Only aggregate selected-period states and a proof leave the service. */
export function reconcileDraftHistory(companyId:string,periodId:string,drafts:readonly Draft[],facts:readonly DraftRevisionFact[]){
 if(drafts.length!==facts.length||drafts.length>1000)return hold();
 const byId=new Map(drafts.map(d=>[d.id,d])),seen=new Set<string>();
 let selectedVersions=0,supersededSelected=0,latestSelected=0,latestUnlinked=0,latestUnsealed=0,latestSealed=0;
 for(const f of facts){
  const d=byId.get(f.draftId);
  if(!d||seen.has(f.draftId)||typeof f.latest!=='boolean'||JSON.stringify(tuple(f))!==JSON.stringify([d.id,d.companyId,d.sourceEventKey,d.version,d.periodId,d.journal?.id??null,d.journal?.periodId??null,!!d.journal?.sealedAt]))return hold();
  seen.add(f.draftId);
  if(f.periodId!==periodId)continue;
  selectedVersions++;
  if(!f.latest){supersededSelected++;continue;}
  latestSelected++;
  if(!f.journalId)latestUnlinked++;else if(f.sealed)latestSealed++;else latestUnsealed++;
 }
 const latest=reconcileLatestDraftCensus(companyId,periodId,drafts,facts.filter(f=>f.latest));
 if(latestUnlinked+latestUnsealed!==latest.unposted||latestSelected!==latestUnlinked+latestUnsealed+latestSealed||selectedVersions!==latestSelected+supersededSelected)return hold();
 const censusPin=createHash('sha256').update(JSON.stringify(['ACC08_RECORDED_DRAFT_HISTORY_V1',companyId,periodId,latest.pin,[...facts].sort((a,b)=>order(a.draftId,b.draftId)).map(f=>[...tuple(f),f.latest])])).digest('hex');
 return {unposted:latest.unposted,basis:'SELECTED_PERIOD_RECORDED_DRAFT_HISTORY' as const,selectedVersions,supersededSelected,latestSelected,latestUnlinked,latestUnsealed,latestSealed,censusPin,fullLedgerComplete:false as const,postingAuthorized:false as const};
}
