import assert from 'node:assert/strict';
import test from 'node:test';
import {shouldRetryXpRead,xpReadRetryDelay} from '../xp/xp-read-retry.ts';
test('known transient read conflicts permit only two bounded reload attempts',()=>{
 for(const code of ['XP_PO_RETRY','XP_ALLOCATION_RETRY','XP_ROOT_RETRY','XP_GR_RETRY','PUR10_CONCURRENT_SOURCE_CHANGE']){
  assert.equal(shouldRetryXpRead(0,409,code),true);
  assert.equal(shouldRetryXpRead(1,409,code),true);
  assert.equal(shouldRetryXpRead(2,409,code),false);
 }
 assert.deepEqual([xpReadRetryDelay(0),xpReadRetryDelay(1)],[150,350]);
});
test('authorization, stale decisions, unknown failures and invalid counters never retry',()=>{
 for(const [status,code] of [[401,'XP_PO_RETRY'],[403,'XP_PO_RETRY'],[404,'XP_PO_RETRY'],[500,'XP_PO_RETRY'],[409,'PUR10_STALE_EVENT'],[409,'RECEIPT_OVER_PO_QUANTITY'],[409,undefined]]){
  assert.equal(shouldRetryXpRead(0,status,code),false);
 }
 for(const n of [-1,0.5,NaN,Infinity])assert.equal(shouldRetryXpRead(n,409,'XP_PO_RETRY'),false);
});
