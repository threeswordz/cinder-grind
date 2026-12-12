import type {CensusScope,PayrollCompanyScope} from './hr-payroll-census';
import type {PayrollRosterEmployee,readCompanyPayrollRoster} from './hr-payroll-roster';
import type {AttendanceEvidenceLine,AttendanceEvidenceScope} from './attendance-evidence';
import {confirmedPayrollPeriod,isCanonicalPayrollId as id} from './hr-payroll-canonical-input';
import {attendanceClockCoverage} from './hr-payroll-draft-inputs';
import {createHash} from 'node:crypto';
type Query={$queryRaw<T>(strings:TemplateStringsArray,...values:unknown[]):Promise<T>};
type Roster=Awaited<ReturnType<typeof readCompanyPayrollRoster>>;
type Row={batchId:string;revisionId:string;version:number;state:string;scopeKey:string;projectId:string|null;lineId:string;employeeId:string;employmentRevisionId:string;employmentEmployeeId:string|null;workDate:string};
const hold=(reason:string)=>({state:'HOLD' as const,reason,sourceCompletenessConfirmed:false as const,calculationAuthorized:false as const,exportAuthorized:false as const});
const key=(employeeId:string,projectId:string|null,day?:string)=>JSON.stringify([employeeId,projectId,day??null]);
const pin=(r:{batchId:string;revisionId:string;version:number;lineId:string})=>JSON.stringify([r.batchId,r.revisionId,r.version,r.lineId]);
const minute=(n:number)=>Number.isSafeInteger(n)&&n>=0&&n<=1440;
/** Current source observation only; no payable time, eligibility or day counts. */
async function readCompanyPayrollAttendanceSources(tx:Query,company:PayrollCompanyScope,periodStart:string,roster:Roster,authorizeEmployee:(s:PayrollRosterEmployee)=>Promise<boolean>,authorizeMember:(s:CensusScope)=>Promise<boolean>,readAttendance:(s:AttendanceEvidenceScope)=>Promise<AttendanceEvidenceLine[]>,holdReviewOnly:boolean){
 if(process.env.NODE_ENV!=='test')return hold('PAYROLL_ACTIVATION_HOLD');
 const companyId=company.companyId;
 if(!id(companyId))return hold('PAYROLL_ATTENDANCE_ROSTER_HOLD');
 if(roster.state==='HOLD')return hold(roster.reason==='PAYROLL_READINESS_DENIED'?'PAYROLL_READINESS_DENIED':'PAYROLL_ATTENDANCE_ROSTER_HOLD');
 let period:ReturnType<typeof confirmedPayrollPeriod>;
 try{period=confirmedPayrollPeriod(periodStart);}catch{return hold('PAYROLL_ATTENDANCE_PERIOD_INVALID');}
 if(period.start!==periodStart||roster.period.start!==period.start||roster.period.end!==period.end||roster.period.scheduledPayDate!==period.scheduledPayDate||roster.sourceCompletenessConfirmed!==false||roster.calculationAuthorized!==false||roster.exportAuthorized!==false)return hold('PAYROLL_ATTENDANCE_ROSTER_HOLD');
 const isolation=await tx.$queryRaw<{level:string}[]>`SELECT current_setting('transaction_isolation') AS level`;
 if(isolation.length!==1||isolation[0]?.level!=='serializable')return hold('PAYROLL_SOURCE_TRANSACTION_HOLD');
 const employees=new Set<string>();
 for(const row of roster.roster){if(!id(row.employeeId)||employees.has(row.employeeId))return hold('PAYROLL_ATTENDANCE_ROSTER_HOLD');employees.add(row.employeeId);}
 if(!employees.size||employees.size>1000)return hold('PAYROLL_ATTENDANCE_ROSTER_HOLD');
 const employeeScopes=[...employees].sort().map(employeeId=>Object.freeze({companyId,employeeId}));
 for(const s of employeeScopes)if(!await authorizeEmployee(s))return hold('PAYROLL_READINESS_DENIED');
 const rows=await tx.$queryRaw<Row[]>`
 SELECT b.id AS "batchId", r.id AS "revisionId", r.version, r.state,
 b.scope_key AS "scopeKey", b.project_id AS "projectId", l.id AS "lineId",
 l.employee_id AS "employeeId", l.employment_revision_id AS "employmentRevisionId",
 h.employee_id AS "employmentEmployeeId", CAST(l.work_date AS text) AS "workDate"
 FROM hr_attendance_batches b
 JOIN hr_attendance_revisions r ON r.company_id=b.company_id AND r.batch_id=b.id AND r.version=b.current_version
 JOIN hr_attendance_lines l ON l.company_id=r.company_id AND l.revision_id=r.id
 LEFT JOIN hr_employment_revisions e ON e.company_id=l.company_id AND e.id=l.employment_revision_id
 LEFT JOIN hr_employments h ON h.company_id=e.company_id AND h.id=e.employment_id
 WHERE b.company_id=CAST(${companyId} AS uuid) AND b.period_start=CAST(${period.start} AS date)
 ORDER BY l.employee_id,b.project_id,l.work_date,l.id LIMIT 10001`;
 if(rows.length>10000)return hold('PAYROLL_ATTENDANCE_BOUND_HOLD');
 const groups=new Map<string,{scope:CensusScope;day:string;state:string;batchId:string;revisionId:string;version:number;rows:Map<string,Row>}>(),seen=new Set<string>(),scopes=new Map<string,CensusScope>();
 const add=(s:CensusScope)=>{const p=Object.freeze({...s});scopes.set(key(p.employeeId,p.projectId),p);return p;};
 for(const m of roster.members){const s=m.scope;if(s.companyId!==companyId||!employees.has(s.employeeId)||(s.projectId!==null&&!id(s.projectId)))return hold('PAYROLL_ATTENDANCE_ROSTER_HOLD');add(s);}
 for(const r of rows){
  if(![r.batchId,r.revisionId,r.lineId,r.employeeId,r.employmentRevisionId].every(id)||!employees.has(r.employeeId)||r.employmentEmployeeId!==r.employeeId||(r.projectId!==null&&!id(r.projectId))||r.scopeKey!==(r.projectId??'OFFICE')||!Number.isSafeInteger(r.version)||r.version<1||!['DRAFT','RETURNED','SUBMITTED'].includes(r.state)||seen.has(r.lineId))return hold('PAYROLL_ATTENDANCE_CENSUS_INVALID');
  try{if(confirmedPayrollPeriod(r.workDate).start!==period.start)return hold('PAYROLL_ATTENDANCE_CENSUS_INVALID');}catch{return hold('PAYROLL_ATTENDANCE_CENSUS_INVALID');}
  seen.add(r.lineId);const s=add({companyId,employeeId:r.employeeId,projectId:r.projectId}),k=key(r.employeeId,r.projectId,r.workDate);let g=groups.get(k);
  if(!g){g={scope:s,day:r.workDate,state:r.state,batchId:r.batchId,revisionId:r.revisionId,version:r.version,rows:new Map()};groups.set(k,g);}
  if(g.state!==r.state||g.batchId!==r.batchId||g.revisionId!==r.revisionId||g.version!==r.version)return hold('PAYROLL_ATTENDANCE_CENSUS_INVALID');g.rows.set(r.lineId,r);
 }
 if(groups.size>1000||scopes.size>1000)return hold('PAYROLL_ATTENDANCE_BOUND_HOLD');
 const authorized=[...scopes.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,s])=>s);
 for(const s of authorized)if(!await authorizeMember(s))return hold('PAYROLL_READINESS_DENIED');
 const submitted=new Map<string,AttendanceEvidenceLine>(),pending:Row[]=[],byDay=new Map<string,AttendanceEvidenceLine[]>();
 for(const [,g] of [...groups.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0)){
  if(g.state!=='SUBMITTED'){for(const r of g.rows.values())pending.push(r);continue;}
  const actual=await readAttendance(Object.freeze({companyId,employeeId:g.scope.employeeId,sourceProjectId:g.scope.projectId,workDate:g.day}));
  if(actual.length!==g.rows.size)return hold('PAYROLL_ATTENDANCE_READBACK_MISMATCH');
  for(const l of actual){const r=g.rows.get(l.lineId);
   if(!r||submitted.has(l.lineId)||pin(l)!==pin(r)||l.companyId!==companyId||l.employeeId!==g.scope.employeeId||l.employmentRevisionId!==r.employmentRevisionId||l.sourceProjectId!==g.scope.projectId||l.workDate!==g.day||!minute(l.startMinute)||!minute(l.endMinute)||l.startMinute>=l.endMinute||l.recordedMinutes!==l.endMinute-l.startMinute)return hold('PAYROLL_ATTENDANCE_READBACK_MISMATCH');
   if(l.allocationId!==null||l.workCompanyId!==companyId||l.workProjectId!==g.scope.projectId)return hold('PAYROLL_ATTENDANCE_ALLOCATION_HOLD');
   submitted.set(l.lineId,l);const k=key(l.employeeId,null,l.workDate),same=byDay.get(k)??[];same.push(l);byDay.set(k,same);
  }
 }
 if(!holdReviewOnly)for(const lines of byDay.values()){if(attendanceClockCoverage(lines).overlaps.length)return hold('PAYROLL_ATTENDANCE_OVERLAP_HOLD');}
 for(const m of roster.members)for(const r of m.rows)for(const p of r.attendancePins){const l=submitted.get(p.lineId);if(!l||pin(l)!==pin(p)||l.employeeId!==m.scope.employeeId||l.sourceProjectId!==m.scope.projectId||l.workDate!==r.workDate||l.employmentRevisionId!==r.employmentRevisionId)return hold('PAYROLL_ATTENDANCE_OT_PIN_MISMATCH');}
 for(const s of authorized)if(!await authorizeMember(s))return hold('PAYROLL_READINESS_DENIED');
 for(const s of employeeScopes)if(!await authorizeEmployee(s))return hold('PAYROLL_READINESS_DENIED');
 const observed=new Set([...submitted.values()].map(l=>l.employeeId)),unsubmitted=new Set(pending.map(l=>l.employeeId));
 return {state:'COMPANY_ATTENDANCE_INPUTS_ONLY' as const,period,roster,coverage:employeeScopes.map(s=>({employeeId:s.employeeId,submittedObserved:observed.has(s.employeeId),unsubmittedObserved:unsubmitted.has(s.employeeId),payableInput:'NOT_VERIFIED' as const})),
 submitted:[...submitted.values()].sort((a,b)=>a.lineId<b.lineId?-1:a.lineId>b.lineId?1:0).map(l=>({batchId:l.batchId,revisionId:l.revisionId,version:l.version,lineId:l.lineId,employeeId:l.employeeId,employmentRevisionId:l.employmentRevisionId,sourceProjectId:l.sourceProjectId,workDate:l.workDate,startMinute:l.startMinute,endMinute:l.endMinute,recordedMinutes:l.recordedMinutes})),
 pending:pending.sort((a,b)=>a.lineId<b.lineId?-1:a.lineId>b.lineId?1:0).map(l=>({batchId:l.batchId,revisionId:l.revisionId,version:l.version,lineId:l.lineId,employeeId:l.employeeId,employmentRevisionId:l.employmentRevisionId,projectId:l.projectId,workDate:l.workDate,state:l.state})),
 sourceCompletenessConfirmed:false as const,calculationAuthorized:false as const,exportAuthorized:false as const};
}

/** Normal payroll source admission keeps the existing fail-closed overlap gate. */
export async function readCompanyPayrollAttendance(tx:Query,company:PayrollCompanyScope,periodStart:string,roster:Roster,authorizeEmployee:(s:PayrollRosterEmployee)=>Promise<boolean>,authorizeMember:(s:CensusScope)=>Promise<boolean>,readAttendance:(s:AttendanceEvidenceScope)=>Promise<AttendanceEvidenceLine[]>){
 return readCompanyPayrollAttendanceSources(tx,company,periodStart,roster,authorizeEmployee,authorizeMember,readAttendance,false);
}

type AttendanceHold=Readonly<{lineId:string;revisionId:string;reference:string}>;

/** Separate disposable review of blocked source observations. Only a receipt
 * escapes this path, never a payroll-ready source inventory. */
export async function readCompanyPayrollAttendanceHoldReview(
 tx:Query,company:PayrollCompanyScope,periodStart:string,roster:Roster,authorizeEmployee:(s:PayrollRosterEmployee)=>Promise<boolean>,authorizeMember:(s:CensusScope)=>Promise<boolean>,readAttendance:(s:AttendanceEvidenceScope)=>Promise<AttendanceEvidenceLine[]>,
 actorId:string,holds:readonly AttendanceHold[],expectedPin?:string,
){
 if(process.env.NODE_ENV!=='test'||!id(actorId)||!id(company?.companyId)||
    !Array.isArray(holds)||holds.length===0||holds.length>10000||
    (expectedPin!==undefined&&(typeof expectedPin!=='string'||!/^[a-f0-9]{64}$/.test(expectedPin))))return null;
 const pendingHolds=new Map<string,AttendanceHold>();
 for(const entry of holds){
  if(!entry||!id(entry.lineId)||!id(entry.revisionId)||pendingHolds.has(entry.lineId)||
     typeof entry.reference!=='string'||!entry.reference.length||entry.reference.length>200||
     entry.reference.trim()!==entry.reference)return null;
  pendingHolds.set(entry.lineId,Object.freeze({lineId:entry.lineId,revisionId:entry.revisionId,reference:entry.reference}));
 }
 const scope=Object.freeze({companyId:company.companyId});
 const guard=await tx.$queryRaw<{readOnly:string;level:string}[]>`
  SELECT current_setting('transaction_read_only') AS "readOnly",current_setting('transaction_isolation') AS level`;
 if(guard.length!==1||guard[0]?.readOnly!=='on'||guard[0]?.level!=='serializable')return null;
 const source=await readCompanyPayrollAttendanceSources(tx,scope,periodStart,roster,authorizeEmployee,authorizeMember,readAttendance,true);
 if(source.state!=='COMPANY_ATTENDANCE_INPUTS_ONLY')return null;
 const byDay=new Map<string,typeof source.submitted>();
 for(const line of source.submitted){
  const group=key(line.employeeId,null,line.workDate),rows=byDay.get(group)??[];
  rows.push(line);byDay.set(group,rows);
 }
 let overlappingDays=0,heldSources=0,overlappingClockMinutes=0,duplicateObservedMinutes=0;
 const holdPins:string[]=[];
 for(const lines of byDay.values()){
  const coverage=attendanceClockCoverage(lines);
  if(!coverage.overlaps.length)continue;
  overlappingDays++;overlappingClockMinutes+=coverage.overlappingClockMinutes;
  duplicateObservedMinutes+=coverage.duplicateObservedMinutes;
  for(const line of lines){
   if(!coverage.overlaps.some(span=>line.startMinute<span.endMinute&&span.startMinute<line.endMinute))continue;
   const entry=pendingHolds.get(line.lineId);
   if(!entry||entry.revisionId!==line.revisionId)return null;
   pendingHolds.delete(line.lineId);heldSources++;
   holdPins.push(JSON.stringify([line.lineId,line.revisionId,entry.reference]));
  }
 }
 if(!overlappingDays||pendingHolds.size)return null;
 const reviewPin=createHash('sha256').update(JSON.stringify([
  'HR04_CANONICAL_ATTENDANCE_HOLD_REVIEW_V1',scope.companyId,actorId,source.period,
  source.submitted,source.pending,holdPins.sort(),
 ])).digest('hex');
 if(expectedPin!==undefined&&reviewPin!==expectedPin)return null;
 return {state:'SYNTHETIC_CANONICAL_ATTENDANCE_HOLD_REVIEW_ONLY' as const,overlappingDays,heldSources,
  overlappingClockMinutes,duplicateObservedMinutes,reviewPin,payableInputVerified:false as const,
  sourceCompletenessConfirmed:false as const,calculationAuthorized:false as const,
  exportAuthorized:false as const,postingAuthorized:false as const};
}
