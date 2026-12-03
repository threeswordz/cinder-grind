// Technical observations for the already isolated synthetic ledger only.
// No observation constitutes accountant acceptance or permission to close.
export type CloseDraft = {id:string;companyId:string;periodId:string;ruleRevisionId:string;sourceEventKey:string;version:number};
export type CloseJournal = {id:string;companyId:string;periodId:string;ruleRevisionId:string;sourceEventKey:string;sealedAt:Date|null;draftRevisionId:string|null};
export function observeSyntheticClose(scope:{companyId:string;periodId:string;ruleRevisionId:string;closedAt:Date|null},drafts:readonly CloseDraft[],journals:readonly CloseJournal[]){
 const invalid=():never=>{throw Error('GL_CLOSE_EVIDENCE_INVALID');};
 if(!scope.companyId||!scope.periodId||!scope.ruleRevisionId||drafts.length>1000||journals.length>1000)return invalid();
 const latest=new Map<string,CloseDraft>(),byDraft=new Map<string,CloseDraft>(),versions=new Set<string>();
 for(const d of drafts){
  const identity=JSON.stringify([d.sourceEventKey,d.version]);
  if(!d.id||!d.periodId||!d.sourceEventKey||d.companyId!==scope.companyId||d.ruleRevisionId!==scope.ruleRevisionId||!Number.isSafeInteger(d.version)||d.version<1||byDraft.has(d.id)||versions.has(identity))return invalid();
  byDraft.set(d.id,d);versions.add(identity);
  const previous=latest.get(d.sourceEventKey);if(!previous||previous.version<d.version)latest.set(d.sourceEventKey,d);
 }
 const journalIds=new Set<string>(),eventKeys=new Set<string>(),sealedDrafts=new Set<string>();
 let unsealed=0,sealed=0;
 for(const j of journals){
  if(!j.id||!j.sourceEventKey||j.companyId!==scope.companyId||j.ruleRevisionId!==scope.ruleRevisionId||j.periodId!==scope.periodId||journalIds.has(j.id)||eventKeys.has(j.sourceEventKey))return invalid();
  journalIds.add(j.id);eventKeys.add(j.sourceEventKey);
  if(j.draftRevisionId!==null){
   const d=byDraft.get(j.draftRevisionId);
   if(!d||d.periodId!==scope.periodId||d.sourceEventKey!==j.sourceEventKey||latest.get(d.sourceEventKey)?.id!==d.id)return invalid();
   if(j.sealedAt!==null)sealedDrafts.add(d.id);
  }
  if(j.sealedAt===null)unsealed++;else if(j.sealedAt instanceof Date&&Number.isFinite(j.sealedAt.getTime()))sealed++;else return invalid();
 }
 const current=[...latest.values()].filter(d=>d.periodId===scope.periodId);
 return {periodId:scope.periodId,syntheticOnly:true as const,locked:scope.closedAt!==null,latestDraftCount:current.length,latestUnpostedDraftCount:current.filter(d=>!sealedDrafts.has(d.id)).length,sealedJournalCount:sealed,unsealedJournalCount:unsealed,closeAuthorized:false as const,actualFinancialClose:false as const,writeCount:0 as const};
}
