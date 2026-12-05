import assert from 'node:assert/strict';
import test from 'node:test';
import {settleHrUploadCustody} from './hr-upload-custody.ts';
class ConfirmedRejection extends Error {}
const confirmed=error=>error instanceof ConfirmedRejection;
test('successful commit never removes its own stored attachment',async()=>{
  let removes=0; const receipt={id:'new',version:1};
  assert.equal(await settleHrUploadCustody('new',async()=>receipt,async()=>{removes++;},confirmed),receipt);
  assert.equal(removes,0);
});
test('exact replay removes only newly speculative bytes',async()=>{
  const stored=new Set(['committed','new']);
  assert.deepEqual(await settleHrUploadCustody('new',async()=>({id:'committed'}),async()=>{stored.delete('new');},confirmed),{id:'committed'});
  assert.deepEqual([...stored],['committed']);
});
test('confirmed transaction rejection cleans speculative storage',async()=>{
  let removes=0;const failure=new ConfirmedRejection('conflict');
  await assert.rejects(settleHrUploadCustody('new',async()=>{throw failure;},async()=>{removes++;},confirmed),error=>error===failure);
  assert.equal(removes,1);
});
test('unknown or lost commit acknowledgement must not delete possibly committed bytes',async()=>{
  const stored=new Set(['new']);let committed=false;
  const failure=new Error('lost acknowledgement');
  await assert.rejects(settleHrUploadCustody('new',async()=>{committed=true;throw failure;},async()=>{stored.delete('new');},confirmed),error=>error===failure);
  assert.equal(committed,true);assert.deepEqual([...stored],['new']);
});
test('cleanup failure never retries deletion or invokes a second write',async()=>{
  let removes=0,writes=0;
  await assert.rejects(settleHrUploadCustody('new',async()=>{writes++;return {id:'old'};},async()=>{removes++;throw new Error('storage unavailable');},confirmed),/storage unavailable/);
  assert.equal(removes,1);assert.equal(writes,1);
});
