type EmployeeDay = {employeeId:string;workDate:string};
type Submitted = EmployeeDay & {recordedMinutes:number};
type Overtime = {scope:{employeeId:string};rows:readonly {workDate:string;recordedActualMinutes:number}[]};
type Leave = EmployeeDay & {currentRevisionObserved:boolean;operation:string;approvalState:string|null;leavePortion:string|null};
/** Internal observations of already authorized, canonical source records.
 * Group across Project/office by employee/day for review, not entitlement.
 * Never add actual overtime to recorded attendance or infer absence. */
export function observePayrollDaySources(submitted:readonly Submitted[],pending:readonly EmployeeDay[],overtime:readonly Overtime[],leave:readonly Leave[]) {
 const days=new Map<string,{
  employeeId:string;workDate:string;submittedIntervals:number;recordedSubmittedMinutes:number;pendingIntervals:number;
  actualOvertimeSources:number;positiveActualOvertimeSources:number;currentApprovedFullDayLeave:number;currentApprovedHalfDayLeave:number;
  currentCancellationDays:number;otherCurrentLeaveDays:number;historicalLeaveDays:number;
 }>();
 const get=(employeeId:string,workDate:string)=>{
  const key=JSON.stringify([employeeId,workDate]);let row=days.get(key);
  if(!row){row={employeeId,workDate,submittedIntervals:0,recordedSubmittedMinutes:0,pendingIntervals:0,actualOvertimeSources:0,positiveActualOvertimeSources:0,currentApprovedFullDayLeave:0,currentApprovedHalfDayLeave:0,currentCancellationDays:0,otherCurrentLeaveDays:0,historicalLeaveDays:0};days.set(key,row);}
  return row;
 };
 for(const l of submitted){const d=get(l.employeeId,l.workDate);d.submittedIntervals++;d.recordedSubmittedMinutes+=l.recordedMinutes;}
 for(const l of pending)get(l.employeeId,l.workDate).pendingIntervals++;
 for(const m of overtime)for(const l of m.rows){const d=get(m.scope.employeeId,l.workDate);d.actualOvertimeSources++;if(l.recordedActualMinutes>0)d.positiveActualOvertimeSources++;}
 for(const l of leave){
  const d=get(l.employeeId,l.workDate);
  if(!l.currentRevisionObserved)d.historicalLeaveDays++;
  else if(l.operation==='CANCELLATION')d.currentCancellationDays++;
  else if(l.approvalState==='APPROVED'&&l.leavePortion==='FULL_DAY')d.currentApprovedFullDayLeave++;
  else if(l.approvalState==='APPROVED'&&(l.leavePortion==='HALF_AM'||l.leavePortion==='HALF_PM'))d.currentApprovedHalfDayLeave++;
  else d.otherCurrentLeaveDays++;
 }
 return [...days.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,d])=>({...d,
  fullDayLeaveAndSubmittedAttendanceObserved:d.currentApprovedFullDayLeave>0&&d.submittedIntervals>0,
  approvedLeaveAndPositiveActualOvertimeObserved:d.currentApprovedFullDayLeave+d.currentApprovedHalfDayLeave>0&&d.positiveActualOvertimeSources>0,
  payableInput:'NOT_VERIFIED' as const,
 }));
}
