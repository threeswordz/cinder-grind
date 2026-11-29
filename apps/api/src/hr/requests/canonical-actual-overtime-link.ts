import {Prisma} from '@prisma/client';
import {prepareActualOvertime,type AttendanceSource,type OvertimeSelection} from './actual-overtime-evidence';
import * as input from '../hr-input';

/** Integration-only read preparation. Caller must authorize the actor and
 * scope from live server-side records, open a SERIALIZABLE transaction, and
 * persist immutable evidence in that SAME transaction. Never expose directly
 * as an endpoint; no client-supplied source rows, totals, or scope. No writes.
 * SQL is intentionally parameterized against the canonical HR02 physical
 * tables; no duplicated attendance models and no cross-lane schema changes.
 * This module is not registered or invoked on the isolated HR03 branch. */
export type AuthorizedOvertimeScope=Readonly<{companyId:string;projectId:string|null;employeeId:string}>;
type CanonicalRow={
 batchId:string;revisionId:string;version:number;currentVersion:number;state:string;lineId:string;
 companyId:string;projectId:string|null;employeeId:string;employmentRevisionId:string;workDate:Date;
 startMinute:number;endMinute:number;allocationId:string|null;
};
const unavailable=():never=>{throw new Error('HR_OVERTIME_SOURCE_UNAVAILABLE');};

export async function prepareCanonicalActualOvertime(
 tx:Prisma.TransactionClient,scope:AuthorizedOvertimeScope,requestRevisionId:string,workDate:string,
 selections:readonly OvertimeSelection[],excessReason:string|null,
){
 const companyId=input.uuid(scope.companyId),employeeId=input.uuid(scope.employeeId);
 const projectId=scope.projectId===null?null:input.uuid(scope.projectId);
 const revisionId=input.uuid(requestRevisionId),date=input.day(workDate);
 const revision=await tx.hrWorkRequestRevision.findFirst({where:{
  id:revisionId,companyId,projectId,request:{employeeId,kind:'OVERTIME'},
  approvalInstance:{approvalState:'APPROVED'},operation:{not:'CANCELLATION'},
 },select:{id:true,requestId:true,version:true,employmentRevisionId:true,
  request:{select:{currentVersion:true}},days:{where:{workDate:date},select:{requestedOvertimeMinutes:true}}}});
 // Do not attach to historical or ambiguous attempts (including a pending
 // or rejected successor) until effective-version policy is integrated.
 if(!revision||revision.version!==revision.request.currentVersion||revision.days.length!==1)return unavailable();
 const requestedMinutes=revision.days[0]?.requestedOvertimeMinutes;
 if(requestedMinutes===null||requestedMinutes===undefined)return unavailable();
 // Verify transaction isolation before resolving source evidence. This is an
 // integration precondition, not a substitute for a same-transaction write.
 const isolation=await tx.$queryRaw<{level:string}[]>`SELECT current_setting('transaction_isolation') AS level`;
 if(isolation[0]?.level!=='serializable')return unavailable();
 // Select all current submitted canonical rows for the employee/day at the
 // exact Company and Project (NULL means office). Never prefilter employment
 // or allocation: the pure validator must detect and deny mixed evidence.
 const rows=await tx.$queryRaw<CanonicalRow[]>(Prisma.sql`
  SELECT b.id AS "batchId",r.id AS "revisionId",r.version,b.current_version AS "currentVersion",
    r.state,l.id AS "lineId",l.company_id AS "companyId",b.project_id AS "projectId",
    l.employee_id AS "employeeId",l.employment_revision_id AS "employmentRevisionId",
    l.work_date AS "workDate",l.start_minute AS "startMinute",l.end_minute AS "endMinute",
    l.allocation_id AS "allocationId"
  FROM hr_attendance_batches b
  JOIN hr_attendance_revisions r ON r.company_id=b.company_id AND r.batch_id=b.id AND r.version=b.current_version
  JOIN hr_attendance_lines l ON l.company_id=r.company_id AND l.revision_id=r.id
  WHERE b.company_id=${companyId}::uuid AND b.project_id IS NOT DISTINCT FROM ${projectId}::uuid
    AND l.employee_id=${employeeId}::uuid AND l.work_date=${workDate}::date AND r.state='SUBMITTED'
  ORDER BY l.start_minute,l.end_minute,l.id
 `);
 const sources:AttendanceSource[]=rows.map(row=>({...row,workDate:row.workDate.toISOString().slice(0,10)}));
 return prepareActualOvertime({requestRevisionId:revision.id,companyId,projectId,employeeId,
  employmentRevisionId:revision.employmentRevisionId,workDate,requestedMinutes},sources,selections,excessReason);
}
