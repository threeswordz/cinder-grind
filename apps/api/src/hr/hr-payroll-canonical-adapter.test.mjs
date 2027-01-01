import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {readSyntheticPayrollOvertimeSource as read,readSyntheticPayrollOvertimeSourceSet as set,readSyntheticPayrollOvertimeCensus as census} from '../../dist/hr/hr-payroll-canonical-source.js';
const previous=process.env.NODE_ENV;process.env.NODE_ENV='test';
test.after(()=>{if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous;});
const day='2026-12-01',date=new Date(day+'T00:00:00Z');
function fixture(){
 const scope={companyId:randomUUID(),employeeId:randomUUID(),projectId:randomUUID()},original={...scope},id=randomUUID(),maker=randomUUID(),employmentRevisionId=randomUUID();
 const row={id,companyId:scope.companyId,projectId:scope.projectId,makerUserId:maker,version:1,operation:'REQUEST',employmentRevisionId,request:{companyId:scope.companyId,employeeId:scope.employeeId,kind:'OVERTIME',currentVersion:1},employmentRevision:{id:employmentRevisionId,companyId:scope.companyId,employment:{companyId:scope.companyId,employeeId:scope.employeeId}},approvalInstance:{companyId:scope.companyId,entityType:'HR_WORK_REQUEST_REVISION',entityId:id,approvalState:'APPROVED'},days:[{companyId:scope.companyId,revisionId:id,workDate:date,requestedOvertimeMinutes:90}]};
 const pin={batchId:randomUUID(),revisionId:randomUUID(),version:1,lineId:randomUUID()};
 const saved={id:randomUUID(),revisionId:id,companyId:scope.companyId,workDate:date,actorUserId:maker,requestedMinutes:90,actualMinutes:60,excessReason:'SYNTHETIC confidential capture reason',attendancePins:[pin],selectedIntervals:[{...pin,startMinute:900,endMinute:960}]};
 const line={...pin,companyId:scope.companyId,employeeId:scope.employeeId,employmentRevisionId,sourceProjectId:scope.projectId,workCompanyId:scope.companyId,workProjectId:scope.projectId,allocationId:null,workDate:day,startMinute:900,endMinute:1080,recordedMinutes:180};
 const counters={isolation:0,request:0,capture:0,attendance:0,census:0};
 let mutate=false;
 const tx={
  $queryRaw:async(parts,...values)=>{
   const sql=parts.join('?');
   if(sql.includes('current_setting')){counters.isolation++;if(mutate)scope.companyId=randomUUID();return [{level:'serializable'}];}
   if(sql.includes('FROM hr_work_request_days')){counters.census++;assert.deepEqual(values,[original.companyId,original.employeeId,original.projectId,day,'2026-12-15']);return [{requestRevisionId:id,workDate:day,requestId:randomUUID(),version:1,currentVersion:1,operation:'REQUEST',approvalState:'APPROVED',approvalCompanyId:original.companyId,approvalEntityType:'HR_WORK_REQUEST_REVISION',approvalEntityId:id,requestedMinutes:90}];}
   counters.attendance++;assert.match(sql,/r.version = b.current_version AND r.state = 'SUBMITTED'/);assert.deepEqual(values,[original.companyId,original.projectId,day,original.employeeId,day]);return [line];
  },
  hrWorkRequestRevision:{findFirst:async query=>{counters.request++;assert.deepEqual(query.where,{id,companyId:original.companyId,projectId:original.projectId,request:{companyId:original.companyId,employeeId:original.employeeId,kind:'OVERTIME'}});assert.equal(query.select.reason,undefined);assert.equal(query.select.employmentRevision.select.ciphertext,undefined);return row;}},
  hrActualOvertimeEvidence:{findUnique:async query=>{counters.capture++;assert.deepEqual(query.where,{revisionId_workDate:{revisionId:id,workDate:date}});assert.deepEqual(Object.keys(query.select).sort(),['actualMinutes','actorUserId','attendancePins','companyId','excessReason','id','requestedMinutes','revisionId','selectedIntervals','workDate'].sort());return saved;}}
 };
 return {scope,id,row,saved,line,counters,tx,mutateScope(){mutate=true;},run:()=>read(tx,scope,id,day)};
}
test('actual canonical source reader composes persisted approval and employment pins, capture readback and canonical attendance SQL; minimal output excludes reason and actor',async()=>{
 const f=fixture(),r=await f.run();assert.equal(r.state,'SOURCE_ONLY');assert.equal(r.recordedActualMinutes,60);assert.deepEqual(f.counters,{isolation:1,request:1,capture:1,attendance:1,census:0});assert.equal(r.calculationAuthorized,false);assert.equal(r.exportAuthorized,false);assert.equal(JSON.stringify(r).includes(f.saved.excessReason),false);assert.equal(JSON.stringify(r).includes(f.saved.actorUserId),false);assert.equal(Object.hasOwn(r,'selectedIntervals'),false);
});
test('foreign approval entity/Company, employment owner and returned request scope all hold before capture or attendance',async()=>{
 for(const change of [f=>f.row.approvalInstance.entityId=randomUUID(),f=>f.row.approvalInstance.companyId=randomUUID(),f=>f.row.approvalInstance.entityType='OTHER',f=>f.row.employmentRevision.employment.employeeId=randomUUID(),f=>f.row.request.companyId=randomUUID(),f=>f.row.projectId=randomUUID()]){const f=fixture();change(f);assert.equal((await f.run()).reason,'PAYROLL_REQUEST_SCOPE_MISMATCH');assert.equal(f.counters.capture,0);assert.equal(f.counters.attendance,0);}
});
test('capture actor mismatch or changed request day fails before canonical attendance query',async()=>{
 const a=fixture();a.saved.actorUserId=randomUUID();assert.equal((await a.run()).reason,'ACTUAL_EVIDENCE_MISMATCH');assert.equal(a.counters.attendance,0);
 const b=fixture();b.row.days[0].workDate=new Date('2026-12-02');assert.equal((await b.run()).reason,'REQUEST_DAY_MISSING');assert.equal(b.counters.capture,0);
});
test('selected source wrapper pins scope through asynchronous readback; changed caller object cannot redirect the query',async()=>{
 const f=fixture();f.mutateScope();const r=await set(f.tx,f.scope,day,[{requestRevisionId:f.id,workDate:day}]);assert.equal(r.state,'SELECTED_SOURCES_ONLY');assert.equal(r.rows.length,1);assert.equal(f.counters.attendance,1);
});
test('census wrapper enumerates persisted source and invokes actual canonical source reader in same transaction object',async()=>{
 const f=fixture(),r=await census(f.tx,f.scope,day);assert.equal(r.state,'CURRENT_APPROVED_OVERTIME_CENSUS_ONLY');assert.equal(r.observedRequestDays,1);assert.equal(r.rows[0].recordedActualMinutes,60);assert.equal(r.sourceCompletenessConfirmed,false);assert.deepEqual(f.counters,{isolation:2,request:1,capture:1,attendance:1,census:1});
});
test('all three public internal entry points deny non-test runtime without database access; invalid synthetic scope also holds',async()=>{
 const f=fixture();process.env.NODE_ENV='production';try{for(const r of [await f.run(),await set(f.tx,f.scope,day,[]),await census(f.tx,f.scope,day)])assert.equal(r.reason,'PAYROLL_ACTIVATION_HOLD');}finally{process.env.NODE_ENV='test';}
 f.scope.employeeId='invalid';assert.equal((await f.run()).reason,'PAYROLL_SOURCE_SCOPE_INVALID');assert.deepEqual(f.counters,{isolation:0,request:0,capture:0,attendance:0,census:0});
});
