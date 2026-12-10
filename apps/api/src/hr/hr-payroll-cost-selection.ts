// D13 disposable source-selection rehearsal. Selection is not payable time,
// an allocation weight, authorization, or a posting decision.
type AttendancePin = {lineId:string;batchId:string;revisionId:string;version:number};
type Attendance = AttendancePin & {employmentRevisionId:string;recordedMinutes:number};
type ActualOvertime = {actualEvidenceId:string;requestRevisionId:string;employmentRevisionId:string;recordedActualMinutes:number;attendancePins:readonly AttendancePin[]};
type Source = {projectId:string|null;submittedObservations:readonly Attendance[];actualOvertimeObservations:readonly ActualOvertime[]};
type Draft = {state:'SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY';sourceCompletenessConfirmed:false;calculationAuthorized:false;exportAuthorized:false;postingAuthorized:false;period:{start:string;end:string;scheduledPayDate:string};rows:readonly {employeeId:string;days:readonly {workDate:string;locationSources:readonly Source[];reviewReasons:readonly string[]}[]}[]};
type Choice = {employeeId:string;workDate:string;projectId:string|null;kind:'ATTENDANCE'|'ACTUAL_OVERTIME';sourceId:string;decision:'OBSERVE'|'HOLD'};
const key=(x:Pick<Choice,'employeeId'|'workDate'|'projectId'|'kind'|'sourceId'>)=>JSON.stringify([x.employeeId,x.workDate,x.projectId,x.kind,x.sourceId]);
const pin=(x:AttendancePin)=>JSON.stringify([x.lineId,x.batchId,x.revisionId,x.version]);
const minutes=(n:number,min:number)=>Number.isSafeInteger(n)&&n>=min&&n<=1440;
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
/** Require an explicit disposition for every canonical recorded observation.
 * Preserve each exact pin; reject unknown, omitted or repeated selections.
 * Observation can be selected for a synthetic review only; unresolved days
 * and OT with a held attendance predecessor cannot enter that selection. */
export function reviewSyntheticPayrollCostSelection(draft:Draft,choices:readonly Choice[]){
 if(process.env.NODE_ENV!=='test'||draft.state!=='SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY'||draft.sourceCompletenessConfirmed!==false||draft.calculationAuthorized!==false||draft.exportAuthorized!==false||draft.postingAuthorized!==false||!draft.rows.length||draft.rows.length>1000||!Array.isArray(choices)||choices.length>20000)return null;
 const decisions=new Map<string,Choice>();
 for(const c of choices){if(!c||!['OBSERVE','HOLD'].includes(c.decision)||!['ATTENDANCE','ACTUAL_OVERTIME'].includes(c.kind)||decisions.has(key(c)))return null;decisions.set(key(c),c);}
 const result=[];const sourceIds=new Set<string>();
 for(const employee of draft.rows)for(const day of employee.days)for(const location of day.locationSources){
  const scope={employeeId:employee.employeeId,workDate:day.workDate,projectId:location.projectId};
  const attendance=new Map<string,{pin:string;employmentRevisionId:string;decision:Choice['decision']}>();
  const observedAttendance:Source['submittedObservations'][number][]=[],heldAttendance:Source['submittedObservations'][number][]=[];
  const observedOvertime:Source['actualOvertimeObservations'][number][]=[],heldOvertime:Source['actualOvertimeObservations'][number][]=[];
  for(const a of location.submittedObservations){
   const id=JSON.stringify(['ATTENDANCE',a.lineId]);if(!a.lineId||!a.employmentRevisionId||sourceIds.has(id)||!minutes(a.recordedMinutes,1))return null;sourceIds.add(id);
   const k=key({...scope,kind:'ATTENDANCE',sourceId:a.lineId}),choice=decisions.get(k);if(!choice||choice.decision==='OBSERVE'&&day.reviewReasons.length)return null;decisions.delete(k);
   attendance.set(a.lineId,{pin:pin(a),employmentRevisionId:a.employmentRevisionId,decision:choice.decision});
   (choice.decision==='OBSERVE'?observedAttendance:heldAttendance).push({lineId:a.lineId,batchId:a.batchId,revisionId:a.revisionId,version:a.version,employmentRevisionId:a.employmentRevisionId,recordedMinutes:a.recordedMinutes});
  }
  for(const o of location.actualOvertimeObservations){
   const id=JSON.stringify(['ACTUAL_OVERTIME',o.actualEvidenceId]);if(!o.actualEvidenceId||!o.employmentRevisionId||sourceIds.has(id)||!minutes(o.recordedActualMinutes,0)||!o.attendancePins.length)return null;sourceIds.add(id);
   const k=key({...scope,kind:'ACTUAL_OVERTIME',sourceId:o.actualEvidenceId}),choice=decisions.get(k);if(!choice||choice.decision==='OBSERVE'&&day.reviewReasons.length)return null;decisions.delete(k);
   const seen=new Set<string>();for(const p of o.attendancePins){const a=attendance.get(p.lineId);if(!a||seen.has(p.lineId)||a.pin!==pin(p)||a.employmentRevisionId!==o.employmentRevisionId||choice.decision==='OBSERVE'&&a.decision!=='OBSERVE')return null;seen.add(p.lineId);}
   (choice.decision==='OBSERVE'?observedOvertime:heldOvertime).push({actualEvidenceId:o.actualEvidenceId,requestRevisionId:o.requestRevisionId,employmentRevisionId:o.employmentRevisionId,recordedActualMinutes:o.recordedActualMinutes,attendancePins:[...o.attendancePins].sort((a,b)=>cmp(a.lineId,b.lineId)).map(p=>({...p}))});
  }
  const orderAttendance=(a:typeof observedAttendance[number],b:typeof observedAttendance[number])=>cmp(a.lineId,b.lineId);
  const orderOvertime=(a:typeof observedOvertime[number],b:typeof observedOvertime[number])=>cmp(a.actualEvidenceId,b.actualEvidenceId);
  result.push({...scope,reviewReasons:[...day.reviewReasons].sort(),observedAttendance:observedAttendance.sort(orderAttendance),heldAttendance:heldAttendance.sort(orderAttendance),observedOvertime:observedOvertime.sort(orderOvertime),heldOvertime:heldOvertime.sort(orderOvertime)});
 }
 if(decisions.size)return null;
 result.sort((a,b)=>cmp(JSON.stringify([a.employeeId,a.workDate,a.projectId]),JSON.stringify([b.employeeId,b.workDate,b.projectId])));
 return {state:'SYNTHETIC_COST_SOURCE_SELECTION_ONLY' as const,period:{...draft.period},rows:result,sourceCompletenessConfirmed:false as const,payableInputVerified:false as const,costAllocationAuthorized:false as const,calculationAuthorized:false as const,postingAuthorized:false as const,exportAuthorized:false as const};
}
