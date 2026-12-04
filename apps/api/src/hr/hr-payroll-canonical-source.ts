import {readPayrollOvertimeCensus,type CensusScope} from './hr-payroll-census';
import {prepareSelectedPayrollSources,type SourceSelection} from './hr-payroll-source-set';
import type {Prisma} from '@prisma/client';
import * as input from './hr-input';
import {readCurrentAttendanceEvidence} from './attendance-evidence';
import {confirmedPayrollPeriod,decodePayrollEvidence} from './hr-payroll-canonical-input';
import {preparePayrollOvertimeSource,type CapturedOvertime} from './hr-payroll-source-readiness';

/** Internal synthetic-only same-snapshot adapter. Caller must independently
 * authorize this exact persisted scope. No controller, grant, payroll posting,
 * bank export, wages or entitlement calculation. Never accept client pins. */
export async function readSyntheticPayrollOvertimeSource(tx:Prisma.TransactionClient,scope:{companyId:string;employeeId:string;projectId:string|null},revisionId:string,workDate:string){
  const held=(reason:string)=>({state:'HOLD' as const,reason,calculationAuthorized:false as const,exportAuthorized:false as const});
  if(process.env.NODE_ENV!=='test')return held('PAYROLL_ACTIVATION_HOLD');
  const companyId=input.uuid(scope.companyId),employeeId=input.uuid(scope.employeeId),projectId=scope.projectId===null?null:input.uuid(scope.projectId);
  const id=input.uuid(revisionId),date=input.day(workDate),period=confirmedPayrollPeriod(workDate);
  const isolation=await tx.$queryRaw<{level:string}[]>`SELECT current_setting('transaction_isolation') AS level`;
  if(isolation.length!==1||isolation[0]?.level!=='serializable')return held('PAYROLL_SOURCE_TRANSACTION_HOLD');
  const row=await tx.hrWorkRequestRevision.findFirst({where:{id,companyId,projectId,request:{employeeId,kind:'OVERTIME'}},
    select:{id:true,version:true,operation:true,employmentRevisionId:true,request:{select:{currentVersion:true}},
      approvalInstance:{select:{approvalState:true}},days:{where:{workDate:date},select:{requestedOvertimeMinutes:true}}}});
  if(!row||row.version!==row.request.currentVersion||row.approvalInstance.approvalState!=='APPROVED'||row.operation==='CANCELLATION')return held('REQUEST_NOT_CURRENT_APPROVED');
  const requestedMinutes=row.days[0]?.requestedOvertimeMinutes;
  if(row.days.length!==1||requestedMinutes==null)return held('REQUEST_DAY_MISSING');
  const saved=await tx.hrActualOvertimeEvidence.findUnique({where:{revisionId_workDate:{revisionId:id,workDate:date}}});
  if(!saved)return held('ACTUAL_EVIDENCE_MISSING');
  let capture:CapturedOvertime;
  try{
    const decoded=decodePayrollEvidence(saved.attendancePins,saved.selectedIntervals);
    capture={id:saved.id,revisionId:saved.revisionId,companyId:saved.companyId,workDate:saved.workDate.toISOString().slice(0,10),
      requestedMinutes:saved.requestedMinutes,actualMinutes:saved.actualMinutes,excessReason:saved.excessReason,...decoded};
  }catch{return held('ACTUAL_EVIDENCE_MISMATCH');}
  const current=await readCurrentAttendanceEvidence(tx,{companyId,employeeId,sourceProjectId:projectId,workDate});
  const prepared=preparePayrollOvertimeSource({revisionId:id,version:row.version,currentVersion:row.request.currentVersion,approvalState:row.approvalInstance.approvalState,
    operation:row.operation,companyId,employeeId,employmentRevisionId:row.employmentRevisionId,projectId,workDate,requestedMinutes},
    capture,current.map(line=>({...line,projectId:line.sourceProjectId})));
  return prepared.state==='SOURCE_ONLY'?{...prepared,period}:prepared;
}

/** Selected readback only: no inferred population completeness or payroll run.
 * Reuse the exact same caller-owned serializable transaction for every pin. */
export async function readSyntheticPayrollOvertimeSourceSet(tx:Prisma.TransactionClient,scope:{companyId:string;employeeId:string;projectId:string|null},periodStart:string,selections:readonly SourceSelection[]){
  const held=(reason:string)=>({state:'HOLD' as const,reason,calculationAuthorized:false as const,exportAuthorized:false as const});
  if(process.env.NODE_ENV!=='test')return held('PAYROLL_ACTIVATION_HOLD');
  const period=confirmedPayrollPeriod(periodStart);
  if(period.start!==periodStart)return held('PAYROLL_SOURCE_SET_INVALID');
  return prepareSelectedPayrollSources(selections,period,selection=>readSyntheticPayrollOvertimeSource(tx,scope,selection.requestRevisionId,selection.workDate));
}

/** No caller-selected request IDs; enumerate the persisted scoped population.
 * Remains internal test-only; caller must authorize exact scope first. */
export async function readSyntheticPayrollOvertimeCensus(tx:Prisma.TransactionClient,scope:CensusScope,periodStart:string){
  if(process.env.NODE_ENV!=='test')return {state:'HOLD' as const,reason:'PAYROLL_ACTIVATION_HOLD',calculationAuthorized:false as const,exportAuthorized:false as const};
  return readPayrollOvertimeCensus(tx,scope,periodStart,(pinned,selection)=>readSyntheticPayrollOvertimeSource(tx,pinned,selection.requestRevisionId,selection.workDate));
}
