import test from 'node:test';
import assert from 'node:assert/strict';
import {bindOpeningTargetPin,checkOpeningTargetPinMode} from './data-opening-balance-target-pin.mjs';
const sourcePin='a'.repeat(64),journalId='12345678-1234-1234-1234-123456789abc';
const lines=[{lineNo:1,account:{code:'CASH'},project:null,side:'DEBIT',amountSatang:9007199254740993n},{lineNo:2,account:{code:'EQUITY'},project:null,side:'CREDIT',amountSatang:9007199254740993n}];
const run=(extra={})=>bindOpeningTargetPin({mode:'fingerprint',sourcePin,journalId,lines,...extra});
test('exact journal pin is stable across projection order and retains exact satang',()=>{
 const a=run();assert.match(a.targetFingerprint,/^[a-f0-9]{64}$/);assert.equal(a.targetPinStatus,'CREATED');
 assert.deepEqual(run({lines:[...lines].reverse()}),a);
 assert.deepEqual(run({mode:'compare',targetPin:a.targetFingerprint}),{targetFingerprint:a.targetFingerprint,targetPinStatus:'MATCHED'});
});
test('source, journal identity, line splits and one-satang drift cannot reuse pin',()=>{
 const targetPin=run().targetFingerprint;
 const split=[{...lines[0],amountSatang:9007199254740992n},lines[1],{...lines[0],lineNo:3,amountSatang:1n}];
 for(const extra of [{sourcePin:'b'.repeat(64)},{journalId:'12345678-1234-1234-1234-123456789abd'},{lines:split},{lines:lines.map(x=>({...x,amountSatang:x.amountSatang-1n}))},{lines:lines.map(x=>({...x,project:{projectCode:'OTHER'}}))}])assert.equal(run({mode:'compare',targetPin,...extra}).code,'OPENING_BALANCE_TARGET_PIN_MISMATCH');
});
test('invalid inputs fail closed and legacy no-pin behavior is unchanged',()=>{
 assert.equal(checkOpeningTargetPinMode(undefined,undefined,undefined),null);assert.deepEqual(run({mode:undefined}),{});
 for(const extra of [{sourcePin:undefined},{mode:'compare'},{targetPin:'a'.repeat(64)},{mode:'unknown'}])assert.equal(run(extra).code,'OPENING_BALANCE_TARGET_PIN_INVALID');
 for(const extra of [{journalId:'invalid'},{lines:[lines[0],lines[0]]},{lines:[{...lines[0],amountSatang:1},lines[1]]},{lines:[{...lines[0],project:undefined},lines[1]]}])assert.equal(run(extra).code,'OPENING_BALANCE_TARGET_EVIDENCE_INVALID');
});
