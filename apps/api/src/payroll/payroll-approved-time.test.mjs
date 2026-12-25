import assert from 'node:assert/strict';
import test from 'node:test';
import {approvedTime,approvedTimeDiffers} from '../../dist/payroll/payroll-approved-time.js';
const day=(date,c={})=>({date,leavePortion:null,requestedMinutes:null,actualMinutes:null,...c}),rev=(version,state,days,c={})=>({version,state,operation:'REQUEST',leaveType:null,days,...c});
const get=(kind,...revisions)=>approvedTime([{employeeId:'e',kind,revisions}],'2026-01-01','2026-01-15').get('e')??[],input=(...time)=>({time:time.map(([date,kind,minutes])=>({date,kind,minutes}))});
test('only the latest approved version inside the period counts',()=>{
 const full=[day('2026-01-05',{leavePortion:'FULL_DAY'}),day('2026-01-16',{leavePortion:'FULL_DAY'})],half=[day('2026-01-05',{leavePortion:'HALF_AM'})];
 assert.deepEqual(get('LEAVE',rev(1,'APPROVED',full)).map(x=>[x.date,x.minutes]),[['2026-01-05',480]]);assert.equal(get('LEAVE',rev(2,'APPROVED',half),rev(1,'APPROVED',full))[0].minutes,240);
 assert.equal(get('LEAVE',rev(1,'APPROVED',full),rev(2,'REJECTED',half))[0].changeWaiting,false);const waiting=get('LEAVE',rev(1,'APPROVED',full),rev(2,'SUBMITTED',half))[0];assert.deepEqual([waiting.minutes,waiting.changeWaiting],[480,true]);
 assert.deepEqual(get('LEAVE',rev(1,'SUBMITTED',full)),[]);assert.deepEqual(get('LEAVE',rev(1,'APPROVED',full),rev(2,'APPROVED',full,{operation:'CANCELLATION'})),[]);
});
test('overtime uses recorded actual time and approved days cannot be dropped silently',()=>{
 const actual=get('OVERTIME',rev(1,'APPROVED',[day('2026-01-06',{requestedMinutes:120,actualMinutes:90})])),asked=get('OVERTIME',rev(1,'APPROVED',[day('2026-01-06',{requestedMinutes:120})]));
 assert.deepEqual([actual[0].minutes,actual[0].actual,asked[0].minutes,asked[0].actual],[90,true,120,false]);
 assert.equal(approvedTimeDiffers(actual,input(['2026-01-06','OT_WORKDAY',90])),false);assert.equal(approvedTimeDiffers(actual,input(['2026-01-06','OT_WORKDAY',120])),true);assert.equal(approvedTimeDiffers(asked,input(['2026-01-06','OT_HOLIDAY',60])),false);assert.equal(approvedTimeDiffers(asked,input()),true);assert.equal(approvedTimeDiffers(asked,input(['2026-01-06','OT_WORKDAY',121])),true);
 const leave=get('LEAVE',rev(1,'APPROVED',[day('2026-01-05',{leavePortion:'FULL_DAY'})]));assert.equal(approvedTimeDiffers(leave,input(['2026-01-05','PAID_LEAVE',240],['2026-01-05','UNPAID_LEAVE',240])),false);assert.equal(approvedTimeDiffers(leave,input(['2026-01-05','ABSENT',480])),true);
});
