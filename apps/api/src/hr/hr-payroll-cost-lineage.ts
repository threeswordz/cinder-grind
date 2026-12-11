// Disposable D13 verification: bind the selected partition to canonical observations.
type Pin={lineId:string;batchId:string;revisionId:string;version:number};
type Attendance=Pin&{employmentRevisionId:string;recordedMinutes:number};
type Overtime={actualEvidenceId:string;requestRevisionId:string;employmentRevisionId:string;recordedActualMinutes:number;attendancePins:readonly Pin[]};
type Period={start:string;end:string;scheduledPayDate:string};
type Draft={state:'SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY';period:Period;rows:readonly {employeeId:string;days:readonly {workDate:string;locationSources:readonly {projectId:string|null;submittedLineIds:readonly string[];submittedObservations:readonly Attendance[];recordedSubmittedMinutes:number;actualEvidenceIds:readonly string[];actualOvertimeObservations:readonly Overtime[];recordedActualOvertimeMinutes:number}[]}[]}[]};
type Selection={state:'SYNTHETIC_COST_SOURCE_SELECTION_ONLY';period:Period;costAllocationAuthorized:false;rows:readonly {employeeId:string;workDate:string;projectId:string|null;observedAttendance:readonly Attendance[];heldAttendance:readonly Attendance[];observedOvertime:readonly Overtime[];heldOvertime:readonly Overtime[]}[]};
const scope=(employeeId:string,workDate:string,projectId:string|null)=>JSON.stringify([employeeId,workDate,projectId]);
const pin=(a:Pin)=>JSON.stringify([a.lineId,a.batchId,a.revisionId,a.version]);
const attendance=(a:Attendance)=>JSON.stringify([pin(a),a.employmentRevisionId,a.recordedMinutes]);
const overtime=(a:Overtime)=>JSON.stringify([a.actualEvidenceId,a.requestRevisionId,a.employmentRevisionId,a.recordedActualMinutes,a.attendancePins.map(pin).sort()]);
function equalSet(a:readonly string[],b:readonly string[]):boolean{
 const left=new Set(a),right=new Set(b);
 return left.size===a.length&&right.size===b.length&&left.size===right.size&&[...left].every(x=>right.has(x));
}
/** Totals alone cannot detect a same-minute source or revision substitution. */
export function verifySyntheticPayrollCostLineage(draft:Draft,selection:Selection):boolean{
 if(draft.state!=='SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY'||selection.state!=='SYNTHETIC_COST_SOURCE_SELECTION_ONLY'||selection.costAllocationAuthorized!==false)return false;
 if(draft.period.start!==selection.period.start||draft.period.end!==selection.period.end||draft.period.scheduledPayDate!==selection.period.scheduledPayDate)return false;
 const rows=new Map<string,Selection['rows'][number]>();
 for(const r of selection.rows){const k=scope(r.employeeId,r.workDate,r.projectId);if(rows.has(k))return false;rows.set(k,r);}
 const lineIds=new Set<string>(),actualIds=new Set<string>();
 for(const employee of draft.rows)for(const day of employee.days)for(const location of day.locationSources){
  const k=scope(employee.employeeId,day.workDate,location.projectId),row=rows.get(k);if(!row)return false;rows.delete(k);
  const a=location.submittedObservations,o=location.actualOvertimeObservations;
  if(!equalSet(location.submittedLineIds,a.map(x=>x.lineId))||!equalSet(location.actualEvidenceIds,o.map(x=>x.actualEvidenceId)))return false;
  if(a.reduce((s,x)=>s+x.recordedMinutes,0)!==location.recordedSubmittedMinutes||o.reduce((s,x)=>s+x.recordedActualMinutes,0)!==location.recordedActualOvertimeMinutes)return false;
  for(const x of a){if(!x.lineId||!x.employmentRevisionId||lineIds.has(x.lineId))return false;lineIds.add(x.lineId);}
  for(const x of o){if(!x.actualEvidenceId||!x.employmentRevisionId||actualIds.has(x.actualEvidenceId))return false;actualIds.add(x.actualEvidenceId);}
  if(!equalSet(a.map(attendance),[...row.observedAttendance,...row.heldAttendance].map(attendance))||!equalSet(o.map(overtime),[...row.observedOvertime,...row.heldOvertime].map(overtime)))return false;
 }
 return rows.size===0;
}
