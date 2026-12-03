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
 const result=await prepare([a,b],period,async row=>row===a?x:{state:'HOLD',reason:'stale',calculationAuthorized:false,exportAuthorized:false});assert.equal(result.reason,'PAYROLL_SOURCE_SET_MEMBER_HOLD');assert.equal(Object.hasOwn(result,'rows'),false);
});
test('duplicate evidence, shared source pin or mismatched member holds, never totals minutes',async()=>{
 for(const patch of [{actualEvidenceId:x.actualEvidenceId},{attendancePins:x.attendancePins},{requestRevisionId:a.requestRevisionId},{workDate:a.workDate},{period:{...period,end:'2026-12-31'}},{recordedActualMinutes:1441},{calculationAuthorized:true}])assert.equal((await prepare([a,b],period,async row=>row===a?x:{...y,...patch})).state,'HOLD');
});
