import assert from 'node:assert/strict';
import test from 'node:test';
import {closeInput,daysUntil,deadlineInput,employmentDates,stageOf} from '../../dist/hr-requests/hr-deadline-contract.js';
const id='11111111-1111-4111-8111-000000000001',body={id,employeeId:id,kind:'DOCUMENT',dueOn:'2026-02-01',detail:' Work permit '};
test('reminders start 10, 7 and 3 days before the date and stay until someone acts',()=>{
 const at=due=>stageOf('2026-02-20',due);assert.deepEqual(['2026-02-19','2026-02-20','2026-02-23','2026-02-24','2026-02-27','2026-02-28','2026-03-02','2026-03-03'].map(at),['OVERDUE','THREE','THREE','SEVEN','SEVEN','TEN','TEN','LATER']);assert.equal(daysUntil('2028-02-28','2028-03-01'),2);
});
test('only dates the employment record really holds are used',()=>{
 const row=(employmentForm,startDate,endDate)=>employmentDates({employmentForm,startDate,endDate},'2026-06-01').map(d=>d.kind+' '+d.dueOn);
 assert.deepEqual(row('PROBATION','2026-03-10','2026-07-07'),['PROBATION 2026-07-07']);assert.deepEqual(row('FIXED_TERM','2025-06-01','2026-12-31'),['CONTRACT 2026-12-31','ANNUAL_LEAVE 2026-06-01']);
 assert.deepEqual(row('PROBATION','2026-03-10',null),['ANNUAL_LEAVE 2027-03-10']);assert.deepEqual(row('PERMANENT','2020-01-01','2026-06-30'),[]);
 // An end date that has passed with the record unchanged stays until someone acts.
 assert.deepEqual(row('FIXED_TERM','2025-08-01','2026-05-31'),['CONTRACT 2026-05-31']);assert.deepEqual(row('PERMANENT','2020-01-01','2026-05-31'),[]);
});
test('a recorded date needs its kind, day and what it is about; closing says what happened',()=>{
 assert.equal(deadlineInput(body).detail,'Work permit');for(const bad of [{kind:'ANNUAL_LEAVE'},{dueOn:'2026-02-30'},{detail:' '},{employeeId:'x'},{surprise:1}])assert.throws(()=>deadlineInput({...body,...bad}));
 assert.deepEqual(closeInput({state:'DONE',outcome:' Renewed '}),{state:'DONE',outcome:'Renewed'});for(const bad of [{state:'OPEN',outcome:'x'},{state:'DONE',outcome:''},{state:'DONE',outcome:'x',by:1}])assert.throws(()=>closeInput(bad));
});
