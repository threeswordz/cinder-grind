import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {preparePayrollOvertimeSource as prepare} from './hr-payroll-source-readiness.ts';
const companyId=randomUUID(),employeeId=randomUUID(),employmentRevisionId=randomUUID(),projectId=randomUUID(),workDate='2026-12-01';
const day={companyId,employeeId,employmentRevisionId,projectId,workDate,revisionId:randomUUID(),version:1,currentVersion:1,approvalState:'APPROVED',operation:'REQUEST',requestedMinutes:90};
const pin={batchId:randomUUID(),revisionId:randomUUID(),version:2,lineId:randomUUID()};
const raw={...pin,companyId,employeeId,employmentRevisionId,projectId,workDate,startMinute:1020,endMinute:1140,allocationId:null,workCompanyId:companyId,workProjectId:projectId};
const captured={id:randomUUID(),revisionId:day.revisionId,companyId,workDate,requestedMinutes:90,actualMinutes:60,excessReason:null,attendancePins:[pin],selectedIntervals:[{...pin,startMinute:1020,endMinute:1080}]};
test('handoff emits exact persisted source pins and actual minutes, never payable or requested minutes',()=>{
  const result=prepare(day,captured,[raw]);assert.equal(result.state,'SOURCE_ONLY');assert.equal(result.recordedActualMinutes,60);
  assert.deepEqual(result.attendancePins,[pin]);assert.equal(result.calculationAuthorized,false);assert.equal(result.exportAuthorized,false);
  assert.equal(Object.hasOwn(result,'requestedMinutes'),false);assert.equal(Object.hasOwn(result,'payableMinutes'),false);
  assert.equal(Object.hasOwn(result,'excessReason'),false);
});
test('missing actual evidence differs from explicitly captured zero and requested time is never substituted',()=>{
  assert.equal(prepare(day,null,[raw]).reason,'ACTUAL_EVIDENCE_MISSING');
  const zero=prepare(day,{...captured,actualMinutes:0,selectedIntervals:[]},[raw]);assert.equal(zero.state,'SOURCE_ONLY');assert.equal(zero.recordedActualMinutes,0);
  assert.equal(prepare(day,{...captured,actualMinutes:0,selectedIntervals:[]},[]).state,'HOLD');
});
test('current approved revision is mandatory and stale attendance pins or mismatched scope hold',()=>{
  for(const patch of [{currentVersion:2},{approvalState:'SUBMITTED'},{operation:'CANCELLATION'},{workDate:'2026-02-30'}])assert.equal(prepare({...day,...patch},captured,[raw]).state,'HOLD');
  for(const patch of [{version:3},{lineId:randomUUID()},{companyId:randomUUID()},{employmentRevisionId:randomUUID()},{allocationId:randomUUID()},{workCompanyId:randomUUID()}])assert.equal(prepare(day,captured,[{...raw,...patch}]).state,'HOLD');
});
test('tampered interval, duplicated source, inconsistent total or unexplained excess cannot enter handoff',()=>{
  for(const patch of [{actualMinutes:90},{requestedMinutes:60},{selectedIntervals:[{...pin,startMinute:1000,endMinute:1060}]},{selectedIntervals:[{...pin,startMinute:1020,endMinute:1140}],actualMinutes:120}])assert.equal(prepare(day,{...captured,...patch},[raw]).state,'HOLD');
  assert.equal(prepare(day,captured,[raw,raw]).state,'HOLD');
  const excess=prepare(day,{...captured,selectedIntervals:[{...pin,startMinute:1020,endMinute:1140}],actualMinutes:120,excessReason:'Synthetic evidence'},[raw]);
  assert.equal(excess.state,'SOURCE_ONLY');assert.equal(excess.recordedActualMinutes,120);assert.equal(excess.calculationAuthorized,false);
});
