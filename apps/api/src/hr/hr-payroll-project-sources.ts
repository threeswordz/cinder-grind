type Submitted = {lineId:string;employeeId:string;sourceProjectId:string|null;recordedMinutes:number};
type Pending = {lineId:string;employeeId:string;projectId:string|null};
type Overtime = {scope:{companyId:string;employeeId:string;projectId:string|null};rows:readonly {requestRevisionId:string;workDate:string;recordedActualMinutes:number}[]};
/** Reconcile canonical, already authorized same-Company source inputs by location.
 * No allocation weights, payable time, wage amounts, or posting authority. */
export function reconcilePayrollProjectSources(companyId:string,submitted:readonly Submitted[],pending:readonly Pending[],overtime:readonly Overtime[]) {
 const locations=new Map<string|null,{workers:Set<string>;submittedIntervals:number;rawSubmittedMinutes:number;pendingIntervals:number;actualOvertimeSources:number;positiveActualOvertimeSources:number}>();
 const seenLines=new Set<string>(),seenOvertime=new Set<string>();
 const get=(projectId:string|null,employeeId:string)=>{
  let row=locations.get(projectId);
  if(!row){row={workers:new Set<string>(),submittedIntervals:0,rawSubmittedMinutes:0,pendingIntervals:0,actualOvertimeSources:0,positiveActualOvertimeSources:0};locations.set(projectId,row);}
  row.workers.add(employeeId);return row;
 };
 for(const l of submitted){
  if(!l.lineId||seenLines.has(l.lineId)||!Number.isSafeInteger(l.recordedMinutes)||l.recordedMinutes<=0||l.recordedMinutes>1440)return null;
  seenLines.add(l.lineId);const row=get(l.sourceProjectId,l.employeeId);row.submittedIntervals++;row.rawSubmittedMinutes+=l.recordedMinutes;
 }
 for(const l of pending){if(!l.lineId||seenLines.has(l.lineId))return null;seenLines.add(l.lineId);get(l.projectId,l.employeeId).pendingIntervals++;}
 for(const m of overtime){
  if(m.scope.companyId!==companyId)return null;
  for(const l of m.rows){
   const key=JSON.stringify([l.requestRevisionId,l.workDate]);
   if(!l.requestRevisionId||!l.workDate||seenOvertime.has(key)||!Number.isSafeInteger(l.recordedActualMinutes)||l.recordedActualMinutes<0||l.recordedActualMinutes>1440)return null;
   seenOvertime.add(key);const row=get(m.scope.projectId,m.scope.employeeId);row.actualOvertimeSources++;if(l.recordedActualMinutes>0)row.positiveActualOvertimeSources++;
  }
 }
 return [...locations.entries()].sort(([a],[b])=>a===b?0:a===null?-1:b===null?1:a<b?-1:1).map(([projectId,{workers,...counts}])=>({projectId,observedWorkerCount:workers.size,...counts,costAllocationAuthorized:false as const}));
}
