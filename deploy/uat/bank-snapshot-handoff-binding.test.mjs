import test from 'node:test';
import assert from 'node:assert/strict';
import {bindSnapshotHandoff as bind} from './bank-snapshot-handoff-binding.mjs';
const pin='a'.repeat(64), source='b'.repeat(64), statement='c'.repeat(64);
const snap={status:'SYNTHETIC_CANDIDATE_EXCEPTIONS',snapshotFingerprint:pin,sourceFingerprint:source,statementFingerprint:statement,pinStatus:'MATCHED'};
const envelope={synthetic:true}, review={sourceFingerprint:source,referrals:[]};
const prepared={status:'REFERRAL_INCOMPLETE',sourceFingerprint:source,pendingCount:2};
test('pin is mandatory and stale/unmatched snapshot never enters referral preparation',()=>{
 let calls=0; const prepare=()=>{calls++;return prepared;};
 for(const invalid of [undefined,'bad','d'.repeat(64)])assert.equal(bind(snap,invalid,envelope,review,prepare).status,'HOLD');
 assert.equal(bind({...snap,pinStatus:'CREATED'},pin,envelope,review,prepare).status,'HOLD');assert.equal(calls,0);
});
test('fresh pinned snapshot passes canonical inputs, preserves unresolved count and never authorizes close',()=>{
 const result=bind(snap,pin,envelope,review,(e,r)=>{assert.equal(e,envelope);assert.equal(r,review);return prepared;});
 assert.equal(result.status,'REFERRAL_INCOMPLETE');assert.equal(result.pendingCount,2);assert.equal(result.snapshotFingerprint,pin);assert.equal(result.statementFingerprint,statement);assert.equal(result.pinStatus,'MATCHED');
 for(const flag of ['accountAssignmentVerified','statementCompletenessVerified','actualReconciliation','postingAuthorized','closeAuthorized','productionAuthorized'])assert.equal(result[flag],false);assert.equal(result.writeCount,0);
});
test('referral hold and inconsistent source cannot be mistaken for a prepared handoff',()=>{
 assert.equal(bind(snap,pin,envelope,review,()=>({status:'HOLD',issues:[{code:'STALE_SOURCE'}]})).issues[0].code,'STALE_SOURCE');
 assert.equal(bind(snap,pin,envelope,review,()=>({...prepared,sourceFingerprint:'d'.repeat(64)})).issues[0].code,'BANK_HANDOFF_SOURCE_MISMATCH');
 const hold={status:'HOLD',issues:[{code:'DISPOSABLE_DATABASE_REQUIRED'}]};assert.deepEqual(bind(hold,pin,envelope,review,()=>{throw Error('must not execute');}),{...hold,closeAuthorized:false});
});
