import type {Prisma} from '@prisma/client';
import {readCurrentAttendanceEvidence} from '../attendance-evidence';
import {prepareActualOvertime,type AttendanceSource,type OvertimeSelection} from './actual-overtime-evidence';
import * as input from '../hr-input';

/** Integration-only read preparation. Caller must authorize the actor and
 * scope from live server-side records, open a SERIALIZABLE transaction, and
 * persist immutable evidence in that SAME transaction. Never expose directly
 * as an endpoint; no client-supplied source rows, totals, or scope. No writes.
 * Attendance is resolved through the canonical HR02 reader;
 * no duplicate attendance query or cross-lane source model.
 * This module is not registered or invoked on the isolated HR03 branch. */
export type AuthorizedOvertimeScope=Readonly<{companyId:string;projectId:string|null;employeeId:string}>;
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
 // Read the canonical HR02 current SUBMITTED source; preserve work attribution.
 const rows=await readCurrentAttendanceEvidence(tx,{companyId,employeeId,sourceProjectId:projectId,workDate});
 const sources:AttendanceSource[]=rows.map(row=>{
  if(row.workCompanyId!==companyId||row.workProjectId!==projectId||row.sourceProjectId!==projectId||row.allocationId!==null)return unavailable();
  return {batchId:row.batchId,revisionId:row.revisionId,version:row.version,currentVersion:row.version,state:'SUBMITTED',
   lineId:row.lineId,companyId:row.companyId,projectId:row.sourceProjectId,employeeId:row.employeeId,
   employmentRevisionId:row.employmentRevisionId,workDate:row.workDate,startMinute:row.startMinute,endMinute:row.endMinute,allocationId:row.allocationId};
 });
 return prepareActualOvertime({requestRevisionId:revision.id,companyId,projectId,employeeId,
  employmentRevisionId:revision.employmentRevisionId,workDate,requestedMinutes},sources,selections,excessReason);
}
