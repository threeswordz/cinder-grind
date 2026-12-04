import type {SourcePeriod,SourceSelection,SourceOnly,SourceHold} from './hr-payroll-source-set';
import {prepareSelectedPayrollSources} from './hr-payroll-source-set';
import {confirmedPayrollPeriod} from './hr-payroll-canonical-input';

export type CensusScope=Readonly<{companyId:string;employeeId:string;projectId:string|null}>;
type CensusRow={requestRevisionId:string;workDate:string;requestId:string;version:number;currentVersion:number;operation:string;approvalState:string;approvalCompanyId:string;approvalEntityType:string;approvalEntityId:string;requestedMinutes:number|null};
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
 JOIN approval_instances a ON a.id=r.approval_instance_id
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
