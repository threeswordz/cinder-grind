import type {reviewSyntheticPayrollCostSelection} from './hr-payroll-cost-selection';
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

// Independent disposition verification: a conserved union is insufficient if a
// source has been silently moved between OBSERVE and HOLD. Check the original
// explicit choices, canonical review reasons and OT predecessor disposition.
type DecisionDraft=Parameters<typeof reviewSyntheticPayrollCostSelection>[0];
type DecisionSelection=NonNullable<ReturnType<typeof reviewSyntheticPayrollCostSelection>>;
type Decisions=Parameters<typeof reviewSyntheticPayrollCostSelection>[1];
const decisionKey=(employeeId:string,workDate:string,projectId:string|null,kind:string,id:string)=>JSON.stringify([employeeId,workDate,projectId,kind,id]);
export function verifySyntheticPayrollCostDispositions(draft:DecisionDraft,selection:DecisionSelection,choices:Decisions):boolean{
 if(process.env.NODE_ENV!=='test'||draft.state!=='SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY'||selection.state!=='SYNTHETIC_COST_SOURCE_SELECTION_ONLY'||draft.sourceCompletenessConfirmed!==false||draft.calculationAuthorized!==false||draft.exportAuthorized!==false||draft.postingAuthorized!==false||selection.sourceCompletenessConfirmed!==false||selection.payableInputVerified!==false||selection.costAllocationAuthorized!==false||selection.calculationAuthorized!==false||selection.exportAuthorized!==false||selection.postingAuthorized!==false||!Array.isArray(choices)||choices.length>20000)return false;
 if(draft.period.start!==selection.period.start||draft.period.end!==selection.period.end||draft.period.scheduledPayDate!==selection.period.scheduledPayDate)return false;
 const expected=new Map<string,'OBSERVE'|'HOLD'>();
 for(const c of choices){
  if(!c||!['ATTENDANCE','ACTUAL_OVERTIME'].includes(c.kind)||!['OBSERVE','HOLD'].includes(c.decision))return false;
  const k=decisionKey(c.employeeId,c.workDate,c.projectId,c.kind,c.sourceId);
  if(expected.has(k))return false;expected.set(k,c.decision);
 }
 const locations=new Map<string,readonly string[]>();
 for(const employee of draft.rows)for(const day of employee.days)for(const location of day.locationSources){
  const k=scope(employee.employeeId,day.workDate,location.projectId);
  if(locations.has(k))return false;locations.set(k,day.reviewReasons);
 }
 const consume=(k:string,decision:'OBSERVE'|'HOLD')=>{
  if(expected.get(k)!==decision)return false;
  expected.delete(k);return true;
 };
 for(const r of selection.rows){
  const k=scope(r.employeeId,r.workDate,r.projectId),reasons=locations.get(k);
  if(!reasons||!equalSet(reasons,r.reviewReasons)||reasons.length&&(r.observedAttendance.length||r.observedOvertime.length))return false;
  locations.delete(k);
  const observed=new Set(r.observedAttendance.map(pin));
  const key=(kind:string,id:string)=>decisionKey(r.employeeId,r.workDate,r.projectId,kind,id);
  for(const a of r.observedAttendance)if(!consume(key('ATTENDANCE',a.lineId),'OBSERVE'))return false;
  for(const a of r.heldAttendance)if(!consume(key('ATTENDANCE',a.lineId),'HOLD'))return false;
  for(const o of r.observedOvertime)if(!consume(key('ACTUAL_OVERTIME',o.actualEvidenceId),'OBSERVE')||!o.attendancePins.length||o.attendancePins.some(p=>!observed.has(pin(p))))return false;
  for(const o of r.heldOvertime)if(!consume(key('ACTUAL_OVERTIME',o.actualEvidenceId),'HOLD'))return false;
 }
 return locations.size===0&&expected.size===0;
}
