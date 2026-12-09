import {confirmedPayrollPeriod,isCanonicalPayrollId as id} from './hr-payroll-canonical-input';
type Day={employeeId:string;workDate:string};
type Window={employeeId:string;revisionId:string;startDate:string;endDate:string|null};
type Attendance=Day&{lineId:string;employmentRevisionId:string};
type Submitted=Attendance&{recordedMinutes:number};
type Overtime={scope:{employeeId:string};rows:readonly {actualEvidenceId:string;employmentRevisionId:string;workDate:string;recordedActualMinutes:number}[]};
type Leave=Day&{requestRevisionId:string;employmentRevisionId:string;currentRevisionObserved:boolean;operation:string;approvalState:string|null;leavePortion:string|null};
const sorted=(v:Iterable<string>)=>[...v].sort();
const key=(employeeId:string,workDate:string)=>JSON.stringify([employeeId,workDate]);
const dayValid=(v:string)=>{try{confirmedPayrollPeriod(v);return true;}catch{return false;}};
/** Internal disposable draft input inventory, not a wage calculation. Includes
 * every roster employee/day, even when no source is observed. No absence,
 * effective employment, leave entitlement or payable minutes are inferred. */
export function prepareSyntheticPayrollDraftInputs(period:ReturnType<typeof confirmedPayrollPeriod>,employees:readonly {employeeId:string}[],windows:readonly Window[],submitted:readonly Submitted[],pending:readonly Attendance[],overtime:readonly Overtime[],leave:readonly Leave[]){
 if(process.env.NODE_ENV!=='test')return null;
 let canonical:ReturnType<typeof confirmedPayrollPeriod>;try{canonical=confirmedPayrollPeriod(period.start);}catch{return null;}
 if(canonical.start!==period.start||canonical.end!==period.end||canonical.scheduledPayDate!==period.scheduledPayDate||!employees.length||employees.length>1000||windows.length>10000||submitted.length+pending.length>10000||leave.length>10000||overtime.length>1000)return null;
 const ids=new Set(employees.map(e=>e.employeeId));
 if(ids.size!==employees.length||[...ids].some(e=>!id(e)))return null;
 const days:string[]=[];
 for(let d=new Date(period.start+'T00:00:00Z');;d.setUTCDate(d.getUTCDate()+1)){const date=d.toISOString().slice(0,10);days.push(date);if(date===period.end)break;if(days.length>=16)return null;}
 const dateSet=new Set(days),byWindow=new Map<string,Window>(),employeeWindows=new Map<string,Window[]>();
 for(const v of windows){
  if(!ids.has(v.employeeId)||!id(v.revisionId)||byWindow.has(v.revisionId)||!dayValid(v.startDate)||(v.endDate!==null&&(!dayValid(v.endDate)||v.endDate<v.startDate)))return null;
  byWindow.set(v.revisionId,v);const rows=employeeWindows.get(v.employeeId)??[];rows.push(v);employeeWindows.set(v.employeeId,rows);
 }
 type Group={submitted:Submitted[];pending:Attendance[];overtime:{actualEvidenceId:string;recordedActualMinutes:number}[];leave:Leave[]};
 const groups=new Map<string,Group>(),seenLines=new Set<string>(),seenOt=new Set<string>(),seenLeave=new Set<string>();
 const get=(e:string,d:string,r:string)=>{
  const v=byWindow.get(r);
  if(!ids.has(e)||!dateSet.has(d)||!v||v.employeeId!==e||d<v.startDate||(v.endDate!==null&&d>v.endDate))return null;
  const k=key(e,d);let g=groups.get(k);if(!g){g={submitted:[],pending:[],overtime:[],leave:[]};groups.set(k,g);}return g;
 };
 const minute=(v:number,min:number)=>Number.isSafeInteger(v)&&v>=min&&v<=1440;
 for(const l of submitted){const g=get(l.employeeId,l.workDate,l.employmentRevisionId);if(!g||!id(l.lineId)||seenLines.has(l.lineId)||!minute(l.recordedMinutes,1))return null;seenLines.add(l.lineId);g.submitted.push(l);}
 for(const l of pending){const g=get(l.employeeId,l.workDate,l.employmentRevisionId);if(!g||!id(l.lineId)||seenLines.has(l.lineId))return null;seenLines.add(l.lineId);g.pending.push(l);}
 for(const m of overtime)for(const l of m.rows){const g=get(m.scope.employeeId,l.workDate,l.employmentRevisionId);if(!g||!id(l.actualEvidenceId)||seenOt.has(l.actualEvidenceId)||seenOt.size>=10000||!minute(l.recordedActualMinutes,0))return null;seenOt.add(l.actualEvidenceId);g.overtime.push({actualEvidenceId:l.actualEvidenceId,recordedActualMinutes:l.recordedActualMinutes});}
 for(const l of leave){const g=get(l.employeeId,l.workDate,l.employmentRevisionId),k=JSON.stringify([l.requestRevisionId,l.workDate]);if(!g||!id(l.requestRevisionId)||seenLeave.has(k)||!['FULL_DAY','HALF_AM','HALF_PM'].includes(l.leavePortion??''))return null;seenLeave.add(k);g.leave.push(l);}
 const rows=sorted(ids).map(employeeId=>({employeeId,days:days.map(workDate=>{
  const revisionIds=sorted((employeeWindows.get(employeeId)??[]).filter(v=>v.startDate<=workDate&&(v.endDate===null||v.endDate>=workDate)).map(v=>v.revisionId));
  const g=groups.get(key(employeeId,workDate))??{submitted:[],pending:[],overtime:[],leave:[]};
  const approved=g.leave.filter(l=>l.currentRevisionObserved&&l.operation!=='CANCELLATION'&&l.approvalState==='APPROVED');
  const portions=approved.map(l=>l.leavePortion),reviewReasons:string[]=[];
  if(revisionIds.length===0)reviewReasons.push('NO_RECORDED_EMPLOYMENT_WINDOW');
  if(revisionIds.length>1)reviewReasons.push('MULTIPLE_RECORDED_EMPLOYMENT_WINDOWS');
  if(g.pending.length)reviewReasons.push('UNSUBMITTED_ATTENDANCE_OBSERVED');
  if(g.leave.some(l=>l.currentRevisionObserved&&(l.approvalState==='SUBMITTED'||l.approvalState==='RETURNED')))reviewReasons.push('UNRESOLVED_CURRENT_LEAVE_OBSERVED');
  if(new Set(portions).size!==portions.length||(portions.includes('FULL_DAY')&&portions.length>1))reviewReasons.push('OVERLAPPING_APPROVED_LEAVE_PORTIONS_OBSERVED');
  if(portions.includes('FULL_DAY')&&g.submitted.length)reviewReasons.push('FULL_DAY_LEAVE_AND_ATTENDANCE_OBSERVED');
  if(approved.length&&g.overtime.some(l=>l.recordedActualMinutes>0))reviewReasons.push('APPROVED_LEAVE_AND_POSITIVE_OVERTIME_OBSERVED');
  if(!g.submitted.length&&!g.pending.length&&!g.overtime.length&&!g.leave.length)reviewReasons.push('NO_SOURCE_OBSERVED');
  const recordedSubmittedMinutes=g.submitted.reduce((sum,l)=>sum+l.recordedMinutes,0);
  if(recordedSubmittedMinutes>1440)reviewReasons.push('ATTENDANCE_MINUTES_RECONCILIATION_REQUIRED');
  return {workDate,employmentRevisionIds:revisionIds,submittedLineIds:sorted(g.submitted.map(l=>l.lineId)),pendingLineIds:sorted(g.pending.map(l=>l.lineId)),recordedSubmittedMinutes,actualOvertime:g.overtime.slice().sort((a,b)=>a.actualEvidenceId<b.actualEvidenceId?-1:a.actualEvidenceId>b.actualEvidenceId?1:0),currentApprovedLeaveRevisionIds:sorted(approved.map(l=>l.requestRevisionId)),otherObservedLeaveRevisionIds:sorted(g.leave.filter(l=>!approved.includes(l)).map(l=>l.requestRevisionId)),reviewReasons,payableInput:'NOT_VERIFIED' as const};
 })}));
 return {state:'SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY' as const,period:{...canonical},rows,sourceCompletenessConfirmed:false as const,calculationAuthorized:false as const,exportAuthorized:false as const,postingAuthorized:false as const};
}
