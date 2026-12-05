import test from 'node:test';
import assert from 'node:assert/strict';
import {createOwnedDispositionFixture} from './bank-disposition-fixture.mjs';
import {reviewSyntheticCorrection} from './bank-correction-review.mjs';
import {reconcileSyntheticBankPayments as reconcile} from './bank-reconciliation.mjs';
const scope={companyCode:'SYN_COMPANY',accountCode:'SYN_BANK',currency:'THB'};
const row=(id,reference)=>({...scope,id,date:'2026-12-01',direction:'INBOUND',satang:'100',reference});
const before={...scope,fromDate:'2026-12-01',toDate:'2026-12-02',bank:[row('B1',null),row('B2','R3')],payments:[{...row('P1','R1'),state:'APPROVED',cancelled:false}]};
const after={...before,bank:[row('B1','R1'),row('B2','R3')]};
const pins={before:reconcile(before).sourceFingerprint,after:reconcile(after).sourceFingerprint};
test('canonical correction candidate is durable but unresolved rows remain unresolved',()=>{
 const store=createOwnedDispositionFixture(reviewSyntheticCorrection);
 try{
  assert.equal(store.record('correction',{before,after,pins}).fixtureWrites,1);
  const stored=store.reopen()[0].evidence;
  assert.deepEqual(stored.newExactCandidates,[{bankRow:1,paymentRow:1}]);
  assert.deepEqual(stored.remainingExceptions.bank,[{row:2,reason:'NO_EXACT_CANDIDATE'}]);
  assert.equal(stored.remainingTotals.bank.inflowSatang,'100');
  assert.equal(stored.closeAuthorized,false);
  assert.equal(store.record('correction',{before,after,pins}).replayed,true);
  assert.throws(()=>store.record('other',{before,after,pins:{...pins,after:'0'.repeat(64)}}),/CORRECTION_EVIDENCE_REQUIRED/);
  assert.equal(store.read().length,1);
 }finally{store.close();}
});
