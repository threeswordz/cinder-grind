import test from 'node:test';
import assert from 'node:assert/strict';
import {assertAttendanceReviewReadback as verify,matchesAttendanceReviewScope as scope} from './hr-attendance-readback.ts';
const line={employeeId:'E',allocationId:null,workDate:'2026-12-01',startMinute:60,endMinute:120,workType:'WORK'};
const prior={id:'B',projectId:'P',periodStart:'2026-12-01T00:00:00.000Z',version:4,state:'SUBMITTED',action:'SUBMIT',reason:null,lines:[line]};
const receipt={id:'B',version:5},changed={...line,endMinute:180,allocationId:'A'};
const current={...prior,version:5,action:'HR_CORRECT',reason:'correct',lines:[{...changed,workDate:'2026-12-01T00:00:00.000Z'}]};
test('exact correction and unchanged return accept canonical dates and unordered lines',()=>{
 assert.doesNotThrow(()=>verify(prior,receipt,current,'HR_CORRECT','correct',[changed]));
 assert.doesNotThrow(()=>verify(prior,receipt,{...current,action:'RETURN',state:'RETURNED',reason:'return',lines:prior.lines},'RETURN','return',prior.lines));
 assert.doesNotThrow(()=>verify(prior,receipt,{...current,lines:[line,changed]},'HR_CORRECT','correct',[changed,line]));
});
test('same-version wrong source, action, state, reason, scope or allocation never confirms',()=>{
 for(const delta of [{id:'OTHER'},{projectId:'OTHER'},{periodStart:'2026-12-16'},{version:6},{action:'RETURN'},{state:'RETURNED'},{reason:'other'},{lines:[line]},{lines:[{...changed,allocationId:null}]},{lines:[changed,changed]}])assert.throws(()=>verify(prior,receipt,{...current,...delta},'HR_CORRECT','correct',[changed]),/MISMATCH/);
 for(const r of [{id:'OTHER',version:5},{id:'B',version:6}])assert.throws(()=>verify(prior,r,current,'HR_CORRECT','correct',[changed]),/MISMATCH/);
 assert.throws(()=>verify(prior,receipt,null,'HR_CORRECT','correct',[changed]),/MISMATCH/);
});
test('historical readback must match selected period, project and version',()=>{
 assert.equal(scope(prior,'P','2026-12-01',4),true);
 assert.equal(scope(prior,'P','2026-12-01',3),false);
 assert.equal(scope(prior,'OTHER','2026-12-01'),false);
 assert.equal(scope(prior,'P','2026-12-16'),false);
 assert.equal(scope(null,'P','2026-12-01'),true);
 assert.equal(scope(null,'P','2026-12-01',4),false);
});
