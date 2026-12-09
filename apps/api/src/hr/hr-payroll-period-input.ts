import type {CensusScope,PayrollCompanyScope} from './hr-payroll-census';
import type {PayrollRosterEmployee} from './hr-payroll-roster';
import type {readCompanyPayrollAttendance} from './hr-payroll-attendance-input';
import {confirmedPayrollPeriod,isCanonicalPayrollId as id} from './hr-payroll-canonical-input';
import {observePayrollDaySources} from './hr-payroll-day-sources';
import {reconcilePayrollProjectSources} from './hr-payroll-project-sources';
import {prepareSyntheticPayrollDraftInputs} from './hr-payroll-draft-inputs';
type Query={$queryRaw<T>(strings:TemplateStringsArray,...values:unknown[]):Promise<T>};
type Inputs=Awaited<ReturnType<typeof readCompanyPayrollAttendance>>;
type Employment={employeeId:string;employmentId:string;currentVersion:number;revisionId:string;version:number;startDate:string;endDate:string|null};
type Leave={employeeId:string;requestId:string;requestRevisionId:string;currentVersion:number;version:number;projectId:string|null;employmentRevisionId:string;operation:string;approvalId:string;approvalCompanyId:string|null;approvalEntityType:string|null;approvalEntityId:string|null;approvalState:string|null;workDate:string;leavePortion:string|null;requestedMinutes:number|null};
const hold=(reason:string)=>({state:'HOLD' as const,reason,sourceCompletenessConfirmed:false as const,calculationAuthorized:false as const,exportAuthorized:false as const});
const date=(s:string)=>{try{confirmedPayrollPeriod(s);return true;}catch{return false;}};
const version=(n:number)=>Number.isSafeInteger(n)&&n>0;
const scopeKey=(s:CensusScope)=>JSON.stringify([s.employeeId,s.projectId]);
/** Observe recorded date windows and request revisions, not effective payroll
 * eligibility, paid leave, entitlement, absence or statutory calculations. */
export async function readCompanyPayrollPeriodInputs(tx:Query,company:PayrollCompanyScope,periodStart:string,inputs:Inputs,authorizeEmployee:(s:PayrollRosterEmployee)=>Promise<boolean>,authorizeMember:(s:CensusScope)=>Promise<boolean>){
 if(process.env.NODE_ENV!=='test')return hold('PAYROLL_ACTIVATION_HOLD');
 const companyId=company.companyId;
 if(!id(companyId))return hold('PAYROLL_PERIOD_INPUT_HOLD');
 if(inputs.state==='HOLD')return hold(inputs.reason==='PAYROLL_READINESS_DENIED'?'PAYROLL_READINESS_DENIED':'PAYROLL_PERIOD_INPUT_HOLD');
 let period:ReturnType<typeof confirmedPayrollPeriod>;
 try{period=confirmedPayrollPeriod(periodStart);}catch{return hold('PAYROLL_PERIOD_INPUT_HOLD');}
 if(period.start!==periodStart||inputs.period.start!==period.start||inputs.period.end!==period.end||inputs.period.scheduledPayDate!==period.scheduledPayDate||inputs.sourceCompletenessConfirmed!==false||inputs.calculationAuthorized!==false||inputs.exportAuthorized!==false)return hold('PAYROLL_PERIOD_INPUT_HOLD');
 const isolation=await tx.$queryRaw<{level:string}[]>`SELECT current_setting('transaction_isolation') AS level`;
 if(isolation.length!==1||isolation[0]?.level!=='serializable')return hold('PAYROLL_SOURCE_TRANSACTION_HOLD');
 const roster=new Map(inputs.roster.roster.map(r=>[r.employeeId,r]));
 if(!roster.size||roster.size>1000||roster.size!==inputs.roster.roster.length||[...roster.keys()].some(e=>!id(e)))return hold('PAYROLL_PERIOD_ROSTER_HOLD');
 const employeeScopes=[...roster.keys()].sort().map(employeeId=>Object.freeze({companyId,employeeId}));
 for(const s of employeeScopes)if(!await authorizeEmployee(s))return hold('PAYROLL_READINESS_DENIED');
 const history=await tx.$queryRaw<Employment[]>`
 SELECT h.employee_id AS "employeeId", h.id AS "employmentId", h.current_version AS "currentVersion",
 r.id AS "revisionId", r.version, CAST(r.start_date AS text) AS "startDate", CAST(r.end_date AS text) AS "endDate"
 FROM hr_employments h JOIN hr_employment_revisions r ON r.company_id=h.company_id AND r.employment_id=h.id
 WHERE h.company_id=CAST(${companyId} AS uuid) ORDER BY h.employee_id,r.version LIMIT 10001`;
 if(history.length>10000)return hold('PAYROLL_PERIOD_BOUND_HOLD');
 const byId=new Map<string,Employment>(),keys=new Set<string>(),current=new Map<string,Employment>(),counts=new Map<string,number>();
 for(const h of history){
  const r=roster.get(h.employeeId),k=JSON.stringify([h.employmentId,h.version]);
  if(!r||!id(h.revisionId)||!id(h.employmentId)||h.employmentId!==r.employmentId||h.currentVersion!==r.currentVersion||!version(h.version)||h.version>h.currentVersion||!date(h.startDate)||(h.endDate!==null&&(!date(h.endDate)||h.endDate<h.startDate))||byId.has(h.revisionId)||keys.has(k))return hold('PAYROLL_EMPLOYMENT_HISTORY_HOLD');
  keys.add(k);byId.set(h.revisionId,h);counts.set(h.employeeId,(counts.get(h.employeeId)??0)+1);
  if(h.version===h.currentVersion)current.set(h.employeeId,h);
 }
 for(const r of roster.values()){
  const h=current.get(r.employeeId);
  if(h?(h.revisionId!==r.revisionId||h.startDate!==r.startDate||h.endDate!==r.endDate):r.revisionId!==null)return hold('PAYROLL_EMPLOYMENT_HISTORY_HOLD');
  if(r.currentVersion!==null&&r.currentVersion!==(counts.get(r.employeeId)??0))return hold('PAYROLL_EMPLOYMENT_HISTORY_HOLD');
 }
 const covers=(employeeId:string,revisionId:string,day:string)=>{const h=byId.get(revisionId);return !!h&&h.employeeId===employeeId&&date(day)&&day>=h.startDate&&(h.endDate===null||day<=h.endDate);};
 for(const l of [...inputs.submitted,...inputs.pending])if(!covers(l.employeeId,l.employmentRevisionId,l.workDate))return hold('PAYROLL_EMPLOYMENT_SOURCE_PIN_HOLD');
 for(const m of inputs.roster.members)for(const r of m.rows)if(!covers(m.scope.employeeId,r.employmentRevisionId,r.workDate))return hold('PAYROLL_EMPLOYMENT_SOURCE_PIN_HOLD');
 // Discover only identities and scopes before reading approval or leave portion facts.
 const population=await tx.$queryRaw<Pick<Leave,'employeeId'|'requestRevisionId'|'projectId'|'workDate'>[]>`
 SELECT q.employee_id AS "employeeId", r.id AS "requestRevisionId", r.project_id AS "projectId", CAST(d.work_date AS text) AS "workDate"
 FROM hr_work_request_days d JOIN hr_work_request_revisions r ON r.company_id=d.company_id AND r.id=d.revision_id
 JOIN hr_work_requests q ON q.company_id=r.company_id AND q.id=r.request_id
 WHERE q.company_id=CAST(${companyId} AS uuid) AND q.kind='LEAVE' AND d.work_date>=CAST(${period.start} AS date) AND d.work_date<=CAST(${period.end} AS date)
 ORDER BY q.employee_id,q.id,r.version,d.work_date LIMIT 10001`;
 if(population.length>10000)return hold('PAYROLL_PERIOD_BOUND_HOLD');
 const scopes=new Map<string,CensusScope>(),days=new Map<string,typeof population[number]>();
 const add=(employeeId:string,projectId:string|null)=>{const s=Object.freeze({companyId,employeeId,projectId});scopes.set(scopeKey(s),s);};
 for(const m of inputs.roster.members)add(m.scope.employeeId,m.scope.projectId);
 for(const l of inputs.submitted)add(l.employeeId,l.sourceProjectId);
 for(const l of inputs.pending)add(l.employeeId,l.projectId);
 const dayKey=(l:Pick<Leave,'requestRevisionId'|'workDate'>)=>JSON.stringify([l.requestRevisionId,l.workDate]);
 for(const l of population){const k=dayKey(l);
  if(!roster.has(l.employeeId)||!id(l.requestRevisionId)||(l.projectId!==null&&!id(l.projectId))||!date(l.workDate)||l.workDate<period.start||l.workDate>period.end||days.has(k))return hold('PAYROLL_LEAVE_SOURCE_HOLD');
  days.set(k,l);add(l.employeeId,l.projectId);
 }
 if(scopes.size>1000)return hold('PAYROLL_PERIOD_BOUND_HOLD');
 const authorized=[...scopes.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,s])=>s);
 for(const s of authorized)if(!await authorizeMember(s))return hold('PAYROLL_READINESS_DENIED');
 const leave=await tx.$queryRaw<Leave[]>`
 SELECT q.employee_id AS "employeeId", q.id AS "requestId", r.id AS "requestRevisionId", q.current_version AS "currentVersion", r.version,
 r.project_id AS "projectId", r.employment_revision_id AS "employmentRevisionId", r.operation, r.approval_instance_id AS "approvalId",
 a.company_id AS "approvalCompanyId", a.entity_type AS "approvalEntityType", a.entity_id AS "approvalEntityId", a.approval_state AS "approvalState",
 CAST(d.work_date AS text) AS "workDate", d.leave_portion AS "leavePortion", d.requested_overtime_minutes AS "requestedMinutes"
 FROM hr_work_request_days d JOIN hr_work_request_revisions r ON r.company_id=d.company_id AND r.id=d.revision_id
 JOIN hr_work_requests q ON q.company_id=r.company_id AND q.id=r.request_id
 LEFT JOIN approval_instances a ON a.id=r.approval_instance_id
 WHERE q.company_id=CAST(${companyId} AS uuid) AND q.kind='LEAVE' AND d.work_date>=CAST(${period.start} AS date) AND d.work_date<=CAST(${period.end} AS date)
 ORDER BY q.employee_id,q.id,r.version,d.work_date LIMIT 10001`;
 if(leave.length!==population.length)return hold('PAYROLL_LEAVE_READBACK_HOLD');
 // A request revision may cover several dates, but cannot change its identity,
 // approval lineage or version between those days. Different revisions must
 // not share a version or approval instance. Do not infer effective leave.
 const requests=new Map<string,string>(), revisions=new Map<string,string>(), revisionVersions=new Map<string,string>(), approvals=new Map<string,string>();
 for(const l of leave){const k=dayKey(l),p=days.get(k);
  if(!p||p.employeeId!==l.employeeId||p.projectId!==l.projectId||![l.requestId,l.approvalId].every(id)||!version(l.version)||!version(l.currentVersion)||l.version>l.currentVersion||!['REQUEST','CORRECTION','CANCELLATION'].includes(l.operation)||l.approvalCompanyId!==companyId||l.approvalEntityType!=='HR_WORK_REQUEST_REVISION'||l.approvalEntityId!==l.requestRevisionId||l.approvalState===null||!['SUBMITTED','APPROVED','REJECTED','RETURNED','CANCELLED'].includes(l.approvalState)||!covers(l.employeeId,l.employmentRevisionId,l.workDate)||l.leavePortion===null||!['FULL_DAY','HALF_AM','HALF_PM'].includes(l.leavePortion)||l.requestedMinutes!==null)return hold('PAYROLL_LEAVE_SOURCE_HOLD');
  const request=JSON.stringify([l.employeeId,l.currentVersion]);
  const revision=JSON.stringify([l.requestId,l.employeeId,l.version,l.currentVersion,l.projectId,l.employmentRevisionId,l.operation,l.approvalId,l.approvalState]);
  const revisionVersion=JSON.stringify([l.requestId,l.version]);
  if((requests.has(l.requestId)&&requests.get(l.requestId)!==request)||(revisions.has(l.requestRevisionId)&&revisions.get(l.requestRevisionId)!==revision)||(revisionVersions.has(revisionVersion)&&revisionVersions.get(revisionVersion)!==l.requestRevisionId)||(approvals.has(l.approvalId)&&approvals.get(l.approvalId)!==l.requestRevisionId))return hold('PAYROLL_LEAVE_IDENTITY_HOLD');
  requests.set(l.requestId,request);revisions.set(l.requestRevisionId,revision);revisionVersions.set(revisionVersion,l.requestRevisionId);approvals.set(l.approvalId,l.requestRevisionId);
  days.delete(k);
 }
 if(days.size)return hold('PAYROLL_LEAVE_READBACK_HOLD');
 for(const s of authorized)if(!await authorizeMember(s))return hold('PAYROLL_READINESS_DENIED');
 for(const s of employeeScopes)if(!await authorizeEmployee(s))return hold('PAYROLL_READINESS_DENIED');
 const windows=history.map(h=>({...h,overlapsPeriod:h.startDate<=period.end&&(h.endDate===null||h.endDate>=period.start)}));
 const overlap=new Set(windows.filter(h=>h.overlapsPeriod).map(h=>h.employeeId)),observedLeave=new Set(leave.map(l=>l.employeeId));
 const leaveRows=leave.map(l=>({employeeId:l.employeeId,requestId:l.requestId,requestRevisionId:l.requestRevisionId,currentVersion:l.currentVersion,version:l.version,projectId:l.projectId,employmentRevisionId:l.employmentRevisionId,operation:l.operation,approvalId:l.approvalId,approvalState:l.approvalState,workDate:l.workDate,leavePortion:l.leavePortion,currentRevisionObserved:l.version===l.currentVersion}));
 const daySources=observePayrollDaySources(inputs.submitted,inputs.pending,inputs.roster.members,leaveRows);
 const projectSources=reconcilePayrollProjectSources(companyId,inputs.submitted,inputs.pending,inputs.roster.members);
 if(projectSources===null)return hold('PAYROLL_PROJECT_SOURCE_RECONCILIATION_HOLD');
 const draftInputs=prepareSyntheticPayrollDraftInputs(period,inputs.roster.roster,windows,inputs.submitted,inputs.pending,inputs.roster.members,leaveRows);
 if(draftInputs===null)return hold('PAYROLL_DRAFT_INPUT_RECONCILIATION_HOLD');
 return {state:'COMPANY_PERIOD_INPUTS_ONLY' as const,period,inputs,windows,leave:leaveRows,daySources,projectSources,draftInputs,coverage:employeeScopes.map(s=>({employeeId:s.employeeId,recordedEmploymentWindowOverlaps:overlap.has(s.employeeId),leaveRequestDayObserved:observedLeave.has(s.employeeId),effectiveEligibility:'NOT_VERIFIED' as const,payableInput:'NOT_VERIFIED' as const})),sourceCompletenessConfirmed:false as const,calculationAuthorized:false as const,exportAuthorized:false as const};
}
