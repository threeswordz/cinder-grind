import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileSyntheticBankPayments as reconcile} from './bank-reconciliation.mjs';
import {reviewSyntheticCorrection as review} from './bank-correction-review.mjs';
const scope={companyCode:'SYN_COMPANY',accountCode:'SYN_BANK',currency:'THB'};
const row=(id,reference)=>({...scope,id,date:'2026-12-01',direction:'INBOUND',satang:'100',reference});
const before={...scope,fromDate:'2026-12-01',toDate:'2026-12-02',bank:[row('B1',null)],payments:[{...row('P1','R1'),state:'APPROVED',cancelled:false}]};
const after={...before,bank:[row('B1','R1')]};
const pins={before:reconcile(before).sourceFingerprint,after:reconcile(after).sourceFingerprint};
test('canonical matcher independently verifies corrected synthetic source, no actual reconciliation or close',()=>{
 const r=review({before,after,pins});assert.equal(r.status,'SYNTHETIC_CORRECTION_EVIDENCE');assert.deepEqual(r.newExactCandidates,[{bankRow:1,paymentRow:1}]);assert.equal(r.remainingExceptions.bank.length,0);assert.equal(r.actualReconciliation,false);assert.equal(r.closeAuthorized,false);
 assert.equal(review({before,after,pins:{...pins,after:'0'.repeat(64)}}).issues[0].code,'SOURCE_PIN_MISMATCH');
 assert.equal(review({before,after,pins,receipt:{}}).issues[0].code,'INPUT_INVALID');
});
