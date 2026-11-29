import test from 'node:test';
import assert from 'node:assert/strict';
import {closeExistingC,stopOwnedApiOnce} from './successor-runtime-continuation.mjs';
const at=n=>new Date(Date.UTC(2026,10,29,13,0,n)).toISOString();
const oldTimes=[at(0),at(10)];
const row=(running,start=at(20),finish=at(30))=>({State:{Running:running,StartedAt:start,FinishedAt:finish}});
function mock(rows,{startAttempted=true,startedAt=null}={}){
 let reads=0,stops=0;
 return {args:{oldTimes,startAttempted,startedAt,inspectVerified:async()=>{const r=rows[reads++];if(r instanceof Error)throw r;assert.ok(r);return r;},stop:async()=>{stops++;}},counts:()=>({reads,stops})};
}
test('API success stop is not repeated by finally',async()=>{const state={stopped:false};let calls=0;const stop=async()=>{calls++;};await stopOwnedApiOnce(state,stop);await stopOwnedApiOnce(state,stop);assert.equal(calls,1);assert.equal(state.stopped,true);});
test('API stop failure does not falsely mark stopped',async()=>{const state={stopped:false};await assert.rejects(stopOwnedApiOnce(state,async()=>{throw Error('STOP');}),/STOP/);assert.equal(state.stopped,false);});
test('close after attempted start and failed first inspection revalidates and stops pinned C',async()=>{const m=mock([row(true),row(false)]);assert.deepEqual(await closeExistingC(m.args),row(false).State);assert.deepEqual(m.counts(),{reads:2,stops:1});});
test('close confirmed C exactly once',async()=>{const m=mock([row(true),row(false)],{startedAt:at(20)});assert.deepEqual(await closeExistingC(m.args),row(false).State);assert.deepEqual(m.counts(),{reads:2,stops:1});});
test('failed start with unchanged stopped C needs no stop',async()=>{const old=row(false,...oldTimes),m=mock([old]);assert.deepEqual(await closeExistingC(m.args),old.State);assert.deepEqual(m.counts(),{reads:1,stops:0});});
test('attempted C already exited with new verified lifecycle needs no stop',async()=>{const m=mock([row(false)]);assert.deepEqual(await closeExistingC(m.args),row(false).State);assert.deepEqual(m.counts(),{reads:1,stops:0});});
for(const [label,rows,opts] of [
 ['unattempted running C',[row(true)],{startAttempted:false}],
 ['unattempted changed stopped C',[row(false)],{startAttempted:false}],
 ['old lifecycle running',[row(true,at(0),at(10))],{}],
 ['confirmed C restarted',[row(true,at(21))],{startedAt:at(20)}],
 ['unverified identity',[Error('CONTAINER_IDENTITY')],{}]
])test('refuse cleanup of '+label,async()=>{const m=mock(rows,opts);await assert.rejects(closeExistingC(m.args));assert.equal(m.counts().stops,0);});
test('stop requires matching post-stop lifecycle and exited state',async()=>{for(const after of [row(true),row(false,at(21)),row(false,at(20),at(19))]){const m=mock([row(true),after]);await assert.rejects(closeExistingC(m.args),/C_STOP_IDENTITY/);assert.equal(m.counts().stops,1);}});
