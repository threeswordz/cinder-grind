import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesCommittedHrRequest as matches,resolveHrRequestReplay as resolve} from './hr-request-replay.ts';
const facts={requestId:'request',employeeId:'employee',kind:'LEAVE',projectId:'project',makerUserId:'actor',version:1,operation:'REQUEST',resubmittedFromRevisionId:null,leaveType:'SYNTHETIC',reason:'synthetic',workflowId:'workflow',days:[{workDate:new Date('2026-11-21'),leavePortion:'FULL_DAY',requestedOvertimeMinutes:null}]};
const conflict=()=>{throw Error('conflict');};
test('exact committed replay does not evaluate later employment eligibility or write again',async()=>{
  let newCalls=0; const receipt={id:'original',version:1};
  const result=await resolve(facts,x=>matches(x,structuredClone(facts)),()=>receipt,conflict,async()=>{newCalls++;throw Error('employment ended');});
  assert.equal(result,receipt);assert.equal(newCalls,0);
});
test('changed replay fails for every identity, workflow, version or source field',async()=>{
  for(const [key,value] of Object.entries({requestId:'other',employeeId:'other',kind:'OVERTIME',projectId:null,makerUserId:'other',version:2,operation:'CORRECTION',resubmittedFromRevisionId:'other',leaveType:'other',reason:'other',workflowId:'other',days:[]})){
    assert.equal(matches(facts,{...facts,[key]:value}),false,key);
  }
  assert.equal(matches(facts,{...facts,days:[{...facts.days[0],workDate:new Date('2026-11-22')}]}),false);
  assert.equal(matches(facts,{...facts,days:[{...facts.days[0],leavePortion:'HALF_PM'}]}),false);
  assert.equal(matches(facts,{...facts,days:[{...facts.days[0],requestedOvertimeMinutes:30}]}),false);
  await assert.rejects(resolve(facts,()=>false,()=>{throw Error('receipt called');},conflict,async()=>{throw Error('new write called');}),/conflict/);
});
test('new request still must pass current employment admission',async()=>{
  await assert.rejects(resolve(null,()=>true,()=>{throw Error('receipt called');},conflict,async()=>{throw Error('employment ended');}),/employment ended/);
  assert.deepEqual(await resolve(null,()=>false,()=>{throw Error('receipt called');},conflict,async()=>({id:'new'})),{id:'new'});
});
test('requested overtime is exact and never inferred from later attendance',()=>{
  const ot={...facts,kind:'OVERTIME',leaveType:null,days:[{workDate:new Date('2026-11-21'),leavePortion:null,requestedOvertimeMinutes:90}]};
  assert.equal(matches(ot,structuredClone(ot)),true);
  assert.equal(matches(ot,{...ot,days:[{...ot.days[0],requestedOvertimeMinutes:120}]}),false);
});
