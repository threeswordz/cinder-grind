import test from 'node:test';
import assert from 'node:assert/strict';
import {compareCorrectedEvidence as compare} from './bank-correction-evidence.mjs';
const scope={companyCode:'SYN_C',accountCode:'SYN_B',currency:'THB',fromDate:'2026-12-01',toDate:'2026-12-02'};
const row=(id,reference)=>({id,reference,satang:'100',direction:'INBOUND',date:'2026-12-01'});
const before={...scope,bank:[row('B1','R1'),row('B2',null)],payments:[row('P1','R1'),row('P2','R2')]};
const after={...before,bank:[row('B2','R2'),row('B1','R1')]};
const receipt=(sourceFingerprint,matches)=>({status:'SYNTHETIC_CANDIDATE_EXCEPTIONS',sourceFingerprint,matches,bankUnresolved:[],paymentUnresolved:[],totals:{unresolvedBank:{netSatang:'0'},unresolvedPayments:{netSatang:'0'}}});
const prior=receipt('a',[{bankRow:1,paymentRow:1}]), revised=receipt('b',[{bankRow:2,paymentRow:1},{bankRow:1,paymentRow:2}]);
const pins={before:'a',after:'b'};
test('reference correction yields only new exact candidate, preserving prior match identity across reorder',()=>{
 const r=compare(before,after,prior,revised,pins);assert.equal(r.status,'SYNTHETIC_CORRECTION_EVIDENCE');assert.deepEqual(r.referenceChanges,[{side:'bank',beforeRow:2,afterRow:1}]);assert.deepEqual(r.newExactCandidates,[{bankRow:1,paymentRow:2}]);for(const f of ['actualReconciliation','postingAuthorized','closeAuthorized','productionAuthorized'])assert.equal(r[f],false);assert.equal(r.writeCount,0);assert(!JSON.stringify(r).includes('B2'));
});
test('pin and scope changes fail closed',()=>{
 assert.equal(compare(before,after,prior,revised,{...pins,after:'other'}).issues[0].code,'SOURCE_PIN_MISMATCH');assert.equal(compare(before,{...after,accountCode:'SYN_OTHER'},prior,revised,pins).issues[0].code,'SCOPE_CHANGED');
});
test('source row removal, insertion, amount change or prior match reassignment cannot count as resolution',()=>{
 assert.equal(compare(before,{...after,bank:[after.bank[0]]},prior,revised,pins).issues[0].code,'POPULATION_CHANGED');assert.equal(compare(before,{...after,bank:[{...after.bank[0],satang:'200'},after.bank[1]]},prior,revised,pins).issues[0].code,'NON_REFERENCE_CHANGE');assert.equal(compare(before,after,prior,{...revised,matches:[{bankRow:1,paymentRow:1}]},pins).issues[0].code,'PRIOR_MATCH_CHANGED');
});
test('remaining unresolved evidence survives unchanged, and invalid source is held',()=>{
 const r=compare(before,after,prior,{...revised,bankUnresolved:[{row:1,reason:'AMBIGUOUS'}]},pins);assert.deepEqual(r.remainingExceptions.bank,[{row:1,reason:'AMBIGUOUS'}]);assert.equal(compare(before,after,{status:'HOLD'},revised,pins).issues[0].code,'SOURCE_INVALID');
});
