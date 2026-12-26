import test from 'node:test';
import assert from 'node:assert/strict';
import {bangkokYear,leaveDays,readLeaveYear} from '../hr/hr-leave-year-policy.ts';
import {reviewLeaveYear} from '../../../api/src/hr/requests/leave-entitlement.ts';
const employeeId='00000002-0000-4000-8000-000000000002',expected={employeeId,year:2026};
const respond=(over={},approved=[])=>({data:{employeeId,employeeCode:'E1',employeeName:'Synthetic',
 ...reviewLeaveYear({startDates:['2025-07-01'],endDate:null,year:2026,approved}),pendingRequests:0,approvedAdjustmentsIncluded:false,payrollEffect:false,...over}});
const day=(workDate,leaveType)=>({workDate,leaveType,portion:'FULL_DAY'});
test('the real server calculation is accepted, including early leave, excess and holds',()=>{
 assert.equal(readLeaveYear(respond(),expected).status,'REVIEW_ONLY');
 const early=readLeaveYear(respond({},[day('2026-06-30','ANNUAL'),day('2026-07-01','ANNUAL')]),expected);
 assert.equal(early.balances[0].excessHalfDays,2);
 const over=readLeaveYear(respond({},['01','02','03','04'].map(d=>day('2026-09-'+d,'PERSONAL'))),expected);
 assert.deepEqual([over.balances[1].remainingHalfDays,over.balances[1].excessNeedsUnpaidRequest],[0,true]);
 assert.equal(readLeaveYear(respond({},[day('2026-09-01','OTHER')]),expected).balances,null);
});
test('wrong employee or year, altered figures, pay effect and unknown fields are refused',()=>{
 const balances=respond().data.balances,alter=change=>respond({balances:[{...balances[0],...change},balances[1]]});
 for(const bad of [respond({employeeId:'00000003-0000-4000-8000-000000000003'}),respond({year:2025}),respond({payrollEffect:true}),
  respond({salary:1}),respond({balances:null}),respond({balances:[balances[1],balances[0]]}),respond({status:'HELD',holds:['LEAVE_DAY_CONFLICT']}),
  respond({status:'HELD',holds:[],balances:null}),alter({remainingHalfDays:99}),alter({year:2025}),alter({excessNeedsUnpaidRequest:true}),alter({halfDays:1.5})])
  assert.throws(()=>readLeaveYear(bad,expected));
});
test('half-days are shown exactly and the default year follows Bangkok',()=>{
 assert.deepEqual([0,1,5,12].map(leaveDays),['0','0.5','2.5','6']);
 assert.equal(bangkokYear(new Date('2026-12-31T16:59:59Z')),2026);
 assert.equal(bangkokYear(new Date('2026-12-31T17:00:00Z')),2027);
});
