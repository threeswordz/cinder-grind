import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileCalendarSources as reconcile} from './hr-payroll-calendar-sources.ts';
const date='2026-12-01',day=(projectId,kind='WORK_DAY',d=date)=>({projectId,kind,date:d,revisionId:'R'});
const line=(sourceProjectId,employeeId='E')=>({sourceProjectId,employeeId,workDate:date,recordedMinutes:120});
const pending=(projectId,employeeId='E')=>({projectId,employeeId,workDate:date});
const ot=(projectId,minutes)=>({scope:{projectId,employeeId:'E'},rows:[{workDate:date,recordedActualMinutes:minutes}]});
const leave=(projectId,patch={})=>({...pending(projectId),currentRevisionObserved:true,operation:'REQUEST',approvalState:'APPROVED',...patch});
test('same employee and day at distinct locations retain explicit rest and holiday calendar facts',()=>{
 const roster=[day(null,'WEEKLY_REST'),day('P','HOLIDAY'),day('P','WORK_DAY','2026-12-02')];
 const rows=[line(null),line('P')],waiting=[pending('P','F')],overtime=[ot('P',30),ot(null,0)],leaves=[leave('P'),leave('P',{currentRevisionObserved:false}),leave(null,{operation:'CANCELLATION'})];
 const result=reconcile(roster,rows,waiting,overtime,leaves);
 assert.equal(result.length,2);const office=result.find(r=>r.projectId===null),site=result.find(r=>r.projectId==='P');
 assert.deepEqual(office,{projectId:null,date,calendarKind:'WEEKLY_REST',calendarRevisionId:'R',observedWorkerCount:1,submittedIntervals:1,rawSubmittedMinutes:120,pendingIntervals:0,actualOvertimeSources:1,positiveActualOvertimeSources:0,approvedLeaveSources:0,otherLeaveSources:1,payableInput:'NOT_VERIFIED'});
 assert.deepEqual(site,{projectId:'P',date,calendarKind:'HOLIDAY',calendarRevisionId:'R',observedWorkerCount:2,submittedIntervals:1,rawSubmittedMinutes:120,pendingIntervals:1,actualOvertimeSources:1,positiveActualOvertimeSources:1,approvedLeaveSources:1,otherLeaveSources:1,payableInput:'NOT_VERIFIED'});
 assert.deepEqual(reconcile([...roster].reverse(),[...rows].reverse(),waiting,[...overtime].reverse(),[...leaves].reverse()),result);
});
test('unmatched location/day, duplicate calendar row, invalid minutes and unknown calendar kind hold',()=>{
 const roster=[day('P')];
 assert.equal(reconcile(roster,[line(null)],[],[],[]),null);
 assert.equal(reconcile(roster,[],[pending(null)],[],[]),null);
 assert.equal(reconcile(roster,[],[],[ot(null,0)],[]),null);
 assert.equal(reconcile(roster,[],[],[],[leave(null)]),null);
 assert.equal(reconcile([...roster,...roster],[],[],[],[]),null);
 assert.equal(reconcile(roster,[{...line('P'),recordedMinutes:1441}],[],[],[]),null);
 assert.equal(reconcile(roster,[],[],[ot('P',-1)],[]),null);
 assert.equal(reconcile([day('P','UNKNOWN')],[],[],[],[]),null);
 assert.deepEqual(reconcile(roster,[],[],[],[]),[]);
});
