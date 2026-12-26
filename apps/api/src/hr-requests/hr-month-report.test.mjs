import assert from 'node:assert/strict';
import test from 'node:test';
import {monthDates,monthReport} from '../../dist/hr-requests/hr-month-report.js';
const person=(id,place,employmentForm='PERMANENT')=>({id,employeeCode:id,employeeName:id,employmentForm,siteKind:'SITE',place}),line=(employeeId,workDate,startMinute,endMinute)=>({employeeId,workDate,startMinute,endMinute});
test('hours count once when two sheets overlap, and overtime without actual time is marked',()=>{
 const item=(c)=>({date:'2026-01-05',kind:'LEAVE',leaveType:'SICK',minutes:240,actual:true,changeWaiting:false,...c}),approved=new Map([['A',[item(),item({date:'2026-01-06',minutes:480}),item({kind:'OVERTIME',leaveType:null,minutes:90,actual:false})]]]);
 const {rows,headcount}=monthReport([person('A','P1'),person('B',null,'PROBATION'),person('C','P1')],[line('A','2026-01-05',480,960),line('A','2026-01-05',900,1020),line('A','2026-01-07',480,540)],approved,true);
 assert.deepEqual([rows[0].days,rows[0].minutes,rows[0].overtimeMinutes,rows[0].overtimeEstimated,rows[0].leave],[2,600,90,true,{SICK:1.5}]);assert.deepEqual([rows[1].days,rows[1].minutes,rows[1].overtimeEstimated,rows[1].leave],[0,0,false,{}]);
 assert.deepEqual(headcount,[{place:null,employmentForm:'PROBATION',count:1},{place:'P1',employmentForm:'PERMANENT',count:2}]);
 assert.equal(monthReport([person('A','P1')],[],approved,false).rows[0].leave,null);
});
test('a month ends on its own last day',()=>{assert.deepEqual(monthDates('2028-02'),{start:'2028-02-01',half:'2028-02-16',end:'2028-02-29'});});
