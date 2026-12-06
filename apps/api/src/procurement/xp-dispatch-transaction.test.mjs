import assert from 'node:assert/strict';
import test from 'node:test';
import {runXpDispatchOnce as once} from '../../dist/procurement/xp-dispatch-transaction.js';
class Known extends Error{constructor(code,sql){super('synthetic db error');this.code=code;this.meta={code:sql};}}
const known=e=>e instanceof Known?e:undefined;
const retry=()=>Object.assign(Error('XP_PO_RETRY'),{status:409});
test('successful command and exact result pass through once',async()=>{
 const result={id:'receipt'};let calls=0;assert.equal(await once(async()=>{calls++;return result;},known,retry),result);assert.equal(calls,1);
});
test('confirmed serialization, deadlock and lock-not-available abort map to fresh-request conflict without replay',async()=>{
 for(const error of [new Known('P2034'),...['40001','40P01','55P03'].map(s=>new Known('P2010',s))]){
  let calls=0;await assert.rejects(once(async()=>{calls++;throw error;},known,retry),{message:'XP_PO_RETRY',status:409});assert.equal(calls,1);
 }
});
test('unknown outcomes, duplicate keys and unrelated SQL errors preserve the original error without retry',async()=>{
 for(const error of [new Known('P2002'),new Known('P2010','42501'),new Known('P2010','57014'),new Known('P2028'),new Known('P1017'),Error('network disconnected')]){
  let calls=0;await assert.rejects(once(async()=>{calls++;throw error;},known,retry),e=>e===error);assert.equal(calls,1);
 }
});
test('an untrusted lookalike or an existing domain denial is never translated into retry',async()=>{
 for(const error of [Object.assign(Error('lookalike'),{code:'P2034'}),Object.assign(Error('domain denied'),{status:403})]){
  await assert.rejects(once(async()=>{throw error;},known,retry),e=>e===error);
 }
});
