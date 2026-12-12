import test from 'node:test';
import assert from 'node:assert/strict';
import {verifySyntheticPayrollCostLineage as verify,verifySyntheticPayrollCostDispositions as verifyDispositions} from '../../dist/hr/hr-payroll-cost-lineage.js';
const fixture=()=>{
 const period={start:'2026-12-01',end:'2026-12-15',scheduledPayDate:'2026-12-20'},a={lineId:'A',batchId:'B',revisionId:'R',version:1,employmentRevisionId:'ER',recordedMinutes:120},o={actualEvidenceId:'O',requestRevisionId:'OR',employmentRevisionId:'ER',recordedActualMinutes:0,attendancePins:[{lineId:'A',batchId:'B',revisionId:'R',version:1}]};
 const location={projectId:null,submittedLineIds:['A'],submittedObservations:[a],recordedSubmittedMinutes:120,actualEvidenceIds:['O'],actualOvertimeObservations:[o],recordedActualOvertimeMinutes:0};
 return [{state:'SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY',period,rows:[{employeeId:'E',days:[{workDate:period.start,locationSources:[location]}]}]},{state:'SYNTHETIC_COST_SOURCE_SELECTION_ONLY',period:{...period},costAllocationAuthorized:false,rows:[{employeeId:'E',workDate:period.start,projectId:null,observedAttendance:[structuredClone(a)],heldAttendance:[],observedOvertime:[structuredClone(o)],heldOvertime:[]}]}];
};
test('exact canonical lineage conserved in both partitions including recorded zero OT',()=>{const [d,s]=fixture();assert.equal(verify(d,s),true);s.rows[0].heldAttendance.push(s.rows[0].observedAttendance.pop());s.rows[0].heldOvertime.push(s.rows[0].observedOvertime.pop());assert.equal(verify(d,s),true);});
test('same-minute replacement and revision or predecessor substitution denied',()=>{for(const change of [r=>r.observedAttendance[0].lineId='X',r=>r.observedAttendance[0].version++,r=>r.observedAttendance[0].batchId='X',r=>r.observedAttendance[0].employmentRevisionId='X',r=>r.observedOvertime[0].employmentRevisionId='X',r=>r.observedOvertime[0].requestRevisionId='X',r=>r.observedOvertime[0].attendancePins[0].revisionId='X']){const [d,s]=fixture();change(s.rows[0]);assert.equal(verify(d,s),false);}});
test('contradictory canonical identity or minute ledger denied',()=>{for(const change of [l=>l.submittedLineIds=['X'],l=>l.actualEvidenceIds=[],l=>l.recordedSubmittedMinutes++,l=>l.recordedActualOvertimeMinutes++]){const [d,s]=fixture();change(d.rows[0].days[0].locationSources[0]);assert.equal(verify(d,s),false);}});
test('duplicate, absent or moved scope and extra observations denied',()=>{for(const change of [s=>s.rows.push(s.rows[0]),s=>s.rows.pop(),s=>s.rows[0].projectId='P',s=>s.rows[0].heldAttendance.push(s.rows[0].observedAttendance[0]),s=>s.rows[0].observedOvertime.pop(),s=>s.period.end='2026-12-16',s=>s.costAllocationAuthorized=true]){const [d,s]=fixture();change(s);assert.equal(verify(d,s),false);}});

const dispositionFixture=()=>{
 const [d,s]=fixture();
 Object.assign(d,{sourceCompletenessConfirmed:false,calculationAuthorized:false,exportAuthorized:false,postingAuthorized:false});
 Object.assign(s,{sourceCompletenessConfirmed:false,payableInputVerified:false,calculationAuthorized:false,exportAuthorized:false,postingAuthorized:false});
 d.rows[0].days[0].reviewReasons=[];s.rows[0].reviewReasons=[];
 const scope={employeeId:'E',workDate:d.period.start,projectId:null};
 const choices=[{...scope,kind:'ATTENDANCE',sourceId:'A',decision:'OBSERVE'},{...scope,kind:'ACTUAL_OVERTIME',sourceId:'O',decision:'OBSERVE'}];
 return {d,s,choices};
};
test('independent verifier rejects partition substitution even when union lineage and minutes are unchanged',()=>{
 const {d,s,choices}=dispositionFixture();assert.equal(verifyDispositions(d,s,choices),true);
 const r=s.rows[0];r.heldAttendance.push(r.observedAttendance.pop());r.heldOvertime.push(r.observedOvertime.pop());
 assert.equal(verify(d,s),true);assert.equal(verifyDispositions(d,s,choices),false);
 assert.equal(verifyDispositions(d,s,choices.map(c=>({...c,decision:'HOLD'}))),true);
});
test('held attendance predecessor blocks observed OT even with matching explicit choices',()=>{
 const {d,s,choices}=dispositionFixture();s.rows[0].heldAttendance.push(s.rows[0].observedAttendance.pop());choices[0].decision='HOLD';
 assert.equal(verify(d,s),true);assert.equal(verifyDispositions(d,s,choices),false);
});
test('review reasons are independently pinned and unresolved sources cannot be observed',()=>{
 const {d,s,choices}=dispositionFixture();d.rows[0].days[0].reviewReasons=['OVERLAPPING_SUBMITTED_ATTENDANCE_INTERVALS_OBSERVED'];
 assert.equal(verifyDispositions(d,s,choices),false);s.rows[0].reviewReasons=[...d.rows[0].days[0].reviewReasons];assert.equal(verifyDispositions(d,s,choices),false);
 s.rows[0].heldAttendance.push(s.rows[0].observedAttendance.pop());s.rows[0].heldOvertime.push(s.rows[0].observedOvertime.pop());
 assert.equal(verifyDispositions(d,s,choices.map(c=>({...c,decision:'HOLD'}))),true);
});
test('unknown, omitted, repeated or foreign choices and authority flags deny',()=>{
 for(const mutate of [c=>c.pop(),c=>c.push(c[0]),c=>c[0].projectId='P',c=>c[0].decision='APPROVED',c=>c[0].sourceId='X']){
  const {d,s,choices}=dispositionFixture();mutate(choices);assert.equal(verifyDispositions(d,s,choices),false);
 }
 const {d,s,choices}=dispositionFixture();assert.equal(verifyDispositions(d,s,[...choices].reverse()),true);
 s.payableInputVerified=true;assert.equal(verifyDispositions(d,s,choices),false);s.payableInputVerified=false;
 const before=process.env.NODE_ENV;try{process.env.NODE_ENV='production';assert.equal(verifyDispositions(d,s,choices),false);}finally{if(before===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=before;}
});
