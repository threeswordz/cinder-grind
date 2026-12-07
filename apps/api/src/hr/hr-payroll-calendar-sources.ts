type Kind='WORK_DAY'|'WEEKLY_REST'|'HOLIDAY';
type CalendarDay={projectId:string|null;date:string;kind:Kind;revisionId:string};
type Submitted={employeeId:string;sourceProjectId:string|null;workDate:string;recordedMinutes:number};
type Pending={employeeId:string;projectId:string|null;workDate:string};
type Overtime={scope:{employeeId:string;projectId:string|null};rows:readonly {workDate:string;recordedActualMinutes:number}[]};
type Leave=Pending&{currentRevisionObserved:boolean;operation:string;approvalState:string|null};
/** Join already authorized observations to explicit dated calendar sources. No
 * absence, payable minutes, holiday entitlement, rates or cost allocation. */
export function reconcileCalendarSources(calendar:readonly CalendarDay[],submitted:readonly Submitted[],pending:readonly Pending[],overtime:readonly Overtime[],leave:readonly Leave[]){
 const key=(projectId:string|null,date:string)=>JSON.stringify([projectId,date]);
 const days=new Map<string,CalendarDay>();
 for(const d of calendar){const k=key(d.projectId,d.date);if(days.has(k)||!d.revisionId||!['WORK_DAY','WEEKLY_REST','HOLIDAY'].includes(d.kind))return null;days.set(k,d);}
 const groups=new Map<string,{day:CalendarDay;workers:Set<string>;submittedIntervals:number;rawSubmittedMinutes:number;pendingIntervals:number;actualOvertimeSources:number;positiveActualOvertimeSources:number;approvedLeaveSources:number;otherLeaveSources:number}>();
 const get=(projectId:string|null,date:string,employeeId:string)=>{
  const k=key(projectId,date),day=days.get(k);if(!day||!employeeId)return null;
  const g=groups.get(k)??{day,workers:new Set<string>(),submittedIntervals:0,rawSubmittedMinutes:0,pendingIntervals:0,actualOvertimeSources:0,positiveActualOvertimeSources:0,approvedLeaveSources:0,otherLeaveSources:0};
  g.workers.add(employeeId);groups.set(k,g);return g;
 };
 for(const l of submitted){const g=get(l.sourceProjectId,l.workDate,l.employeeId);if(!g||!Number.isSafeInteger(l.recordedMinutes)||l.recordedMinutes<=0||l.recordedMinutes>1440)return null;g.submittedIntervals++;g.rawSubmittedMinutes+=l.recordedMinutes;}
 for(const l of pending){const g=get(l.projectId,l.workDate,l.employeeId);if(!g)return null;g.pendingIntervals++;}
 for(const m of overtime)for(const l of m.rows){const g=get(m.scope.projectId,l.workDate,m.scope.employeeId);if(!g||!Number.isSafeInteger(l.recordedActualMinutes)||l.recordedActualMinutes<0||l.recordedActualMinutes>1440)return null;g.actualOvertimeSources++;if(l.recordedActualMinutes>0)g.positiveActualOvertimeSources++;}
 for(const l of leave){const g=get(l.projectId,l.workDate,l.employeeId);if(!g)return null;if(l.currentRevisionObserved&&l.operation!=='CANCELLATION'&&l.approvalState==='APPROVED')g.approvedLeaveSources++;else g.otherLeaveSources++;}
 return [...groups.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,g])=>({projectId:g.day.projectId,date:g.day.date,calendarKind:g.day.kind,calendarRevisionId:g.day.revisionId,observedWorkerCount:g.workers.size,submittedIntervals:g.submittedIntervals,rawSubmittedMinutes:g.rawSubmittedMinutes,pendingIntervals:g.pendingIntervals,actualOvertimeSources:g.actualOvertimeSources,positiveActualOvertimeSources:g.positiveActualOvertimeSources,approvedLeaveSources:g.approvedLeaveSources,otherLeaveSources:g.otherLeaveSources,payableInput:'NOT_VERIFIED' as const}));
}
