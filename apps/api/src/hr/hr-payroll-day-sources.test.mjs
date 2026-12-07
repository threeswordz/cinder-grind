import assert from 'node:assert/strict';
import test from 'node:test';
import {observePayrollDaySources as observe} from './hr-payroll-day-sources.ts';
const workDate='2026-12-01';
const day=(employeeId='A',date=workDate)=>({employeeId,workDate:date});
const leave=(patch={})=>({...day(),currentRevisionObserved:true,operation:'REQUEST',approvalState:'APPROVED',leavePortion:'FULL_DAY',...patch});
test('coexisting approved leave, submitted and pending attendance and actual overtime stay separate',()=>{
 const submitted=[{...day(),recordedMinutes:120},{...day(),recordedMinutes:60}];
 const overtime=[{scope:{employeeId:'A'},rows:[{workDate,recordedActualMinutes:0},{workDate,recordedActualMinutes:30}]}];
 const [d]=observe(submitted,[day()],overtime,[leave(),leave({leavePortion:'HALF_AM'})]);
 assert.deepEqual(d,{...day(),submittedIntervals:2,recordedSubmittedMinutes:180,pendingIntervals:1,actualOvertimeSources:2,positiveActualOvertimeSources:1,currentApprovedFullDayLeave:1,currentApprovedHalfDayLeave:1,currentCancellationDays:0,otherCurrentLeaveDays:0,historicalLeaveDays:0,fullDayLeaveAndSubmittedAttendanceObserved:true,approvedLeaveAndPositiveActualOvertimeObserved:true,payableInput:'NOT_VERIFIED'});
});
test('historical approval, current cancellation and unapproved leave cannot become current approved leave',()=>{
 const [d]=observe([],[],[{scope:{employeeId:'A'},rows:[{workDate,recordedActualMinutes:0}]}],[leave({currentRevisionObserved:false}),leave({operation:'CANCELLATION'}),leave({approvalState:'SUBMITTED'}),leave({approvalState:'REJECTED'})]);
 assert.equal(d.historicalLeaveDays,1);assert.equal(d.currentCancellationDays,1);assert.equal(d.otherCurrentLeaveDays,2);assert.equal(d.currentApprovedFullDayLeave,0);assert.equal(d.actualOvertimeSources,1);assert.equal(d.positiveActualOvertimeSources,0);assert.equal(d.approvedLeaveAndPositiveActualOvertimeObserved,false);
});
test('groups by exact employee and day, deterministically, without inferring missing days or mutating inputs',()=>{
 const a=Object.freeze({...day('B'),recordedMinutes:90}),b=Object.freeze({...day('A','2026-12-02'),recordedMinutes:10});
 const rows=Object.freeze([a,b]);
 const result=observe(rows,[day('A')],[],[]);
 assert.deepEqual(result.map(r=>[r.employeeId,r.workDate,r.submittedIntervals,r.pendingIntervals]),[['A',workDate,0,1],['A','2026-12-02',1,0],['B',workDate,1,0]]);
 assert.deepEqual(observe([b,a],[day('A')],[],[]),result);
 assert.equal(rows[0],a);assert.deepEqual(observe([],[],[],[]),[]);
});
