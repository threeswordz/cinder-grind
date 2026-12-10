import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileMappedBankStatement as reconcile} from './bank-statement-intake.mjs';
import {reviewMappedBankCorrection as review} from './bank-mapped-correction-review.mjs';
const scope={companyCode:'SYN_COMPANY',accountCode:'SYN_BANK',currency:'THB'};
const payment={...scope,id:'P1',date:'2026-12-01',direction:'OUTBOUND',satang:'9007199254740993',reference:'SYN_PRIVATE_REF',state:'APPROVED',cancelled:false};
const header='id,date,direction,satang,reference\n';
const before={...scope,fromDate:'2026-12-01',toDate:'2026-12-02',bankCsv:header+'B1,2026-12-01,OUTBOUND,9007199254740993,\nB2,2026-12-01,OUTBOUND,100,UNMATCHED\n',payments:[payment]};
const after={...before,bankCsv:before.bankCsv.replace('9007199254740993,\n','9007199254740993,SYN_PRIVATE_REF\n')};
const input=(a=before,b=after)=>({before:a,after:b,statementPins:{before:reconcile(a).statementFingerprint,after:reconcile(b).statementFingerprint}});
test('mapped correction binds both raw CSV and normalized snapshots, preserves unresolved exact residual',()=>{const r=review(input());assert.equal(r.status,'SYNTHETIC_MAPPED_CORRECTION_EVIDENCE');assert.equal(r.statementEvidence.before.csvFingerprint,reconcile(before).csvFingerprint);assert.equal(r.statementEvidence.after.statementFingerprint,reconcile(after).statementFingerprint);assert.deepEqual(r.correction.newExactCandidates,[{bankRow:1,paymentRow:1}]);assert.equal(r.correction.remainingTotals.bank.outflowSatang,'100');assert.equal(r.closeAuthorized,false);assert.equal(r.writeCount,0);assert(!JSON.stringify(r).includes('SYN_PRIVATE_REF'));assert.match(r.evidenceFingerprint,/^[a-f0-9]{64}$/);});
test('same normalized facts but changed CSV bytes cannot reuse original statement pins',()=>{const r=input();r.after={...after,bankCsv:after.bankCsv.replaceAll('\n','\r\n')};assert.equal(reconcile(r.after).sourceFingerprint,reconcile(after).sourceFingerprint);assert.equal(review(r).status,'HOLD');const fresh=review(input(before,r.after));assert.equal(fresh.status,'SYNTHETIC_MAPPED_CORRECTION_EVIDENCE');assert.notEqual(fresh.evidenceFingerprint,review(input()).evidenceFingerprint);});
test('altered monetary facts or removed rows remain held even with freshly computed pins',()=>{for(const b of [{...after,bankCsv:after.bankCsv.replace('OUTBOUND,100,','OUTBOUND,101,')},{...after,bankCsv:after.bankCsv.split('B2,')[0]}])assert.equal(review(input(before,b)).status,'HOLD');});
test('missing, malformed, swapped pins and no newly matched row denied',()=>{const r=input();for(const v of [{...r,statementPins:{}},{...r,statementPins:{before:r.statementPins.after,after:r.statementPins.before}},{...r,extra:true},input(before,before)])assert.equal(review(v).status,'HOLD');});
test('reference-only corrections preserve the declared opening and closing balance facts',()=>{
 const balances={openingSatang:'9007199254741093',closingSatang:'0'};
 const prior={...before,statementBalances:balances};
 const revised={...after,statementBalances:{...balances}};
 const ok=review(input(prior,revised));
 assert.equal(ok.status,'SYNTHETIC_MAPPED_CORRECTION_EVIDENCE');
 assert.equal(ok.actualReconciliation,false);assert.equal(ok.closeAuthorized,false);
 const shifted={...after,statementBalances:{openingSatang:'9007199254741094',closingSatang:'1'}};
 assert.equal(reconcile(shifted).balanceControlStatus,'MATCHED');
 for(const [a,b] of [[prior,shifted],[prior,after],[before,revised]]){
  const denied=review(input(a,b));
  assert.equal(denied.status,'HOLD');
  assert.equal(denied.issues[0].code,'BANK_MAPPED_CORRECTION_BALANCES_CHANGED');
  assert.equal(denied.writeCount,0);assert.equal(denied.closeAuthorized,false);
 }
});
