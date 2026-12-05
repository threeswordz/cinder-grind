import test from 'node:test';
import assert from 'node:assert/strict';
import {createOwnedDispositionFixture} from './bank-disposition-fixture.mjs';
import {reviewSyntheticCorrection} from './bank-correction-review.mjs';
import {reconcileSyntheticBankPayments as reconcile} from './bank-reconciliation.mjs';
const scope={companyCode:'SYN_COMPANY',accountCode:'SYN_BANK',currency:'THB'};
const row=(id,reference,satang)=>({...scope,id,date:'2026-12-01',direction:'OUTBOUND',satang,reference});
const before={...scope,fromDate:'2026-12-01',toDate:'2026-12-02',bank:[row('B1',null,'100'),row('B2',null,'200'),row('B3','UNMATCHED','300')],payments:[{...row('P1','R1','100'),state:'APPROVED',cancelled:false},{...row('P2','R2','200'),state:'APPROVED',cancelled:false}]};
const middle={...before,bank:[row('B1','R1','100'),before.bank[1],before.bank[2]]};
const after={...middle,bank:[middle.bank[0],row('B2','R2','200'),middle.bank[2]]};
const input=(before,after)=>({before,after,pins:{before:reconcile(before).sourceFingerprint,after:reconcile(after).sourceFingerprint}});
test('two independently recomputed reference corrections persist one chain and never clear the remaining exception',()=>{
 const db=createOwnedDispositionFixture(reviewSyntheticCorrection);
 try{
  const one=input(before,middle),two=input(middle,after);
  assert.equal(db.record('two',two).fixtureWrites,1);assert.equal(db.record('one',one).fixtureWrites,1);
  db.reopen();const history=db.chains();assert.deepEqual(history.chains,[{rootPin:one.pins.before,tipPin:two.pins.after,steps:[{operationId:'one',beforePin:one.pins.before,afterPin:one.pins.after},{operationId:'two',beforePin:two.pins.before,afterPin:two.pins.after}]}]);
  const tip=db.read().find(r=>r.operationId==='two').evidence;
  assert.deepEqual(tip.newExactCandidates,[{bankRow:2,paymentRow:2}]);assert.deepEqual(tip.remainingExceptions.bank,[{row:3,reason:'NO_EXACT_CANDIDATE'}]);assert.equal(tip.remainingTotals.bank.outflowSatang,'300');
  assert.equal(tip.actualReconciliation,false);assert.equal(tip.closeAuthorized,false);
  assert.throws(()=>db.record('reverse',input(after,middle)),/CORRECTION_EVIDENCE_REQUIRED/);
  assert.equal(db.record('two',two).fixtureWrites,0);assert.equal(db.reopen().length,2);
 }finally{db.close();}
});
