import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {prepareSelectedPayrollSources as prepare} from './hr-payroll-source-set.ts';
const period={start:'2026-12-01',end:'2026-12-15',scheduledPayDate:'2026-12-20'},a={requestRevisionId:randomUUID(),workDate:'2026-12-01'},b={requestRevisionId:randomUUID(),workDate:'2026-12-15'};
const make=(row,minutes)=>({...row,state:'SOURCE_ONLY',employmentRevisionId:randomUUID(),actualEvidenceId:randomUUID(),recordedActualMinutes:minutes,attendancePins:[{batchId:randomUUID(),revisionId:randomUUID(),version:1,lineId:randomUUID()}],period,calculationAuthorized:false,exportAuthorized:false});
const x=make(a,0),y=make(b,60),read=async row=>row.requestRevisionId===a.requestRevisionId?x:y;
test('canonical selected evidence order preserves explicit zero and no pay or completeness assertion',async()=>{
 const result=await prepare([b,a],period,read);assert.equal(result.state,'SELECTED_SOURCES_ONLY');assert.deepEqual(result.rows.map(row=>row.recordedActualMinutes),[0,60]);assert.equal(result.sourceCompletenessConfirmed,false);assert.equal(result.calculationAuthorized,false);assert.equal(result.exportAuthorized,false);assert.equal(Object.hasOwn(result,'totalPayableMinutes'),false);
});
test('invalid, duplicate, cross-period or empty selection performs no source read',async()=>{
 let calls=0;for(const selections of [[],[a,a],[{...a,workDate:'2026-12-16'}],[{...a,workDate:'2026-02-30'}]])assert.equal((await prepare(selections,period,async()=>{calls++;return x;})).state,'HOLD');assert.equal(calls,0);
});
test('held member returns no partial source set or payroll conclusion',async()=>{
 const result=await prepare([a,b],period,async row=>row.requestRevisionId===a.requestRevisionId?x:{state:'HOLD',reason:'stale',calculationAuthorized:false,exportAuthorized:false});assert.equal(result.reason,'PAYROLL_SOURCE_SET_MEMBER_HOLD');assert.equal(Object.hasOwn(result,'rows'),false);
});
test('duplicate evidence, shared source pin or mismatched member holds, never totals minutes',async()=>{
 for(const patch of [{actualEvidenceId:x.actualEvidenceId},{attendancePins:x.attendancePins},{requestRevisionId:a.requestRevisionId},{workDate:a.workDate},{period:{...period,end:'2026-12-31'}},{recordedActualMinutes:1441},{calculationAuthorized:true}])assert.equal((await prepare([a,b],period,async row=>row.requestRevisionId===a.requestRevisionId?x:{...y,...patch})).state,'HOLD');
});

test('in-flight selection and pay-period edits cannot change the original manifest',async()=>{
 const first={...a},second={...b},requestedPeriod={...period},selection=[first,second],seen=[];
 const result=await prepare(selection,requestedPeriod,async row=>{
  seen.push({...row});assert.ok(Object.isFrozen(row));
  if(row.requestRevisionId===a.requestRevisionId){
   second.requestRevisionId=randomUUID();second.workDate='2026-12-14';
   requestedPeriod.end='2026-12-31';selection.length=0;
   assert.throws(()=>{row.workDate='2026-12-09';},TypeError);
   return x;
  }
  return y;
 });
 assert.equal(result.state,'SELECTED_SOURCES_ONLY');assert.deepEqual(seen,[a,b]);assert.deepEqual(result.period,period);
 assert.deepEqual(result.rows.map(row=>row.requestRevisionId),[a.requestRevisionId,b.requestRevisionId]);
});
test('malformed selection or source response holds without publishing partial evidence',async()=>{
 let calls=0;
 for(const selections of [[null],[{...a,workDate:1}],[{...a,requestRevisionId:{toString:()=>a.requestRevisionId}}]])
  assert.equal((await prepare(selections,period,async()=>{calls++;return x;})).reason,'PAYROLL_SOURCE_SET_INVALID');
 assert.equal(calls,0);
 for(const malformed of [null,{...y,state:'UNKNOWN'},{...y,period:null},{...y,attendancePins:null},{...y,attendancePins:[null]}]){
  const result=await prepare([a,b],period,async row=>row.requestRevisionId===a.requestRevisionId?x:malformed);
  assert.equal(result.state,'HOLD');assert.equal(Object.hasOwn(result,'rows'),false);
 }
});

test('selected attendance pins preserve persisted revision identity across every member',async()=>{
 const first=x.attendancePins[0];
 const candidate=patch=>({...y,attendancePins:[{...first,lineId:randomUUID(),...patch}]});
 for(const patch of [{batchId:randomUUID()},{version:first.version+1},{revisionId:randomUUID()}]){
  const result=await prepare([a,b],period,async row=>row.requestRevisionId===a.requestRevisionId?x:candidate(patch));
  assert.equal(result.reason,'PAYROLL_SOURCE_SET_CONFLICTING_REVISION_PIN');
  assert.equal(Object.hasOwn(result,'rows'),false);
 }
 const within={...x,attendancePins:[first,{...first,lineId:randomUUID(),version:first.version+1}]};
 assert.equal((await prepare([a],period,async()=>within)).reason,'PAYROLL_SOURCE_SET_CONFLICTING_REVISION_PIN');
 for(const patch of [{},{revisionId:randomUUID(),version:first.version+1}]){
  const result=await prepare([a,b],period,async row=>row.requestRevisionId===a.requestRevisionId?x:candidate(patch));
  assert.equal(result.state,'SELECTED_SOURCES_ONLY');
  assert.equal(result.rows.length,2);
  assert.equal(result.calculationAuthorized,false);
 }
});
