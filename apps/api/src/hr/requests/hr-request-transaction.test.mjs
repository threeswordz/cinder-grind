import assert from 'node:assert/strict';
import test from 'node:test';
import {isHrRequestRollback as rollback,runHrRequestTransaction as run} from './hr-request-transaction.ts';
class DbRollback extends Error{constructor(code,sqlState){super(code);this.code=code;this.sqlState=sqlState;}}
const classify=e=>e instanceof DbRollback?{code:e.code,sqlState:e.sqlState}:null;
const exhausted=()=>{throw Error('HR_REQUEST_CONFLICT');};
test('confirmed database rollback codes only',()=>{
  for(const e of [{code:'P2034'},{code:'P2002'},{code:'P2010',sqlState:'40001'},{code:'P2010',sqlState:'40P01'}])assert.equal(rollback(e),true);
  for(const e of [{code:'P1001'},{code:'P2028'},{code:'P2010',sqlState:'42501'},{code:'P2010',sqlState:'08006'}])assert.equal(rollback(e),false);
});
test('concurrent immutable receipt recovery reopens a fresh authority and workflow read',async()=>{
  let attempts=0,authorityReads=0,writes=0;const receipt={revisionId:'original',version:1};
  const result=await run(async()=>{attempts++;authorityReads++;if(attempts===1){writes++;throw new DbRollback('P2002');}return receipt;},classify,exhausted);
  assert.equal(result,receipt);assert.equal(attempts,2);assert.equal(authorityReads,2);assert.equal(writes,1);
});
test('fresh denial on retry propagates without another write or further retry',async()=>{
  let attempts=0;const denial=Error('revoked');
  await assert.rejects(run(async()=>{if(++attempts===1)throw new DbRollback('P2034');throw denial;},classify,exhausted),e=>e===denial);
  assert.equal(attempts,2);
});
test('ambiguous connection or commit failure is never automatically retried',async()=>{
  for(const failure of [new DbRollback('P2028'),new DbRollback('P2010','08006'),Object.assign(Error('untrusted classification'),{code:'P2034'}),Error('lost acknowledgement')]){
    let attempts=0;await assert.rejects(run(async()=>{attempts++;throw failure;},classify,exhausted),e=>e===failure);assert.equal(attempts,1);
  }
});
test('repeated serialization conflict is bounded and fails closed',async()=>{
  let attempts=0;await assert.rejects(run(async()=>{attempts++;throw new DbRollback('P2034');},classify,exhausted),/HR_REQUEST_CONFLICT/);assert.equal(attempts,4);
});
