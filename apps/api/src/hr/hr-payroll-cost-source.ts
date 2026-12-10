// D13 source preparation only: no payable time, allocation weighting or posting.
type Location = {projectId:string|null;submittedLineIds:readonly string[];pendingLineIds:readonly string[];actualEvidenceIds:readonly string[];recordedSubmittedMinutes:number;recordedActualOvertimeMinutes:number;actualOvertimeObservations:readonly {actualEvidenceId:string;recordedActualMinutes:number}[];leaveObservations:readonly {currentApprovedNonCancellation:boolean}[]};
type Draft = {state:'SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY';sourceCompletenessConfirmed:false;calculationAuthorized:false;exportAuthorized:false;postingAuthorized:false;period:{start:string;end:string;scheduledPayDate:string};rows:readonly {employeeId:string;days:readonly {workDate:string;locationSources:readonly Location[];recordedSubmittedMinutes:number;recordedActualOvertimeMinutes:number;reviewReasons:readonly string[]}[]}[]};
type Census = {projectId:string|null;observedWorkerCount:number;submittedIntervals:number;rawSubmittedMinutes:number;pendingIntervals:number;actualOvertimeSources:number;positiveActualOvertimeSources:number;costAllocationAuthorized:false};
const compare=(a:string|null,b:string|null)=>a===b?0:a===null?-1:b===null?1:a<b?-1:1;
const count=(n:number)=>Number.isSafeInteger(n)&&n>=0;
const blank=()=>({locationDays:0,submittedIntervals:0,recordedSubmittedMinutes:0,pendingIntervals:0,actualOvertimeSources:0,positiveActualOvertimeSources:0,recordedActualOvertimeMinutes:0,approvedLeaveObservations:0});
type Counts=ReturnType<typeof blank>;
const add=(a:Counts,b:Counts)=>{for(const k of Object.keys(a) as (keyof Counts)[])a[k]+=b[k];};
const sourceCount=(a:Counts)=>a.submittedIntervals+a.pendingIntervals+a.actualOvertimeSources;
/** Reconcile the employee/location matrix against the independently observed
 * Company location census. Attendance and actual OT remain separate facts;
 * office (null), leave-only locations and no-source days stay distinguishable.
 * The projection is confidential and only committed inside readiness custody. */
export function prepareSyntheticPayrollCostSources(draft:Draft,census:readonly Census[]){
 if(process.env.NODE_ENV!=='test'||draft.state!=='SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY'||draft.sourceCompletenessConfirmed!==false||draft.calculationAuthorized!==false||draft.exportAuthorized!==false||draft.postingAuthorized!==false||!draft.rows.length||draft.rows.length>1000||census.length>1000)return null;
 const expectedDays:string[]=[];
 for(let day=Date.parse(draft.period.start+'T00:00:00Z'),end=Date.parse(draft.period.end+'T00:00:00Z');Number.isFinite(day)&&day<=end;day+=86400000){expectedDays.push(new Date(day).toISOString().slice(0,10));if(expectedDays.length>16)return null;}
 if(!expectedDays.length||expectedDays[0]!==draft.period.start||expectedDays.at(-1)!==draft.period.end)return null;
 const workers=new Set<string>(),lines=new Set<string>(),actuals=new Set<string>();
 const company=new Map<string|null,{totals:Counts;workers:Set<string>}>();
 const employees=[];
 for(const worker of [...draft.rows].sort((a,b)=>compare(a.employeeId,b.employeeId))){
  if(!worker.employeeId||workers.has(worker.employeeId)||worker.days.length!==expectedDays.length)return null;
  workers.add(worker.employeeId);
  const perLocation=new Map<string|null,Counts>(),reviewDays:string[]=[];let unobservedDays=0;
  const orderedDays=[...worker.days].sort((a,b)=>compare(a.workDate,b.workDate));
  for(const [index,day] of orderedDays.entries()){
   if(day.workDate!==expectedDays[index])return null;
   const seen=new Set<string|null>();let attendance=0,overtime=0;
   if(!day.locationSources.length)unobservedDays++;
   if(day.reviewReasons.length)reviewDays.push(day.workDate);
   for(const source of day.locationSources){
    const p=source.projectId;
    if((p!==null&&(!p||typeof p!=='string'))||seen.has(p)||!count(source.recordedSubmittedMinutes)||!count(source.recordedActualOvertimeMinutes))return null;
    seen.add(p);
    for(const line of [...source.submittedLineIds,...source.pendingLineIds]){if(!line||lines.has(line))return null;lines.add(line);}
    const evidence=new Set(source.actualEvidenceIds);if(evidence.size!==source.actualEvidenceIds.length||evidence.size!==source.actualOvertimeObservations.length)return null;
    let actualMinutes=0,positive=0;
    for(const actual of source.actualOvertimeObservations){if(!actual.actualEvidenceId||!evidence.delete(actual.actualEvidenceId)||actuals.has(actual.actualEvidenceId)||!count(actual.recordedActualMinutes)||actual.recordedActualMinutes>1440)return null;actuals.add(actual.actualEvidenceId);actualMinutes+=actual.recordedActualMinutes;if(actual.recordedActualMinutes>0)positive++;}
    if(actualMinutes!==source.recordedActualOvertimeMinutes)return null;
    const observed={locationDays:1,submittedIntervals:source.submittedLineIds.length,recordedSubmittedMinutes:source.recordedSubmittedMinutes,pendingIntervals:source.pendingLineIds.length,actualOvertimeSources:source.actualEvidenceIds.length,positiveActualOvertimeSources:positive,recordedActualOvertimeMinutes:actualMinutes,approvedLeaveObservations:source.leaveObservations.filter(l=>l.currentApprovedNonCancellation).length};
    if((observed.submittedIntervals===0)!==(observed.recordedSubmittedMinutes===0))return null;
    const employeeTotal=perLocation.get(p)??blank();add(employeeTotal,observed);perLocation.set(p,employeeTotal);
    const all=company.get(p)??{totals:blank(),workers:new Set<string>()};add(all.totals,observed);if(sourceCount(observed)>0)all.workers.add(worker.employeeId);company.set(p,all);
    attendance+=observed.recordedSubmittedMinutes;overtime+=actualMinutes;
   }
   if(attendance!==day.recordedSubmittedMinutes||overtime!==day.recordedActualOvertimeMinutes)return null;
  }
  employees.push({employeeId:worker.employeeId,calendarDays:expectedDays.length,unobservedDays,reviewDays,locations:[...perLocation].sort(([a],[b])=>compare(a,b)).map(([projectId,totals])=>({projectId,...totals})),allocationInput:'NOT_VERIFIED' as const});
 }
 const byLocation=new Map<string|null,Census>();
 for(const row of census){if(byLocation.has(row.projectId)||row.costAllocationAuthorized!==false||![row.observedWorkerCount,row.submittedIntervals,row.rawSubmittedMinutes,row.pendingIntervals,row.actualOvertimeSources,row.positiveActualOvertimeSources].every(count))return null;byLocation.set(row.projectId,row);}
 const locations=[...company].sort(([a],[b])=>compare(a,b)).map(([projectId,{totals,workers}])=>({projectId,observedWorkerCount:workers.size,...totals}));
 for(const row of locations){
  const prior=byLocation.get(row.projectId);
  if(sourceCount(row)===0){if(prior)return null;continue;}
  if(!prior||prior.observedWorkerCount!==row.observedWorkerCount||prior.submittedIntervals!==row.submittedIntervals||prior.rawSubmittedMinutes!==row.recordedSubmittedMinutes||prior.pendingIntervals!==row.pendingIntervals||prior.actualOvertimeSources!==row.actualOvertimeSources||prior.positiveActualOvertimeSources!==row.positiveActualOvertimeSources)return null;
  byLocation.delete(row.projectId);
 }
 if(byLocation.size)return null;
 return {state:'SYNTHETIC_PAYROLL_COST_SOURCE_ONLY' as const,period:{...draft.period},employees,locations,sourceCompletenessConfirmed:false as const,payableInputVerified:false as const,costAllocationAuthorized:false as const,calculationAuthorized:false as const,exportAuthorized:false as const,postingAuthorized:false as const};
}
