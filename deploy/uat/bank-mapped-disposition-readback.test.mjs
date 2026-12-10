import test from 'node:test';
import assert from 'node:assert/strict';
import {createOwnedDispositionFixture} from './bank-disposition-fixture.mjs';
import {reviewMappedBankCorrection as review} from './bank-mapped-correction-review.mjs';
import {reconcileMappedBankStatement as reconcile} from './bank-statement-intake.mjs';
import {verifyMappedDispositionReadback as verify} from './bank-disposition-readback.mjs';
const scope={companyCode:'SYN_COMPANY',accountCode:'SYN_BANK',currency:'THB'};
const payment=(id,reference,satang)=>({...scope,id,date:'2026-12-01',direction:'OUTBOUND',satang,reference,state:'APPROVED',cancelled:false});
const first={...scope,fromDate:'2026-12-01',toDate:'2026-12-02',bankCsv:'id,date,direction,satang,reference\nB1,2026-12-01,OUTBOUND,100,\nB2,2026-12-01,OUTBOUND,200,\nB3,2026-12-01,OUTBOUND,300,PRIVATE_SYN_REF\n',payments:[payment('P1','R1','100'),payment('P2','R2','200')],statementBalances:{openingSatang:'600',closingSatang:'0'}};
const middle={...first,bankCsv:first.bankCsv.replace('100,\n','100,R1\n')};
const last={...middle,bankCsv:middle.bankCsv.replace('200,\n','200,R2\n')};
const input=(before,after)=>({before,after,statementPins:{before:reconcile(before).statementFingerprint,after:reconcile(after).statementFingerprint}});
const inputs=[{operationId:'one',input:input(first,middle)},{operationId:'two',input:input(middle,last)}];
const using=fn=>{const db=createOwnedDispositionFixture(review,'mapped');try{return fn(db);}finally{db.close();}};
test('mapped correction receipts persist an exact two-step chain and independently rederive only tip residual',()=>using(db=>{
 for(const r of [...inputs].reverse())assert.equal(db.record(r.operationId,r.input).fixtureWrites,1);
 const stored=db.reopen(),result=verify(inputs,stored);
 assert.equal(result.status,'SYNTHETIC_MAPPED_DISPOSITION_READBACK_VERIFIED');
 assert.equal(result.receiptCount,2);assert.equal(result.chains.length,1);
 assert.deepEqual(result.chains[0],{rootPin:inputs[0].input.statementPins.before,tipPin:inputs[1].input.statementPins.after,stepCount:2,remainingBankCount:1,remainingPaymentCount:0,remainingTotals:review(inputs[1].input).correction.remainingTotals});
 assert.equal(result.chains[0].remainingTotals.bank.outflowSatang,'300');
 assert.deepEqual(verify([...inputs].reverse(),[...stored].reverse()),result);
 assert.equal(db.record('one',inputs[0].input).fixtureWrites,0);
 assert.equal(db.read().length,2);assert.equal(result.actualReconciliation,false);assert.equal(result.closeAuthorized,false);assert.equal(result.postingAuthorized,false);assert(!JSON.stringify(result).includes('PRIVATE_SYN_REF'));
}));
test('normalized alias with changed CSV bytes cannot split exact statement chain; transaction rolls back',()=>using(db=>{
 db.record('one',inputs[0].input);
 const alias={...middle,bankCsv:middle.bankCsv.replaceAll('\n','\r\n')};
 assert.equal(reconcile(alias).sourceFingerprint,reconcile(middle).sourceFingerprint);assert.notEqual(reconcile(alias).statementFingerprint,reconcile(middle).statementFingerprint);
 assert.equal(review(input(alias,last)).status,'SYNTHETIC_MAPPED_CORRECTION_EVIDENCE');
 assert.throws(()=>db.record('two',input(alias,last)),/CHAIN_INVALID/);
 assert.equal(db.reopen().length,1);assert.equal(db.record('two',inputs[1].input).fixtureWrites,1);
}));
test('shifted balances, fork, changed replay and tampered persisted evidence denied',()=>using(db=>{
 db.record('one',inputs[0].input);const stored=db.read();
 const shifted={...middle,statementBalances:{openingSatang:'601',closingSatang:'1'}};
 assert.throws(()=>db.record('shift',input(first,shifted)),/EVIDENCE_REQUIRED/);
 assert.throws(()=>db.record('fork',input(first,last)),/ALREADY_RECORDED/);
 assert.throws(()=>db.record('one',input(first,last)),/REPLAY_CONFLICT/);
 for(const change of [e=>e.evidenceFingerprint='0'.repeat(64),e=>e.statementEvidence.after.csvFingerprint='0'.repeat(64),e=>e.correction.remainingTotals.bank.outflowSatang='0',e=>e.correction.closeAuthorized=true]){
  const tampered=structuredClone(stored);change(tampered[0].evidence);assert.throws(()=>verify([inputs[0]],tampered),/INVALID/);
 }
 assert.deepEqual(db.reopen(),stored);
}));
test('legacy normalized fixture does not accept mapped evidence',()=>{const db=createOwnedDispositionFixture(review);try{assert.throws(()=>db.record('one',inputs[0].input),/EVIDENCE_REQUIRED/);}finally{db.close();}});
