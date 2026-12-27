import assert from 'node:assert/strict';
import test from 'node:test';
import {addDays,changeForm,datesBetween,daysFixed,newForm,requestBody,statusText} from '../hr/leave-request-policy.ts';
const day=(workDate,leavePortion='FULL_DAY')=>({workDate,leavePortion,requestedOvertimeMinutes:null}),rev=(version,operation,state,days)=>({version,operation,state,days,projectId:null,leaveType:'ANNUAL',reason:'r'});
const item=(state,approvedVersion,...revisions)=>({id:'q',kind:'LEAVE',employeeId:'e',version:revisions[0].version,state,waitingFor:'HR',approvedVersion,revisions});
test('days are listed, replaced once and sent with every required fact',()=>{
 assert.deepEqual(datesBetween('2026-02-27','2026-03-01'),['2026-02-27','2026-02-28','2026-03-01']);assert.deepEqual(datesBetween('2026-03-02','2026-03-01'),[]);assert.deepEqual(datesBetween('2026-03-02',''),['2026-03-02']);
 const form={...newForm,employeeId:'e',option:{kind:'LEAVE',projectId:null},reason:' trip ',days:[day('2026-03-02')]};
 assert.equal(requestBody(form),null);assert.equal(requestBody({...form,leaveType:'ANNUAL'}).reason,'trip');assert.equal(requestBody({...form,leaveType:'ANNUAL',days:[]}),null);
 assert.deepEqual(addDays(form,['2026-03-02','2026-03-01'],'HALF_AM',null).map(d=>[d.workDate,d.leavePortion]),[['2026-03-01','HALF_AM'],['2026-03-02','HALF_AM']]);
 const ot=requestBody({...form,option:{kind:'OVERTIME',projectId:'p'},days:addDays({...form,option:{kind:'OVERTIME'},days:[]},['2026-03-02'],'FULL_DAY',90)});assert.deepEqual([ot.leaveType,ot.days],[null,[{workDate:'2026-03-02',requestedOvertimeMinutes:90}]]);
});
test('a change starts from the approved days and the approved request stays visible',()=>{
 const one=rev(1,'REQUEST','APPROVED',[day('2026-03-02')]),two=rev(2,'CORRECTION','REJECTED',[day('2026-03-03')]),q=item('REJECTED',1,two,one);
 assert.equal(changeForm(q,'CORRECTION').days[0].workDate,'2026-03-02');assert.equal(changeForm(q,'CORRECTION').version,2);assert.match(statusText(q),/Change rejected\. The earlier approved request still applies/);
 const back=item('RETURNED',1,rev(2,'CANCELLATION','RETURNED',[day('2026-03-02')]),one);assert.equal(daysFixed(changeForm(back,'RESUBMISSION'),back),true);assert.equal(daysFixed(changeForm(q,'CORRECTION'),q),false);
 assert.equal(statusText(item('SUBMITTED',null,rev(1,'REQUEST','SUBMITTED',[]))),'Waiting for HR');
});
