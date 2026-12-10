import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewSyntheticPayrollCostSelection as review} from '../../dist/hr/hr-payroll-cost-selection.js';
const flags={sourceCompletenessConfirmed:false,calculationAuthorized:false,exportAuthorized:false,postingAuthorized:false};
const scope={employeeId:'E',workDate:'2026-12-01',projectId:'P'};
const pin={lineId:'L',batchId:'B',revisionId:'R',version:1};
const employmentRevisionId='ER';
const draft=()=>({state:'SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY',period:{start:'2026-12-01',end:'2026-12-15',scheduledPayDate:'2026-12-20'},...flags,rows:[{employeeId:'E',days:[{workDate:scope.workDate,reviewReasons:[],locationSources:[{projectId:'P',submittedObservations:[{...pin,employmentRevisionId,recordedMinutes:240}],actualOvertimeObservations:[{actualEvidenceId:'OT',requestRevisionId:'OR',employmentRevisionId,recordedActualMinutes:0,attendancePins:[{...pin}]}]}]}]}]});
const selections=()=>[{...scope,kind:'ATTENDANCE',sourceId:'L',decision:'OBSERVE'},{...scope,kind:'ACTUAL_OVERTIME',sourceId:'OT',decision:'OBSERVE'}];
const run=(d=draft(),s=selections())=>review(d,s);
test('selection preserves exact source pins, separates recorded attendance and zero OT, never approves allocation',()=>{const out=run();assert.equal(out.state,'SYNTHETIC_COST_SOURCE_SELECTION_ONLY');assert.deepEqual(out.rows[0].observedAttendance,[{...pin,employmentRevisionId,recordedMinutes:240}]);assert.deepEqual(out.rows[0].observedOvertime,[{actualEvidenceId:'OT',requestRevisionId:'OR',employmentRevisionId,recordedActualMinutes:0,attendancePins:[pin]}]);for(const f of [...Object.keys(flags),'payableInputVerified','costAllocationAuthorized'])assert.equal(out[f],false);assert.deepEqual(out,run(draft(),selections().reverse()));});
test('full explicit population required; no defaults or scope substitution',()=>{for(const change of [s=>s.pop(),s=>s.push(s[0]),s=>s[0].projectId=null,s=>s[0].employeeId='OTHER',s=>s[0].workDate='2026-12-02',s=>s[0].sourceId='OTHER',s=>s[0].decision='APPROVED']){const s=selections();change(s);assert.equal(run(draft(),s),null);}});
test('unresolved observations held, not treated as zero or approved time',()=>{const d=draft(),s=selections();d.rows[0].days[0].reviewReasons=['UNSUBMITTED_ATTENDANCE_OBSERVED'];assert.equal(run(d,s),null);for(const x of s)x.decision='HOLD';const out=run(d,s);assert.equal(out.rows[0].heldAttendance[0].recordedMinutes,240);assert.equal(out.rows[0].heldOvertime[0].recordedActualMinutes,0);assert.deepEqual(out.rows[0].observedAttendance,[]);assert.deepEqual(out.rows[0].reviewReasons,['UNSUBMITTED_ATTENDANCE_OBSERVED']);});
test('actual OT selection depends on exact observed attendance lineage',()=>{const d=draft(),s=selections();s[0].decision='HOLD';assert.equal(run(d,s),null);s[1].decision='HOLD';assert.equal(run(d,s).rows[0].heldOvertime.length,1);d.rows[0].days[0].locationSources[0].actualOvertimeObservations[0].attendancePins[0].version=2;assert.equal(run(d,s),null);});
test('reject duplicated source identities and authorization changes',()=>{const d=draft();d.rows[0].days[0].locationSources[0].submittedObservations.push({...pin,employmentRevisionId,recordedMinutes:240});assert.equal(run(d),null);assert.equal(run({...draft(),calculationAuthorized:true}),null);});
test('both dispositions reject overtime pinned to another employment revision',()=>{
 for(const disposition of ['OBSERVE','HOLD']){
  const d=draft(),s=selections().map(choice=>({...choice,decision:disposition}));
  d.rows[0].days[0].locationSources[0].actualOvertimeObservations[0].employmentRevisionId='FOREIGN';
  assert.equal(run(d,s),null);
 }
});
test('cannot run outside test environment',()=>{const old=process.env.NODE_ENV;try{process.env.NODE_ENV='production';assert.equal(run(),null);}finally{process.env.NODE_ENV=old;}});
