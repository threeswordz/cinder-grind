import assert from 'node:assert/strict';
import test from 'node:test';
import {recordedEmploymentFacts as facts,bangkokCalendarDay as today} from './hr-recorded-employment.ts';
const row={id:'synthetic',version:2,startDate:'2026-12-01T00:00:00.000Z',endDate:'2026-12-15T00:00:00.000Z'},snapshot={currentVersion:2,revisions:[row]};
test('recorded start/end calendar boundaries are inclusive and independent of master access',()=>{
 for(const [day,state] of [['2026-11-30','START_NOT_REACHED'],['2026-12-01','WITHIN_RECORDED_DATES'],['2026-12-15','WITHIN_RECORDED_DATES'],['2026-12-16','END_PASSED']]){
  assert.deepEqual(facts(snapshot,day),{state,start:'2026-12-01',end:'2026-12-15',version:2});
 }
 assert.equal(facts({...snapshot,revisions:[{...row,endDate:null}]},'2027-01-01').state,'WITHIN_RECORDED_DATES');
});
test('no revision and omitted projection are distinct; stale/inconsistent snapshot fails closed',()=>{
 assert.equal(facts(null,'2026-12-01').state,'UNRECORDED');assert.equal(facts(undefined,'2026-12-01').state,'UNAVAILABLE');
 for(const value of [{...snapshot,currentVersion:3},{...snapshot,revisions:[]},{...snapshot,revisions:[row,row]},{...snapshot,revisions:[{...row,startDate:'2026-02-30'}]},{...snapshot,revisions:[{...row,endDate:'2026-11-30'}]},{...snapshot,revisions:[{...row,startDate:'2026-12-01T01:00:00Z'}]}])assert.equal(facts(value,'2026-12-01').state,'UNAVAILABLE');
 assert.equal(facts(snapshot,'2026-02-30').state,'UNAVAILABLE');
});
test('Bangkok date boundary is explicit; no Singapore/browser-timezone inference',()=>{
 assert.equal(today(new Date('2026-12-03T16:59:59.999Z')),'2026-12-03');
 assert.equal(today(new Date('2026-12-03T17:00:00.000Z')),'2026-12-04');
 assert.throws(()=>today(new Date(NaN)),/HR_RECORD_DATE_INVALID/);
});
