import assert from 'node:assert/strict';
import test from 'node:test';
import {parseEmploymentReveal,createEmploymentRevealGate} from './hr-employment-reveal-policy.ts';
const data={reason:'Synthetic correction',hiringApprovalReference:'SYN-REF'};
test('accepts exact audited reveal projection without retaining the envelope',()=>{
  const input={data}; const output=parseEmploymentReveal(input);
  assert.deepEqual(output,data);assert.notEqual(output,data);
});
test('rejects unknown envelopes, missing, nested and overlength fields',()=>{
  for(const value of [null,{data,extra:true},{data:{...data,salary:1}},{data:{reason:'x'}},{data:{...data,reason:{secret:'x'}}},{data:{...data,reason:' '}},{data:{...data,reason:'x'.repeat(1001)}},{data:{...data,hiringApprovalReference:'x'.repeat(201)}}]){
    assert.throws(()=>parseEmploymentReveal(value),/Invalid protected employment response/);
  }
});
test('new reveal supersedes prior operation and invalidation cannot be undone by late response',()=>{
  const gate=createEmploymentRevealGate(), a=gate.begin(), b=gate.begin();
  assert.equal(gate.accepts(a),false);assert.equal(gate.accepts(b),true);
  gate.invalidate();assert.equal(gate.accepts(b),false);
  const c=gate.begin();assert.equal(gate.accepts(c),true);assert.equal(gate.accepts(a),false);
});
test('scope replacement cannot revive a pending token on the old gate',()=>{
  const old=createEmploymentRevealGate(), pending=old.begin();old.invalidate();
  const current=createEmploymentRevealGate(), next=current.begin();
  assert.equal(old.accepts(pending),false);assert.equal(current.accepts(next),true);
});
