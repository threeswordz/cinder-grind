import assert from 'node:assert/strict';
import test from 'node:test';
import {touchXpRevisionPredecessor as touch} from './xp-po-revision-fence.ts';
const co='11111111-1111-1111-1111-111111111111',po='22222222-2222-2222-2222-222222222222';
test('exact predecessor row version changes without changing historical timestamp',async()=>{
 let calls=0;const tx={$executeRaw:async(strings,...values)=>{calls++;assert.deepEqual(values,[po,co]);const sql=strings.join('?');assert.match(sql,/SET updated_at=updated_at/);assert.match(sql,/scope_kind='CONSOLIDATED' AND cancelled_at IS NULL/);return 1;}};
 assert.equal(await touch(tx,co,po),true);assert.equal(calls,1);
});
test('missing, cancelled or anomalous affected count cannot proceed',async()=>{
 for(const count of [0,2,-1])assert.equal(await touch({$executeRaw:async()=>count},co,po),false);
 let calls=0;const tx={$executeRaw:async()=>{calls++;return 1;}};assert.equal(await touch(tx,co,'not-id'),false);assert.equal(await touch(tx,'bad',po),false);assert.equal(calls,0);
});
test('serialization failure propagates, no retry in failed transaction',async()=>{
 let calls=0;const tx={$executeRaw:async()=>{calls++;throw new Error('40001');}};await assert.rejects(touch(tx,co,po),/40001/);assert.equal(calls,1);
});
