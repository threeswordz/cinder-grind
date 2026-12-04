import type {CensusScope,PayrollCompanyScope,readPayrollCompanyOvertimeCensus} from './hr-payroll-census';
import {confirmedPayrollPeriod,isCanonicalPayrollId} from './hr-payroll-canonical-input';

export type PayrollRosterEmployee=Readonly<{companyId:string;employeeId:string}>;
type Query={$queryRaw<T>(strings:TemplateStringsArray,...values:unknown[]):Promise<T>};
type RosterRow={employeeId:string;isActive:boolean;employmentId:string|null;currentVersion:number|null;revisionId:string|null;startDate:string|null;endDate:string|null};
type OvertimeCensus=Awaited<ReturnType<typeof readPayrollCompanyOvertimeCensus>>;
const hold=(reason:string)=>({state:'HOLD' as const,reason,sourceCompletenessConfirmed:false as const,calculationAuthorized:false as const,exportAuthorized:false as const});
const date=(s:string)=>{try{confirmedPayrollPeriod(s);return true;}catch{return false;}};

/** Read the entire persisted Company employee master, including inactive and
 * missing HR employment records. Neither inclusion nor absence is eligibility.
 * The caller must have checked independent synthetic Company authority first. */
export async function readCompanyPayrollRoster(
 tx:Query,scope:PayrollCompanyScope,periodStart:string,
 authorizeEmployee:(employee:PayrollRosterEmployee)=>Promise<boolean>,
 readOvertime:(authorizeScope:(scope:CensusScope)=>boolean)=>Promise<OvertimeCensus>,
){
 if(process.env.NODE_ENV!=='test')return hold('PAYROLL_ACTIVATION_HOLD');
 const companyId=scope.companyId;
 if(!isCanonicalPayrollId(companyId))return hold('PAYROLL_ROSTER_SCOPE_INVALID');
 let period:ReturnType<typeof confirmedPayrollPeriod>;
 try{period=confirmedPayrollPeriod(periodStart);}catch{return hold('PAYROLL_ROSTER_PERIOD_INVALID');}
 if(period.start!==periodStart)return hold('PAYROLL_ROSTER_PERIOD_INVALID');
 const isolation=await tx.$queryRaw<{level:string}[]>`SELECT current_setting('transaction_isolation') AS level`;
 if(isolation.length!==1||isolation[0]?.level!=='serializable')return hold('PAYROLL_SOURCE_TRANSACTION_HOLD');
 const rows=await tx.$queryRaw<RosterRow[]>`
 SELECT e.id AS "employeeId", e.is_active AS "isActive", h.id AS "employmentId",
        h.current_version AS "currentVersion", r.id AS "revisionId",
        CAST(r.start_date AS text) AS "startDate", CAST(r.end_date AS text) AS "endDate"
 FROM employees e
 LEFT JOIN hr_employments h ON h.company_id=e.company_id AND h.employee_id=e.id
 LEFT JOIN hr_employment_revisions r ON r.company_id=h.company_id AND r.employment_id=h.id AND r.version=h.current_version
 WHERE e.company_id=CAST(${companyId} AS uuid)
 ORDER BY e.id LIMIT 1001`;
 if(!rows.length||rows.length>1000)return hold('PAYROLL_ROSTER_BOUND_HOLD');
 const roster=new Map<string,{scope:PayrollRosterEmployee;row:RosterRow}>();
 for(const row of rows){
  if(!isCanonicalPayrollId(row.employeeId)||typeof row.isActive!=='boolean'||roster.has(row.employeeId))return hold('PAYROLL_ROSTER_ROW_INVALID');
  if(row.employmentId===null){
   if(row.currentVersion!==null||row.revisionId!==null||row.startDate!==null||row.endDate!==null)return hold('PAYROLL_ROSTER_ROW_INVALID');
  }else{
   if(!isCanonicalPayrollId(row.employmentId)||row.currentVersion===null||!Number.isSafeInteger(row.currentVersion)||row.currentVersion<0)return hold('PAYROLL_ROSTER_ROW_INVALID');
   if(row.revisionId===null){if(row.startDate!==null||row.endDate!==null)return hold('PAYROLL_ROSTER_ROW_INVALID');}
   else if(row.currentVersion<1||!isCanonicalPayrollId(row.revisionId)||row.startDate===null||!date(row.startDate)||(row.endDate!==null&&(!date(row.endDate)||row.endDate<row.startDate)))return hold('PAYROLL_ROSTER_ROW_INVALID');
  }
  roster.set(row.employeeId,{scope:Object.freeze({companyId,employeeId:row.employeeId}),row});
 }
 const ordered=[...roster.values()].sort((a,b)=>a.row.employeeId<b.row.employeeId?-1:a.row.employeeId>b.row.employeeId?1:0);
 // All master employees require independent access, including no-OT employees.
 for(const member of ordered)if(!await authorizeEmployee(member.scope))return hold('PAYROLL_READINESS_DENIED');
 const belongs=(member:CensusScope)=>member.companyId===companyId&&roster.has(member.employeeId);
 const overtime=await readOvertime(belongs);
 if(overtime.state==='HOLD'&&overtime.reason!=='PAYROLL_COMPANY_CENSUS_EMPTY')return hold(overtime.reason);
 const members=overtime.state==='HOLD'?[]:overtime.members;
 if(overtime.state!=='HOLD'&&(overtime.state!=='COMPANY_OVERTIME_CENSUS_ONLY'||overtime.sourceCompletenessConfirmed!==false||overtime.calculationAuthorized!==false||overtime.exportAuthorized!==false||overtime.period.start!==period.start||overtime.period.end!==period.end||overtime.period.scheduledPayDate!==period.scheduledPayDate||!members.length))return hold('PAYROLL_ROSTER_OVERTIME_MISMATCH');
 const covered=new Set<string>();
 for(const member of members){if(!belongs(member.scope)||!member.rows.length)return hold('PAYROLL_ROSTER_OVERTIME_MISMATCH');covered.add(member.scope.employeeId);}
 for(const member of ordered)if(!await authorizeEmployee(member.scope))return hold('PAYROLL_READINESS_DENIED');
 // No salary, encrypted fields, documents or names are selected. This is an
 // internal commitment input only, never a payroll eligibility/result view.
 return {state:'COMPANY_ROSTER_SOURCE_ONLY' as const,period,members,
  roster:ordered.map(({row})=>({employeeId:row.employeeId,isActive:row.isActive,employmentId:row.employmentId,currentVersion:row.currentVersion,revisionId:row.revisionId,startDate:row.startDate,endDate:row.endDate,
   employmentInput:row.revisionId===null?'MISSING_CURRENT_EMPLOYMENT_REVISION' as const:'CURRENT_EMPLOYMENT_REVISION_OBSERVED' as const,
   overtimeInput:covered.has(row.employeeId)?'OVERTIME_REQUEST_DAYS_OBSERVED' as const:'NO_OVERTIME_REQUEST_DAYS_OBSERVED' as const,
   attendanceInput:'NOT_VERIFIED' as const,payableInput:'NOT_VERIFIED' as const})),
  sourceCompletenessConfirmed:false as const,calculationAuthorized:false as const,exportAuthorized:false as const};
}
