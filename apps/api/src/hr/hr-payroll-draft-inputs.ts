import {confirmedPayrollPeriod,isCanonicalPayrollId as id} from './hr-payroll-canonical-input';
import {createHash} from 'node:crypto';
type Day={employeeId:string;workDate:string};
type Window={employeeId:string;revisionId:string;startDate:string;endDate:string|null};
type AttendancePin={batchId:string;revisionId:string;version:number;lineId:string};
type Attendance=Day&AttendancePin&{employmentRevisionId:string};
type Submitted=Attendance&{recordedMinutes:number;sourceProjectId:string|null;startMinute:number;endMinute:number};
type Pending=Attendance&{projectId:string|null;state:string};
type ActualOvertime={actualEvidenceId:string;employmentRevisionId:string;requestRevisionId:string;workDate:string;recordedActualMinutes:number;attendancePins:readonly AttendancePin[]};
type Overtime={scope:{employeeId:string;projectId:string|null};rows:readonly ActualOvertime[]};
type Leave = Day & {
 projectId: string | null;
 requestId: string;
 requestRevisionId: string;
 version: number;
 currentVersion: number;
 employmentRevisionId: string;
 approvalId: string;
 currentRevisionObserved: boolean;
 operation: string;
 approvalState: string | null;
 leavePortion: string | null;
};
const sorted=(v:Iterable<string>)=>[...v].sort();
const key=(employeeId:string,workDate:string)=>JSON.stringify([employeeId,workDate]);
const dayValid=(v:string)=>{try{confirmedPayrollPeriod(v);return true;}catch{return false;}};

export function attendanceClockCoverage(intervals: readonly Pick<Submitted, 'startMinute' | 'endMinute'>[]) {
 const changes = new Map<number, number>();
 for (const { startMinute, endMinute } of intervals) {
  changes.set(startMinute, (changes.get(startMinute) ?? 0) + 1);
  changes.set(endMinute, (changes.get(endMinute) ?? 0) - 1);
 }
 let coveredMinutes = 0;
 let overlappingClockMinutes = 0;
 let duplicateObservedMinutes = 0;
 let active = 0;
 let previous = 0;
 const overlaps: {startMinute: number; endMinute: number; observations: number}[] = [];
 for (const [minute, change] of [...changes].sort(([a], [b]) => a - b)) {
  const duration = minute - previous;
  if (active > 0) coveredMinutes += duration;
  if (active > 1) {
   overlappingClockMinutes += duration;
   duplicateObservedMinutes += (active - 1) * duration;
   overlaps.push({ startMinute: previous, endMinute: minute, observations: active });
  }
  active += change;
  previous = minute;
 }
 return { coveredMinutes, overlappingClockMinutes, duplicateObservedMinutes, overlaps };
}
/** Internal disposable draft input inventory, not a wage calculation. Includes
 * every roster employee/day, even when no source is observed. No absence,
 * effective employment, leave entitlement or payable minutes are inferred. */
export function prepareSyntheticPayrollDraftInputs(period:ReturnType<typeof confirmedPayrollPeriod>,employees:readonly {employeeId:string}[],windows:readonly Window[],submitted:readonly Submitted[],pending:readonly Pending[],overtime:readonly Overtime[],leave:readonly Leave[]){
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
 type Group={submitted:Submitted[];pending:Pending[];overtime:(ActualOvertime&{projectId:string|null})[];leave:Leave[]};
 const groups=new Map<string,Group>(),seenLines=new Set<string>(),seenOt=new Set<string>(),seenLeave=new Set<string>();
 const get=(e:string,d:string,r:string)=>{
  const v=byWindow.get(r);
  if(!ids.has(e)||!dateSet.has(d)||!v||v.employeeId!==e||d<v.startDate||(v.endDate!==null&&d>v.endDate))return null;
  const k=key(e,d);let g=groups.get(k);if(!g){g={submitted:[],pending:[],overtime:[],leave:[]};groups.set(k,g);}return g;
 };
 const location=(v:unknown)=>v===null||id(v);
 const minute=(v:number,min:number)=>Number.isSafeInteger(v)&&v>=min&&v<=1440;
 const validPin=(p:AttendancePin)=>[p.batchId,p.revisionId,p.lineId].every(id)&&Number.isSafeInteger(p.version)&&p.version>0;
 const pin=(p:AttendancePin)=>({batchId:p.batchId,revisionId:p.revisionId,version:p.version,lineId:p.lineId});
 const submittedById=new Map<string,Submitted>();
 const byLine=<T extends {lineId:string}>(a:T,b:T)=>a.lineId<b.lineId?-1:a.lineId>b.lineId?1:0;
 for(const l of submitted){const g=get(l.employeeId,l.workDate,l.employmentRevisionId);if(!g||!id(l.lineId)||seenLines.has(l.lineId)||!location(l.sourceProjectId)||!validPin(l)||!minute(l.recordedMinutes,1)||!minute(l.startMinute,0)||!minute(l.endMinute,1)||l.endMinute-l.startMinute!==l.recordedMinutes)return null;seenLines.add(l.lineId);submittedById.set(l.lineId,l);g.submitted.push(l);}
 for(const l of pending){const g=get(l.employeeId,l.workDate,l.employmentRevisionId);if(!g||!id(l.lineId)||seenLines.has(l.lineId)||!location(l.projectId)||!validPin(l)||!['DRAFT','RETURNED'].includes(l.state))return null;seenLines.add(l.lineId);g.pending.push(l);}
 const usedOtPins=new Set<string>();
 for(const m of overtime)for(const l of m.rows){
  const g=get(m.scope.employeeId,l.workDate,l.employmentRevisionId);
  if(!g||!id(l.actualEvidenceId)||!id(l.requestRevisionId)||seenOt.has(l.actualEvidenceId)||seenOt.size>=10000||!location(m.scope.projectId)||!minute(l.recordedActualMinutes,0)||!l.attendancePins.length||l.attendancePins.length>1440)return null;
  for(const p of l.attendancePins){const a=submittedById.get(p.lineId);if(!validPin(p)||!a||usedOtPins.has(p.lineId)||a.batchId!==p.batchId||a.revisionId!==p.revisionId||a.version!==p.version||a.employeeId!==m.scope.employeeId||a.sourceProjectId!==m.scope.projectId||a.workDate!==l.workDate||a.employmentRevisionId!==l.employmentRevisionId)return null;usedOtPins.add(p.lineId);}
  seenOt.add(l.actualEvidenceId);g.overtime.push({actualEvidenceId:l.actualEvidenceId,requestRevisionId:l.requestRevisionId,employmentRevisionId:l.employmentRevisionId,workDate:l.workDate,recordedActualMinutes:l.recordedActualMinutes,attendancePins:l.attendancePins.map(pin).sort(byLine),projectId:m.scope.projectId});
 }
 for (const l of leave) {
  const g = get(l.employeeId, l.workDate, l.employmentRevisionId);
  const k = JSON.stringify([l.requestRevisionId, l.workDate]);
  if (!g || ![l.requestId, l.requestRevisionId, l.approvalId].every(id) || seenLeave.has(k) || !location(l.projectId) ||
      !Number.isSafeInteger(l.version) || !Number.isSafeInteger(l.currentVersion) || l.version < 1 || l.version > l.currentVersion ||
      l.currentRevisionObserved !== (l.version === l.currentVersion) || !['FULL_DAY','HALF_AM','HALF_PM'].includes(l.leavePortion ?? '')) return null;
  seenLeave.add(k);
  g.leave.push(l);
 }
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
  // Preserve raw minutes; even a total below 24h can double-observe a clock
  // interval across office/site or two sites. This is a review hold, not a
  // decision about which source is payable or how to allocate shared time.
  const attendanceCoverage = attendanceClockCoverage(g.submitted);
  if (attendanceCoverage.overlappingClockMinutes > 0) reviewReasons.push('OVERLAPPING_SUBMITTED_ATTENDANCE_INTERVALS_OBSERVED');
  const observedLocations=[...new Set([...g.submitted.map(l=>l.sourceProjectId),...g.pending.map(l=>l.projectId),...g.overtime.map(l=>l.projectId),...g.leave.map(l=>l.projectId)])].sort((a,b)=>(a??'').localeCompare(b??''));
  // Keep recorded attendance and actual OT separate; neither is payable time.
  const recordedActualOvertimeMinutes=g.overtime.reduce((sum,l)=>sum+l.recordedActualMinutes,0);
  if(recordedActualOvertimeMinutes>1440)reviewReasons.push('ACTUAL_OVERTIME_MINUTES_RECONCILIATION_REQUIRED');
  const locationSources=observedLocations.map(projectId=>{
   const attendance=g.submitted.filter(l=>l.sourceProjectId===projectId);
   const actual=g.overtime.filter(l=>l.projectId===projectId);
   return {projectId,submittedLineIds:sorted(attendance.map(l=>l.lineId)),
    recordedSubmittedMinutes:attendance.reduce((sum,l)=>sum+l.recordedMinutes,0),
    submittedObservations:attendance.map(l=>({...pin(l),employmentRevisionId:l.employmentRevisionId,startMinute:l.startMinute,endMinute:l.endMinute,recordedMinutes:l.recordedMinutes})).sort(byLine),
    pendingObservations:g.pending.filter(l=>l.projectId===projectId).map(l=>({...pin(l),employmentRevisionId:l.employmentRevisionId,state:l.state})).sort(byLine),
    pendingLineIds:sorted(g.pending.filter(l=>l.projectId===projectId).map(l=>l.lineId)),
    actualEvidenceIds:sorted(actual.map(l=>l.actualEvidenceId)),
    actualOvertimeObservations:actual.slice().sort((a,b)=>a.actualEvidenceId<b.actualEvidenceId?-1:a.actualEvidenceId>b.actualEvidenceId?1:0),
    recordedActualOvertimeMinutes:actual.reduce((sum,l)=>sum+l.recordedActualMinutes,0),
    leaveRevisionIds:sorted(g.leave.filter(l=>l.projectId===projectId).map(l=>l.requestRevisionId)),
    // Preserve the observed portion and revision at its own location, including
    // pending, historical and cancelled evidence. This is not paid leave.
    leaveObservations:g.leave.filter(l=>l.projectId===projectId).map(l=>({
     requestId:l.requestId,requestRevisionId:l.requestRevisionId,version:l.version,currentVersion:l.currentVersion,
     employmentRevisionId:l.employmentRevisionId,approvalId:l.approvalId,
     leavePortion:l.leavePortion,currentRevisionObserved:l.currentRevisionObserved,
     operation:l.operation,approvalState:l.approvalState,
     currentApprovedNonCancellation:approved.includes(l),
    })).sort((a,b)=>a.requestRevisionId<b.requestRevisionId?-1:a.requestRevisionId>b.requestRevisionId?1:0)};
  });
  return {workDate,employmentRevisionIds:revisionIds,locationSources,submittedLineIds:sorted(g.submitted.map(l=>l.lineId)),pendingLineIds:sorted(g.pending.map(l=>l.lineId)),recordedSubmittedMinutes,attendanceCoverage,recordedActualOvertimeMinutes,actualOvertime:g.overtime.slice().sort((a,b)=>a.actualEvidenceId<b.actualEvidenceId?-1:a.actualEvidenceId>b.actualEvidenceId?1:0),currentApprovedLeaveRevisionIds:sorted(approved.map(l=>l.requestRevisionId)),otherObservedLeaveRevisionIds:sorted(g.leave.filter(l=>!approved.includes(l)).map(l=>l.requestRevisionId)),reviewReasons,payableInput:'NOT_VERIFIED' as const};
 })}));
 return {state:'SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY' as const,period:{...canonical},rows,sourceCompletenessConfirmed:false as const,calculationAuthorized:false as const,exportAuthorized:false as const,postingAuthorized:false as const};
}

type OverlapHold = Readonly<{
 lineId: string;
 revisionId: string;
 reference: string;
}>;

/** Verify explicit holds on every current source involved in clock overlap.
 * The receipt contains counts and a pin. It leaves payable time unresolved. */
export function reconcileSyntheticPayrollAttendanceHolds(
 draft: NonNullable<ReturnType<typeof prepareSyntheticPayrollDraftInputs>>,
 holds: readonly OverlapHold[],
 expectedPin?: string,
) {
 if (process.env.NODE_ENV !== 'test' || draft?.state !== 'SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY' ||
     draft.sourceCompletenessConfirmed !== false || draft.calculationAuthorized !== false ||
     draft.exportAuthorized !== false || draft.postingAuthorized !== false ||
     !Array.isArray(holds) || !holds.length || holds.length > 10000 ||
     (expectedPin !== undefined && (typeof expectedPin !== 'string' || !/^[a-f0-9]{64}$/.test(expectedPin)))) return null;
 const remaining = new Map<string, OverlapHold>();
 for (const hold of holds) {
  if (!hold || !id(hold.lineId) || !id(hold.revisionId) || remaining.has(hold.lineId) ||
      typeof hold.reference !== 'string' || !hold.reference.length || hold.reference.length > 200 ||
      hold.reference.trim() !== hold.reference) return null;
  remaining.set(hold.lineId, hold);
 }

 const pins: string[] = [];
 let overlappingDays = 0;
 for (const worker of draft.rows) for (const day of worker.days) {
  const observations = day.locationSources.flatMap(location => location.submittedObservations.map(line => ({ ...line, projectId: location.projectId })));
  const coverage = attendanceClockCoverage(observations);
  if (JSON.stringify(coverage) !== JSON.stringify(day.attendanceCoverage)) return null;
  if (!coverage.overlaps.length) continue;
  overlappingDays++;
  for (const line of observations) {
   if (!coverage.overlaps.some(span => line.startMinute < span.endMinute && span.startMinute < line.endMinute)) continue;
   const hold = remaining.get(line.lineId);
   if (!hold || hold.revisionId !== line.revisionId) return null;
   remaining.delete(line.lineId);
   pins.push(JSON.stringify([worker.employeeId, day.workDate, line.projectId, line.lineId, line.batchId,
    line.revisionId, line.version, line.employmentRevisionId, line.startMinute, line.endMinute, hold.reference]));
  }
 }
 if (remaining.size) return null;
 const reviewPin = createHash('sha256').update(JSON.stringify(['HR04_ATTENDANCE_HOLD_V1', draft.period, pins.sort()])).digest('hex');
 if (expectedPin !== undefined && expectedPin !== reviewPin) return null;
 return {
  state: 'SYNTHETIC_ATTENDANCE_HOLDS_RECONCILED' as const,
  overlappingDays, heldSources: pins.length, reviewPin, payableInputVerified: false as const,
  calculationAuthorized: false as const, exportAuthorized: false as const, postingAuthorized: false as const,
 };
}

/** Join only observed source locations to an explicit dated calendar. No default
 * work location is assigned to employees with no source evidence. */
export function reconcileSyntheticDraftCalendar(draft:NonNullable<ReturnType<typeof prepareSyntheticPayrollDraftInputs>>,calendar:readonly {projectId:string|null;date:string;kind:'WORK_DAY'|'WEEKLY_REST'|'HOLIDAY';revisionId:string}[]){
 if(process.env.NODE_ENV!=='test'||draft.state!=='SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY'||calendar.length>16000)return null;
 const k=(projectId:string|null,date:string)=>JSON.stringify([projectId,date]);
 const map=new Map<string,typeof calendar[number]>();
 for(const day of calendar){
  if((day.projectId!==null&&!id(day.projectId))||!id(day.revisionId)||!dayValid(day.date)||day.date<draft.period.start||day.date>draft.period.end||!['WORK_DAY','WEEKLY_REST','HOLIDAY'].includes(day.kind)||map.has(k(day.projectId,day.date)))return null;
  map.set(k(day.projectId,day.date),day);
 }
 // Period review is a reconciliation of recorded evidence, not a payroll rule.
 // Mixed calendar kinds on one date remain distinct location observations.
 const rows=[];
 for(const worker of draft.rows){
  const days=[];
  const byKind=new Map<string,{calendarKind:'WORK_DAY'|'WEEKLY_REST'|'HOLIDAY';locationDays:number;recordedSubmittedMinutes:number;recordedActualOvertimeMinutes:number;submittedLines:number;pendingLines:number;currentApprovedLeaveObservations:number}>();
  let recordedSubmittedMinutes=0,recordedActualOvertimeMinutes=0,unobservedDays=0;
  const reviewDays:{workDate:string;reasons:string[]}[]=[];
  for(const day of worker.days){
   const locations=[];
   let attendance=0,overtime=0;
   for(const source of day.locationSources){
    const c=map.get(k(source.projectId,day.workDate));if(!c)return null;
    locations.push({...source,calendarKind:c.kind,calendarRevisionId:c.revisionId});
    let totals=byKind.get(c.kind);
    if(!totals){totals={calendarKind:c.kind,locationDays:0,recordedSubmittedMinutes:0,recordedActualOvertimeMinutes:0,submittedLines:0,pendingLines:0,currentApprovedLeaveObservations:0};byKind.set(c.kind,totals);}
    totals.locationDays++;
    totals.recordedSubmittedMinutes+=source.recordedSubmittedMinutes;
    totals.recordedActualOvertimeMinutes+=source.recordedActualOvertimeMinutes;
    totals.submittedLines+=source.submittedLineIds.length;
    totals.pendingLines+=source.pendingLineIds.length;
    totals.currentApprovedLeaveObservations+=source.leaveObservations.filter(l=>l.currentApprovedNonCancellation).length;
    attendance+=source.recordedSubmittedMinutes;
    overtime+=source.recordedActualOvertimeMinutes;
   }
   if(attendance!==day.recordedSubmittedMinutes||overtime!==day.recordedActualOvertimeMinutes)return null;
   recordedSubmittedMinutes+=attendance;recordedActualOvertimeMinutes+=overtime;
   if(!locations.length)unobservedDays++;
   const reasons=sorted(new Set([...day.reviewReasons,...(new Set(locations.map(l=>l.calendarKind)).size>1?['MULTIPLE_CALENDAR_KINDS_OBSERVED']:[])]));
   if(reasons.length)reviewDays.push({workDate:day.workDate,reasons});
   days.push({workDate:day.workDate,locations,calendarObservation:locations.length?'OBSERVED_SOURCE_LOCATIONS_ONLY' as const:'NO_SOURCE_LOCATION_OBSERVED' as const,payableInput:'NOT_VERIFIED' as const});
  }
  const calendarTotals=[...byKind.values()].sort((a,b)=>a.calendarKind.localeCompare(b.calendarKind));
  if(calendarTotals.reduce((n,v)=>n+v.recordedSubmittedMinutes,0)!==recordedSubmittedMinutes||calendarTotals.reduce((n,v)=>n+v.recordedActualOvertimeMinutes,0)!==recordedActualOvertimeMinutes)return null;
  rows.push({employeeId:worker.employeeId,days,periodReview:{calendarDays:days.length,unobservedDays,observedDays:days.length-unobservedDays,recordedSubmittedMinutes,recordedActualOvertimeMinutes,calendarTotals,reviewDays,payableInput:'NOT_VERIFIED' as const}});
 }
 return {state:'SYNTHETIC_DRAFT_CALENDAR_OBSERVATIONS_ONLY' as const,rows,calculationAuthorized:false as const,postingAuthorized:false as const};
}
