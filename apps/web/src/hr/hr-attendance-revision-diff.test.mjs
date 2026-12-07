import test from 'node:test';
import assert from 'node:assert/strict';
import {attendanceRevisionDiff as diff,sameAttendanceBatch as same} from './hr-attendance-revision-diff.ts';
const a={employeeId:'E',allocationId:null,workDate:'2026-12-01',startMinute:480,endMinute:720,workType:'WORK'};
const b={...a,employeeId:'F',endMinute:780};
test('exact historical and current interval counts and raw minutes ignore ordering and canonical date format',()=>{
 assert.deepEqual(diff([a,b],[b,{...a,workDate:'2026-12-01T00:00:00.000Z'}]),{added:0,removed:0,unchanged:2,beforeMinutes:540,afterMinutes:540});
 assert.deepEqual(diff([a,b],[b,{...a,endMinute:740}]),{added:1,removed:1,unchanged:1,beforeMinutes:540,afterMinutes:560});
});
test('allocation, employee and work type changes are material even without changed raw minutes',()=>{
 for(const delta of [{allocationId:'OTHER'},{employeeId:'OTHER'},{workType:'OTHER'}])assert.deepEqual(diff([a],[{...a,...delta}]),{added:1,removed:1,unchanged:0,beforeMinutes:240,afterMinutes:240});
});
test('multiplicity and empty sets preserve exact raw source counts',()=>{
 assert.deepEqual(diff([a,a],[a]),{added:0,removed:1,unchanged:1,beforeMinutes:480,afterMinutes:240});
 assert.deepEqual(diff([],[a]),{added:1,removed:0,unchanged:0,beforeMinutes:0,afterMinutes:240});
});
test('revision comparison requires the same batch, project and period and no future historical revision',()=>{
 const current={id:'B',projectId:'P',periodStart:'2026-12-01T00:00:00.000Z',version:3};
 const older={...current,periodStart:'2026-12-01',version:2};
 assert.equal(same(older,current),true);assert.equal(same(current,current),true);
 for(const delta of [{id:'OTHER'},{projectId:'OTHER'},{periodStart:'2026-12-16'},{version:4}])assert.equal(same({...older,...delta},current),false);
});
