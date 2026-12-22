// Compare only facts exposed by the existing selected-period read models.
// Latest draft counts are Company/rule-wide observations and cannot be inferred
// from a selected-period draft list; unsealed journals are not movement rows.
type Period={id:string;companyId:string;startDate:string;endDate:string};
type Master={periods:readonly Period[];accounts:readonly {id:string;companyId:string;code:string;name:string;accountType:string}[]};
type Report={balance:{periodId:string;startDate:string;endDate:string;journalCount:number;rows:readonly {accountId:string;accountCode:string;accountName:string;accountType:string}[]};
 drafts:readonly {id:string;sourceEventKey:string;version:number;postingDate:string;journal:{id:string}|null}[];
 journals:readonly {id:string;sourceEventKey:string;postingDate:string;draftRevisionId:string|null}[]};
function day(v:string):string|null{
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}(?:T00:00:00\.000Z)?$/.test(v))return null;
 const d=v.slice(0,10),date=new Date(d+'T00:00:00.000Z');return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===d?d:null;
}
export function reconcileCloseSources(companyId:string,periodId:string,master:Master|undefined,report:Report|undefined):boolean{
 if(!companyId||!periodId||!master||!report)return false;
 try{
  const periods=master.periods.filter(p=>p.id===periodId&&p.companyId===companyId);
  const p=periods[0];if(periods.length!==1||!p)return false;
  const start=day(p.startDate),end=day(p.endDate),b=report.balance;
  if(!start||!end||start>end||b.periodId!==periodId||day(b.startDate)!==start||day(b.endDate)!==end||b.journalCount!==report.journals.length)return false;
  const accounts=new Map(master.accounts.map(a=>[a.id,a]));
  if(accounts.size!==master.accounts.length||master.accounts.some(a=>a.companyId!==companyId))return false;
  const movementIds=new Set<string>();
  for(const m of b.rows){const a=accounts.get(m.accountId);if(!a||movementIds.has(m.accountId)||a.code!==m.accountCode||a.name!==m.accountName||a.accountType!==m.accountType)return false;movementIds.add(m.accountId);}
  const drafts=new Map<string,Report['drafts'][number]>(),versions=new Set<string>(),draftForJournal=new Map<string,string>();
  for(const d of report.drafts){const date=day(d.postingDate),version=JSON.stringify([d.sourceEventKey,d.version]);if(!d.id||!d.sourceEventKey||!Number.isSafeInteger(d.version)||d.version<1||!date||date<start||date>end||drafts.has(d.id)||versions.has(version))return false;drafts.set(d.id,d);versions.add(version);
   // The persisted relation is one-to-one, including unsealed journals. A
   // distinct unsealed journal need not appear in the sealed movement list.
   if(d.journal!==null){const id=d.journal?.id;if(typeof id!=='string'||!id||draftForJournal.has(id))return false;draftForJournal.set(id,d.id);}
  }
  const journalIds=new Set<string>(),events=new Set<string>();
  for(const j of report.journals){const date=day(j.postingDate);if(!j.id||!j.sourceEventKey||!date||date<start||date>end||journalIds.has(j.id)||events.has(j.sourceEventKey))return false;journalIds.add(j.id);events.add(j.sourceEventKey);
   const claimed=draftForJournal.get(j.id);
   if(j.draftRevisionId===null){if(claimed!==undefined)return false;}
   else{const d=drafts.get(j.draftRevisionId);if(!d||claimed!==d.id||d.sourceEventKey!==j.sourceEventKey||day(d.postingDate)!==date||d.journal?.id!==j.id)return false;}
  }
  return true;
 }catch{return false;}
}
