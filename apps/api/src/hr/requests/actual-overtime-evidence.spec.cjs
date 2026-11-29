const test = require('node:test');
const assert = require('node:assert/strict');
const {prepareActualOvertime:prepare} = require('./actual-overtime-evidence.js');
const id = n => `00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
const day = {requestRevisionId:id(1),companyId:id(2),projectId:id(3),employeeId:id(4),employmentRevisionId:id(5),workDate:'2026-11-20',requestedMinutes:90};
const source = {batchId:id(6),revisionId:id(7),version:2,currentVersion:2,state:'SUBMITTED',lineId:id(8),companyId:day.companyId,projectId:day.projectId,employeeId:day.employeeId,employmentRevisionId:day.employmentRevisionId,workDate:day.workDate,startMinute:1020,endMinute:1140,allocationId:null};
const selection = {lineId:source.lineId,startMinute:1020,endMinute:1140};
test('requested and actual separate, excess reason required and evidence pinned',()=>{
  assert.throws(()=>prepare(day,[source],[selection],null),/EXCESS_REASON_REQUIRED/);
  assert.throws(()=>prepare(day,[source],[selection],'  '));
  assert.throws(()=>prepare(day,[source],[selection],'x'.repeat(1001)));
  const result=prepare(day,[source],[selection],'Approved explanation pending review');
  assert.equal(result.requestedMinutes,90);assert.equal(result.actualMinutes,120);assert.equal(result.excessMinutes,30);
  assert.equal(result.evidence[0].revisionId,source.revisionId);assert.equal(result.evidence[0].lineId,source.lineId);
  assert.equal(day.requestedMinutes,90);
});
test('zero and shorter actual remain explicit, missing evidence is not zero',()=>{
  assert.equal(prepare(day,[source],[],null).actualMinutes,0);
  assert.equal(prepare(day,[source],[{...selection,endMinute:1080}],null).actualMinutes,60);
  assert.throws(()=>prepare(day,[],[],null));
});
test('stale, returned, foreign, changed employment and allocation sources fail closed',()=>{
  for(const bad of [{currentVersion:3},{state:'RETURNED'},{companyId:id(10)},{projectId:id(10)},{employeeId:id(10)},{employmentRevisionId:id(10)},{workDate:'2026-11-21'},{allocationId:id(11)}]){
    assert.throws(()=>prepare(day,[{...source,...bad}],[selection],'reason'));
  }
});
test('overlapping, duplicate or out-of-bounds selections and sources denied',()=>{
  assert.throws(()=>prepare(day,[source],[selection,selection],'reason'));
  assert.throws(()=>prepare(day,[source],[{...selection,endMinute:1141}],'reason'));
  assert.throws(()=>prepare(day,[source],[{...selection,lineId:id(99)}],'reason'));
  assert.throws(()=>prepare(day,[source,source],[selection],'reason'));
  assert.throws(()=>prepare(day,[source,{...source,lineId:id(9)}],[selection],'reason'));
});
