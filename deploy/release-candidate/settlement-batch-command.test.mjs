import test from 'node:test';
import assert from 'node:assert/strict';
import {settlementBatchCommandPin as pin} from '../../apps/api/src/accounting/settlement-batch-command.ts';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const [company,actor,project,period]=[1,2,3,4].map(id);
const date='2026-12-01';
const a={paymentId:id(5),draftId:id(6),expectedVersion:0,expectedBoundaryReviewPin:'a'.repeat(64)};
const b={paymentId:id(7),draftId:id(8),expectedVersion:2,expectedBoundaryReviewPin:'b'.repeat(64)};
const run=(members=[a,b])=>pin(company,actor,project,period,date,members);
test('exact canonical replay is invariant to input order',()=>{assert.match(run(),/^[a-f0-9]{64}$/);assert.equal(run([b,a]),run());});
test('subset, mixed membership, revision, evidence and actor changes cannot replay',()=>{
 for(const members of [[a],[a,{...b,draftId:id(9)}],[a,{...b,expectedVersion:3}],[a,{...b,expectedBoundaryReviewPin:'c'.repeat(64)}]])assert.notEqual(run(members),run());
 for(const args of [[id(9),actor,project,period,date],[company,id(9),project,period,date],[company,actor,id(9),period,date],[company,actor,project,id(9),date],[company,actor,project,period,'2026-12-02']])assert.notEqual(pin(...args,[a,b]),run());
});
test('rejects ambiguous membership and invalid version/evidence',()=>{
 for(const members of [[],[a,a],[a,{...b,draftId:a.draftId}],[a,{...b,expectedVersion:-1}],[a,{...b,expectedVersion:2147483647}],[a,{...b,expectedBoundaryReviewPin:'invalid'}],[a,{...b,paymentId:'bad'}],Array.from({length:21},(_,i)=>({...a,paymentId:id(i+100),draftId:id(i+200)}))])assert.throws(()=>run(members),/BATCH_SAVE_HOLD/);
 assert.throws(()=>pin(company,actor,project,period,'2026-02-30',[a]),/BATCH_SAVE_HOLD/);
});
