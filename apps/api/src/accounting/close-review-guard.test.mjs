import test from 'node:test';
import assert from 'node:assert/strict';
import {closeReviewPin as pin,runReviewedClose as run} from './close-review-guard.ts';
const a='a'.repeat(64),b='b'.repeat(64);
test('strict optional review input retains the legacy absent form',()=>{assert.equal(pin(undefined),undefined);assert.equal(pin(a),a);for(const v of [null,[],{},'',a.toUpperCase(),a+'0',123])assert.throws(()=>pin(v),/INVALID/);});
test('fresh exact comparison reads before the lock, returns canonical result',async()=>{const calls=[];const out=await run(a,{readFingerprint:async()=>{calls.push('read');return a;},lock:async()=>{calls.push('lock');return {locked:true};}});assert.deepEqual(out,{locked:true});assert.deepEqual(calls,['read','lock']);});
test('changed or malformed evidence, and read failures never invoke lock',async()=>{let writes=0;for(const readFingerprint of [async()=>b,async()=>'',async()=>{throw Error('read failed');}])await assert.rejects(()=>run(a,{readFingerprint,lock:async()=>{writes++;}}));assert.equal(writes,0);});
test('legacy unpinned command skips comparison and propagates lock failures',async()=>{let reads=0;const readFingerprint=async()=>{reads++;return a;};assert.equal(await run(undefined,{readFingerprint,lock:async()=>42}),42);await assert.rejects(()=>run(a,{readFingerprint,lock:async()=>{throw Error('lock failed');}}),/lock failed/);assert.equal(reads,1);});
