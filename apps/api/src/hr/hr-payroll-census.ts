import type {SourcePeriod,SourceSelection,SourceOnly,SourceHold} from './hr-payroll-source-set';
import {prepareSelectedPayrollSources} from './hr-payroll-source-set';
import {confirmedPayrollPeriod} from './hr-payroll-canonical-input';
import {reconcileCompanyOvertimePins} from './hr-payroll-company-pin-reconciliation';

export type CensusScope=Readonly<{companyId:string;employeeId:string;projectId:string|null}>;
type CensusRow={requestRevisionId:string;workDate:string;requestId:string;version:number;currentVersion:number;operation:string;approvalState:string|null;approvalCompanyId:string|null;approvalEntityType:string|null;approvalEntityId:string|null;requestedMinutes:number|null};
type Query={$queryRaw<T>(strings:TemplateStringsArray,...values:unknown[]):Promise<T>};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const held=(reason:string)=>({state:'HOLD' as const,reason,calculationAuthorized:false as const,exportAuthorized:false as const});
const key=(r:SourceSelection)=>r.workDate+'|'+r.requestRevisionId;
/** A census of the existing current-approved OT source rule, not all payable
 * days, attendance, leave or people. Caller independently authorizes exact
 * scope and supplies the same Serializable transaction to the canonical reader. */
export async function readPayrollOvertimeCensus(tx:Query,scope:CensusScope,periodStart:string,read:(scope:CensusScope,selection:SourceSelection)=>Promise<SourceOnly|SourceHold>){
 const pinned=Object.freeze({...scope});
 if(!uuid.test(pinned.companyId)||!uuid.test(pinned.employeeId)||(pinned.projectId!==null&&!uuid.test(pinned.projectId)))return held('PAYROLL_CENSUS_SCOPE_INVALID');
 let period:SourcePeriod;
 try{period=confirmedPayrollPeriod(periodStart);}catch{return held('PAYROLL_CENSUS_PERIOD_INVALID');}
 if(period.start!==periodStart)return held('PAYROLL_CENSUS_PERIOD_INVALID');
 const isolation=await tx.$queryRaw<{level:string}[]>`SELECT current_setting('transaction_isolation') AS level`;
 if(isolation.length!==1||isolation[0]?.level!=='serializable')return held('PAYROLL_SOURCE_TRANSACTION_HOLD');
 // Include historical and unresolved rows in the bounded census so that an
 // unresolved successor is not mistaken for a complete approved population.
 const rows=await tx.$queryRaw<CensusRow[]>`
 SELECT r.id AS "requestRevisionId", CAST(d.work_date AS text) AS "workDate",
        q.id AS "requestId", r.version, q.current_version AS "currentVersion",
        r.operation, a.approval_state AS "approvalState", a.company_id AS "approvalCompanyId",
        a.entity_type AS "approvalEntityType", a.entity_id AS "approvalEntityId",
        d.requested_overtime_minutes AS "requestedMinutes"
 FROM hr_work_request_days d
 JOIN hr_work_request_revisions r ON r.id=d.revision_id AND r.company_id=d.company_id
 JOIN hr_work_requests q ON q.id=r.request_id AND q.company_id=r.company_id
 LEFT JOIN approval_instances a ON a.id=r.approval_instance_id
 WHERE q.company_id=CAST(${pinned.companyId} AS uuid) AND q.employee_id=CAST(${pinned.employeeId} AS uuid)
   AND q.kind='OVERTIME' AND r.project_id IS NOT DISTINCT FROM CAST(${pinned.projectId} AS uuid)
   AND d.work_date>=CAST(${period.start} AS date) AND d.work_date<=CAST(${period.end} AS date)
 ORDER BY d.work_date,r.id LIMIT 1001`;
 if(rows.length>1000)return held('PAYROLL_CENSUS_BOUND_HOLD');
 const seen=new Set<string>(), selected:SourceSelection[]=[];
 let historicalDays=0, nonApprovedDays=0, cancellationDays=0;
 for(const row of rows){
  if(!uuid.test(row.requestRevisionId)||!uuid.test(row.requestId)||row.approvalCompanyId!==pinned.companyId||row.approvalEntityType!=='HR_WORK_REQUEST_REVISION'||row.approvalEntityId!==row.requestRevisionId||!Number.isSafeInteger(row.version)||row.version<1||!Number.isSafeInteger(row.currentVersion)||row.currentVersion<row.version||!['REQUEST','CORRECTION','CANCELLATION'].includes(row.operation)||seen.has(key(row)))return held('PAYROLL_CENSUS_ROW_INVALID');
  try{if(confirmedPayrollPeriod(row.workDate).start!==period.start)return held('PAYROLL_CENSUS_ROW_INVALID');}catch{return held('PAYROLL_CENSUS_ROW_INVALID');}
  seen.add(key(row));
  if(row.version!==row.currentVersion){historicalDays++;continue;}
  if(row.approvalState!=='APPROVED'){nonApprovedDays++;continue;}
  if(row.operation==='CANCELLATION'){cancellationDays++;continue;}
  if(row.requestedMinutes===null||!Number.isSafeInteger(row.requestedMinutes)||row.requestedMinutes<1||row.requestedMinutes>1440)return held('PAYROLL_CENSUS_ROW_INVALID');
  selected.push({requestRevisionId:row.requestRevisionId,workDate:row.workDate});
 }
 // Do not infer effective-version payroll semantics from historical or pending
 // revisions. Keep this conservative technical hold, not an entitlement rule.
 if(historicalDays||nonApprovedDays||cancellationDays)return held('PAYROLL_CENSUS_REVISION_REVIEW_HOLD');
 if(!selected.length)return {state:'NO_CURRENT_APPROVED_OVERTIME_DAYS' as const,period:{...period},observedRequestDays:0,sourceCompletenessConfirmed:false as const,calculationAuthorized:false as const,exportAuthorized:false as const};
 const result=await prepareSelectedPayrollSources(selected,period,s=>read(pinned,s));
 if(result.state==='HOLD')return result;
 if(result.rows.length!==selected.length||result.rows.some((r,i)=>key(r)!==key(selected[i]!)))return held('PAYROLL_CENSUS_READBACK_MISMATCH');
 return {...result,state:'CURRENT_APPROVED_OVERTIME_CENSUS_ONLY' as const,observedRequestDays:rows.length,currentApprovedRequestDayCoverage:true as const};
}

export type PayrollCompanyScope=Readonly<{companyId:string}>;
type PopulationRow=SourceSelection&{employeeId:string;projectId:string|null};
type ScopedCensus=Awaited<ReturnType<typeof readPayrollOvertimeCensus>>;
export type CompanyOvertimeMember={scope:CensusScope;rows:readonly SourceOnly[]};
const scopeKey=(s:CensusScope)=>JSON.stringify([s.employeeId,s.projectId]);
/** Discover only persisted OT request-day scopes, not a payroll employee roster.
 * Company population permission must already be checked by the caller. All
 * member scopes are authorized before any individual source evidence is read. */
export async function readPayrollCompanyOvertimeCensus(
 tx:Query,company:PayrollCompanyScope,periodStart:string,
 authorize:(scope:CensusScope)=>Promise<boolean>,read:(scope:CensusScope)=>Promise<ScopedCensus>,
){
 const companyId=company.companyId;
 if(!uuid.test(companyId))return held('PAYROLL_CENSUS_SCOPE_INVALID');
 let period:SourcePeriod;
 try{period=confirmedPayrollPeriod(periodStart);}catch{return held('PAYROLL_CENSUS_PERIOD_INVALID');}
 if(period.start!==periodStart)return held('PAYROLL_CENSUS_PERIOD_INVALID');
 const isolation=await tx.$queryRaw<{level:string}[]>`SELECT current_setting('transaction_isolation') AS level`;
 if(isolation.length!==1||isolation[0]?.level!=='serializable')return held('PAYROLL_SOURCE_TRANSACTION_HOLD');
 const population=await tx.$queryRaw<PopulationRow[]>`
 SELECT q.employee_id AS "employeeId", r.project_id AS "projectId", r.id AS "requestRevisionId",
        CAST(d.work_date AS text) AS "workDate"
 FROM hr_work_request_days d
 JOIN hr_work_request_revisions r ON r.id=d.revision_id AND r.company_id=d.company_id
 JOIN hr_work_requests q ON q.id=r.request_id AND q.company_id=r.company_id
 WHERE q.company_id=CAST(${companyId} AS uuid) AND q.kind='OVERTIME'
 AND d.work_date>=CAST(${period.start} AS date) AND d.work_date<=CAST(${period.end} AS date)
 ORDER BY q.employee_id,r.project_id,d.work_date,r.id LIMIT 1001`;
 if(population.length>1000)return held('PAYROLL_CENSUS_BOUND_HOLD');
 if(!population.length)return held('PAYROLL_COMPANY_CENSUS_EMPTY');
 const groups=new Map<string,{scope:CensusScope;days:Set<string>}>(),seen=new Set<string>();
 for(const row of population){
  if(!uuid.test(row.employeeId)||(row.projectId!==null&&!uuid.test(row.projectId))||!uuid.test(row.requestRevisionId)||seen.has(key(row)))return held('PAYROLL_COMPANY_CENSUS_ROW_INVALID');
  try{if(confirmedPayrollPeriod(row.workDate).start!==period.start)return held('PAYROLL_COMPANY_CENSUS_ROW_INVALID');}catch{return held('PAYROLL_COMPANY_CENSUS_ROW_INVALID');}
  seen.add(key(row));
  const scope=Object.freeze({companyId,employeeId:row.employeeId,projectId:row.projectId}),id=scopeKey(scope);
  let group=groups.get(id);
  if(!group){group={scope,days:new Set()};groups.set(id,group);}
  group.days.add(key(row));
 }
 if(groups.size>128)return held('PAYROLL_CENSUS_BOUND_HOLD');
 const ordered=[...groups.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,g])=>g);
 for(const {scope} of ordered)if(!await authorize(scope))return held('PAYROLL_READINESS_DENIED');
 const members:CompanyOvertimeMember[]=[],evidence=new Set<string>(),pins=new Set<string>();
 for(const {scope,days} of ordered){
  const result=await read(scope);
  if(result.state!=='CURRENT_APPROVED_OVERTIME_CENSUS_ONLY'||result.currentApprovedRequestDayCoverage!==true||result.sourceCompletenessConfirmed!==false||result.calculationAuthorized!==false||result.exportAuthorized!==false||result.observedRequestDays!==days.size||result.rows.length!==days.size||result.period.start!==period.start||result.period.end!==period.end||result.period.scheduledPayDate!==period.scheduledPayDate)return held('PAYROLL_COMPANY_CENSUS_MEMBER_HOLD');
  const actual=new Set<string>();
  for(const row of result.rows){
   const k=key(row);
   if(!days.has(k)||actual.has(k)||evidence.has(row.actualEvidenceId))return held('PAYROLL_COMPANY_CENSUS_MEMBER_MISMATCH');
   actual.add(k);evidence.add(row.actualEvidenceId);
   for(const pin of row.attendancePins){if(pins.has(pin.lineId))return held('PAYROLL_COMPANY_CENSUS_SHARED_PIN_HOLD');pins.add(pin.lineId);if(pins.size>10000)return held('PAYROLL_CENSUS_BOUND_HOLD');}
  }
  members.push({scope,rows:result.rows});
 }
 const pinHold=reconcileCompanyOvertimePins(companyId,members);
 if(pinHold)return held(pinHold);
 // Recheck every member after all source reads; never publish a partial group.
 for(const {scope} of ordered)if(!await authorize(scope))return held('PAYROLL_READINESS_DENIED');
 return {state:'COMPANY_OVERTIME_CENSUS_ONLY' as const,period,members,observedRequestDays:population.length,
  sourceCompletenessConfirmed:false as const,calculationAuthorized:false as const,exportAuthorized:false as const};
}
