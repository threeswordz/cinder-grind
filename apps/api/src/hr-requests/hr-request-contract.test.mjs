import assert from 'node:assert/strict';
import test from 'node:test';
import {clashes,heldDays,routeFor,routes,submitInput,workerKind} from '../../dist/hr-requests/hr-request-contract.js';
test('the route follows the employee record',()=>{
 const code=(kind,site,...rights)=>routeFor(kind,workerKind(site,rights.map(r=>'hr.request.'+r)));
 assert.deepEqual([code('LEAVE','OFFICE'),code('LEAVE','SITE'),code('LEAVE','SITE','store'),code('LEAVE','SITE','foreman'),code('LEAVE','SITE','pm','foreman'),code('OVERTIME','SITE','pm'),code('LEAVE','OFFICE','manager','hr'),code('OVERTIME','OFFICE','manager'),code('LEAVE','OFFICE','hr'),code('OVERTIME','OFFICE','hr'),code('OVERTIME','SITE','foreman'),code('OVERTIME','OFFICE')],
  ['HR_LEAVE_OFFICE','HR_LEAVE_SITE','HR_LEAVE_SITE','HR_LEAVE_FOREMAN','HR_LEAVE_LEADER','HR_OVERTIME_LEADER','HR_LEAVE_MANAGER',null,'HR_LEAVE_HR','HR_OVERTIME_HR','HR_OVERTIME_SITE_SELF','HR_OVERTIME_OFFICE']);
 assert.deepEqual(Object.values(routes).map(r=>[r.maker,...r.checkers].join()),['STORE,FOREMAN,HR','SELF,PM,HR,BEN','SELF,HR,BEN','PM,HR,BEN','SELF,HR,BEN','SELF,HR,BEN','SELF,BEN','SELF,BEN','SELF,HR,BEN','SELF,FINANCE','SELF,PM,HR,BEN']);
 // Owner decision D19: only the Foreman's and the Storekeeper's own overtime moved.
 assert.deepEqual([code('OVERTIME','SITE'),code('OVERTIME','SITE','store'),code('OVERTIME','SITE','foreman','store'),code('OVERTIME','SITE','store','pm'),code('LEAVE','SITE','store'),code('OVERTIME','OFFICE','store')],
  ['HR_OVERTIME_SITE','HR_OVERTIME_SITE_SELF','HR_OVERTIME_SITE_SELF','HR_OVERTIME_LEADER','HR_LEAVE_SITE','HR_OVERTIME_OFFICE']);
});
test('approved and open versions hold their days; cancelled and rejected ones do not',()=>{
 const day=(d,p='FULL_DAY')=>({workDate:new Date(d),leavePortion:p,requestedOvertimeMinutes:null}),r=(version,state,days,operation='REQUEST')=>({version,state,operation,days}),a=[day('2026-03-02')],b=[day('2026-03-03','HALF_AM')];
 assert.equal(heldDays([r(1,'REJECTED',a)]).length,0);assert.equal(heldDays([r(1,'APPROVED',a),r(2,'SUBMITTED',b,'CORRECTION')]).length,2);assert.equal(heldDays([r(1,'APPROVED',a),r(2,'APPROVED',a,'CANCELLATION')]).length,0);assert.equal(heldDays([r(1,'APPROVED',a),r(2,'SUBMITTED',a,'CANCELLATION')]).length,1);
 assert.deepEqual(clashes([day('2026-03-03','HALF_PM')],b),[]);assert.deepEqual(clashes([day('2026-03-03')],b),['2026-03-03']);
});
test('malformed requests are refused',()=>{
 const id='11111111-1111-4111-8111-111111111111',ok={requestKey:id,requestId:null,expectedVersion:0,operation:'REQUEST',employeeId:id,projectId:null,kind:'LEAVE',leaveType:'SICK',reason:'x',days:[{workDate:'2026-03-02',leavePortion:'FULL_DAY'}]};
 assert.equal(submitInput(ok).requestId,id);
 for(const bad of [{leaveType:'OTHER'},{operation:'CORRECTION'},{requestId:id},{days:[]},{days:[...ok.days,...ok.days]},{kind:'OVERTIME'},{reason:' '},{actor:id}])assert.throws(()=>submitInput({...ok,...bad}),undefined,JSON.stringify(bad));
});
