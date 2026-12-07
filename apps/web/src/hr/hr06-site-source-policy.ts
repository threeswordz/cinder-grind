/** UI preflight only. The server remains authoritative for live access, roster and lifecycle. */
export type SiteSourceQuery = { isSuccess:boolean; isFetching:boolean; isError:boolean; isPaused:boolean };
export type SiteSourceAction = 'CREATE'|'EDIT'|'SUBMIT'|'RESUBMIT';
export type SiteSourceSnapshot = { id:string; version:number; state:'DRAFT'|'RETURNED'|'SUBMITTED' };
export function siteSourcesReady(roster:SiteSourceQuery,allocations:SiteSourceQuery,dayValid:boolean):boolean {
  return dayValid && [roster,allocations].every(q=>q.isSuccess&&!q.isFetching&&!q.isError&&!q.isPaused);
}
export function canWriteSiteSource(action:SiteSourceAction,snapshot:SiteSourceSnapshot|null,changed:boolean,lineCount:number,reason:string,ready:boolean):boolean {
  if(!ready||lineCount<1||lineCount>1000)return false;
  if(action==='CREATE')return !snapshot&&changed;
  if(!snapshot||snapshot.state==='SUBMITTED')return false;
  if(action==='EDIT')return changed&&!!reason.trim();
  return !changed&&(action==='SUBMIT'?snapshot.state==='DRAFT':action==='RESUBMIT'&&snapshot.state==='RETURNED');
}
export function assertSiteSourceReceipt(snapshot:SiteSourceSnapshot|null,receipt:{id:string;version:number}):void {
  if(receipt.version!==(snapshot?.version??0)+1||(snapshot!==null&&receipt.id!==snapshot.id))throw new Error('unexpected attendance receipt');
}
