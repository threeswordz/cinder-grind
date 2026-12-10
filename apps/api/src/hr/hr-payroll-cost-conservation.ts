// Disposable D13 reconciliation: recorded observations only, never payable time.
type Period={start:string;end:string;scheduledPayDate:string};
type Attendance={lineId:string;recordedMinutes:number};
type Overtime={actualEvidenceId:string;recordedActualMinutes:number};
type Selection={state:'SYNTHETIC_COST_SOURCE_SELECTION_ONLY';period:Period;costAllocationAuthorized:false;rows:readonly {employeeId:string;workDate:string;projectId:string|null;observedAttendance:readonly Attendance[];heldAttendance:readonly Attendance[];observedOvertime:readonly Overtime[];heldOvertime:readonly Overtime[]}[]};
type Counts={locationDays:number;submittedIntervals:number;recordedSubmittedMinutes:number;actualOvertimeSources:number;positiveActualOvertimeSources:number;recordedActualOvertimeMinutes:number};
type Census={state:'SYNTHETIC_PAYROLL_COST_SOURCE_ONLY';period:Period;costAllocationAuthorized:false;employees:readonly {employeeId:string;locations:readonly (Counts&{projectId:string|null})[]}[]};
const empty=():Counts=>({locationDays:0,submittedIntervals:0,recordedSubmittedMinutes:0,actualOvertimeSources:0,positiveActualOvertimeSources:0,recordedActualOvertimeMinutes:0});
const count=(n:number)=>Number.isSafeInteger(n)&&n>=0;
const key=(employeeId:string,projectId:string|null)=>JSON.stringify([employeeId,projectId]);
/** Compare observed + held partitions with independent employee-period totals.
 * Retain office and zero-source locations; do not invent a row for no-source days. */
export function reconcileSyntheticPayrollCostSelection(selection:Selection,census:Census):boolean{
 if(selection.state!=='SYNTHETIC_COST_SOURCE_SELECTION_ONLY'||census.state!=='SYNTHETIC_PAYROLL_COST_SOURCE_ONLY'||selection.costAllocationAuthorized!==false||census.costAllocationAuthorized!==false)return false;
 if(selection.period.start!==census.period.start||selection.period.end!==census.period.end||selection.period.scheduledPayDate!==census.period.scheduledPayDate)return false;
 const expected=new Map<string,Counts>(),workers=new Set<string>();
 for(const employee of census.employees){
  if(!employee.employeeId||workers.has(employee.employeeId))return false;workers.add(employee.employeeId);
  for(const location of employee.locations){const k=key(employee.employeeId,location.projectId);if(expected.has(k)||!Object.keys(empty()).every(x=>count(location[x as keyof Counts])))return false;expected.set(k,location);}
 }
 const totals=new Map<string,Counts>(),scopes=new Set<string>(),attendance=new Set<string>(),overtime=new Set<string>();
 for(const row of selection.rows){
  const k=key(row.employeeId,row.projectId),scope=JSON.stringify([row.employeeId,row.projectId,row.workDate]);
  if(!expected.has(k)||scopes.has(scope)||row.workDate<selection.period.start||row.workDate>selection.period.end)return false;scopes.add(scope);
  const t=totals.get(k)??empty();t.locationDays++;
  for(const line of [...row.observedAttendance,...row.heldAttendance]){if(!line.lineId||attendance.has(line.lineId)||!count(line.recordedMinutes)||line.recordedMinutes<1||line.recordedMinutes>1440)return false;attendance.add(line.lineId);t.submittedIntervals++;t.recordedSubmittedMinutes+=line.recordedMinutes;}
  for(const line of [...row.observedOvertime,...row.heldOvertime]){if(!line.actualEvidenceId||overtime.has(line.actualEvidenceId)||!count(line.recordedActualMinutes)||line.recordedActualMinutes>1440)return false;overtime.add(line.actualEvidenceId);t.actualOvertimeSources++;t.recordedActualOvertimeMinutes+=line.recordedActualMinutes;if(line.recordedActualMinutes>0)t.positiveActualOvertimeSources++;}
  totals.set(k,t);
 }
 if(totals.size!==expected.size)return false;
 for(const [k,prior] of expected){const actual=totals.get(k);if(!actual||!Object.keys(empty()).every(x=>actual[x as keyof Counts]===prior[x as keyof Counts]))return false;}
 return true;
}
