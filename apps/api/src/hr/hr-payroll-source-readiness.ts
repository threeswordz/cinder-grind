/** Internal synthetic HR04 preparation only: no calculation, entitlement,
 * monetary value, payout or authorization. Callers must resolve live, scoped
 * canonical records; this helper does not authorize data access. */
export type AttendancePin = { batchId:string; revisionId:string; version:number; lineId:string };
export type RawAttendance = AttendancePin & { companyId:string; employeeId:string; employmentRevisionId:string; projectId:string|null; workDate:string; startMinute:number; endMinute:number; allocationId:string|null; workCompanyId:string; workProjectId:string|null };
export type OvertimeDay = { revisionId:string; version:number; currentVersion:number; approvalState:string; operation:string; companyId:string; employeeId:string; employmentRevisionId:string; projectId:string|null; workDate:string; requestedMinutes:number };
export type CapturedOvertime = { id:string; revisionId:string; companyId:string; workDate:string; requestedMinutes:number; actualMinutes:number; excessReason:string|null; attendancePins:readonly AttendancePin[]; selectedIntervals:readonly (AttendancePin & {startMinute:number;endMinute:number})[] };
const id=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validId=(value:string)=>id.test(value);
const minute=(n:number)=>Number.isSafeInteger(n)&&n>=0&&n<=1440;
const interval=(s:number,e:number)=>minute(s)&&minute(e)&&s<e;
const pin=(row:AttendancePin)=>[row.batchId,row.revisionId,row.version,row.lineId];
const validPin=(row:AttendancePin)=>[row.batchId,row.revisionId,row.lineId].every(validId)&&Number.isSafeInteger(row.version)&&row.version>0;
export function preparePayrollOvertimeSource(day:OvertimeDay,capture:CapturedOvertime|null,current:readonly RawAttendance[]) {
  const held=(reason:string)=>({state:'HOLD' as const,reason,calculationAuthorized:false as const,exportAuthorized:false as const});
  if(day.approvalState!=='APPROVED'||day.operation==='CANCELLATION'||day.version!==day.currentVersion||!Number.isSafeInteger(day.version)||day.version<1||
      ![day.revisionId,day.companyId,day.employeeId,day.employmentRevisionId].every(validId)||
      (day.projectId!==null&&!validId(day.projectId))||!minute(day.requestedMinutes)||day.requestedMinutes===0||
      !/^\d{4}-\d{2}-\d{2}$/.test(day.workDate)||!Number.isFinite(Date.parse(day.workDate+'T00:00:00Z'))||new Date(day.workDate+'T00:00:00Z').toISOString().slice(0,10)!==day.workDate)return held('REQUEST_NOT_CURRENT_APPROVED');
  if(capture===null)return held('ACTUAL_EVIDENCE_MISSING');
  if(!validId(capture.id)||capture.revisionId!==day.revisionId||capture.companyId!==day.companyId||capture.workDate!==day.workDate||capture.requestedMinutes!==day.requestedMinutes||!minute(capture.actualMinutes))return held('ACTUAL_EVIDENCE_MISMATCH');
  if(!current.length||current.length>1440||new Set(current.map(r=>r.lineId)).size!==current.length||current.some(r=>!validPin(r)||r.companyId!==day.companyId||r.employeeId!==day.employeeId||r.employmentRevisionId!==day.employmentRevisionId||r.projectId!==day.projectId||r.workDate!==day.workDate||r.allocationId!==null||r.workCompanyId!==day.companyId||r.workProjectId!==day.projectId||!interval(r.startMinute,r.endMinute)))return held('ATTENDANCE_SCOPE_OR_PIN_HOLD');
  const sorted=[...current].sort((a,b)=>a.startMinute-b.startMinute);
  if(sorted.some((r,i)=>i>0&&sorted[i-1]!.endMinute>r.startMinute))return held('ATTENDANCE_OVERLAP_HOLD');
  const expected=sorted.map(pin), actual=capture.attendancePins.map(pin);
  if(JSON.stringify(expected)!==JSON.stringify(actual))return held('ATTENDANCE_SOURCE_CHANGED');
  if(capture.selectedIntervals.length>1440)return held('ACTUAL_EVIDENCE_MISMATCH');
  let total=0,previousEnd=-1;
  for(const selected of capture.selectedIntervals){
    const row=sorted.find(r=>r.lineId===selected.lineId);
    if(!row||JSON.stringify(pin(row))!==JSON.stringify(pin(selected))||!interval(selected.startMinute,selected.endMinute)||selected.startMinute<row.startMinute||selected.endMinute>row.endMinute||selected.startMinute<previousEnd)return held('ACTUAL_INTERVAL_MISMATCH');
    total+=selected.endMinute-selected.startMinute;previousEnd=selected.endMinute;
  }
  if(total!==capture.actualMinutes||(total>day.requestedMinutes&&!capture.excessReason?.trim()))return held('ACTUAL_EVIDENCE_MISMATCH');
  return {state:'SOURCE_ONLY' as const,requestRevisionId:day.revisionId,employmentRevisionId:day.employmentRevisionId,actualEvidenceId:capture.id,workDate:day.workDate,
    recordedActualMinutes:total,attendancePins:sorted.map(r=>({batchId:r.batchId,revisionId:r.revisionId,version:r.version,lineId:r.lineId})),calculationAuthorized:false as const,exportAuthorized:false as const};
}
