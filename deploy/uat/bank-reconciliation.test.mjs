import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {reconcileSyntheticBankPayments as reconcile} from './bank-reconciliation.mjs';
const scope={companyCode:'SYN_COMPANY',accountCode:'SYN_BANK',currency:'THB'};
const bank=(id,overrides={})=>({...scope,id,date:'2026-12-01',direction:'INBOUND',satang:'9007199254740993',reference:'REFERENCE-A',...overrides});
const payment=(id,overrides={})=>({...bank(id),state:'APPROVED',cancelled:false,...overrides});
const fixture=(overrides={})=>({...scope,fromDate:'2026-12-01',toDate:'2026-12-02',bank:[bank('B1')],payments:[payment('P1')],...overrides});
test('exact unique candidate and above-safe-integer conservation',()=>{
 const r=reconcile(fixture());assert.equal(r.status,'SYNTHETIC_EXACT_CANDIDATES_ONLY');assert.deepEqual(r.matches,[{bankRow:1,paymentRow:1}]);assert.equal(r.totals.matched.inflowSatang,'9007199254740993');assert.equal(r.totals.matched.outflowSatang,'0');assert.equal(r.totals.unresolvedBank.netSatang,'0');assert.equal(r.actualReconciliation,false);assert.equal(r.writeCount,0);assert.equal(r.postingAuthorized,false);assert.equal(r.productionAuthorized,false);
});
test('direction/date/amount/reference mismatch remains unresolved; no fuzzy matching',()=>{
 for(const change of [{direction:'OUTBOUND'},{date:'2026-12-02'},{satang:'9007199254740994'},{reference:'reference-a'}]){const r=reconcile(fixture({payments:[payment('P1',change)]}));assert.equal(r.status,'SYNTHETIC_CANDIDATE_EXCEPTIONS');assert.equal(r.counts.exactCandidates,0);assert.equal(r.counts.bankUnresolved,1);assert.equal(r.counts.paymentUnresolved,1);}
});
test('one-to-many, many-to-one, many-to-many do not guess assignments',()=>{
 for(const [bankRows,paymentRows] of [[[bank('B1'),bank('B2')],[payment('P1')]],[[bank('B1')],[payment('P1'),payment('P2')]],[[bank('B1'),bank('B2')],[payment('P1'),payment('P2')]]]){const r=reconcile(fixture({bank:bankRows,payments:paymentRows}));assert.equal(r.counts.exactCandidates,0);assert.ok([...r.bankUnresolved,...r.paymentUnresolved].every(x=>x.reason==='AMBIGUOUS'));}
});
test('null reference never matches even when other evidence identical',()=>{
 const r=reconcile(fixture({bank:[bank('B1',{reference:null})],payments:[payment('P1',{reference:null})]}));assert.deepEqual(r.bankUnresolved,[{row:1,reason:'MISSING_REFERENCE'}]);assert.deepEqual(r.paymentUnresolved,[{row:1,reason:'MISSING_REFERENCE'}]);
});
test('excluded draft/submitted/rejected/cancelled payments cannot match',()=>{
 const r=reconcile(fixture({payments:['DRAFT','SUBMITTED','REJECTED','CANCELLED'].map((state,i)=>payment('P'+i,{state,cancelled:state==='CANCELLED'}))}));assert.equal(r.counts.approvedPayments,0);assert.equal(r.counts.excludedPayments,4);assert.equal(r.counts.bankUnresolved,1);assert.deepEqual(r.excludedPaymentRows,[1,2,3,4]);assert.equal(r.totals.payments.inflowSatang,'0');
});
test('contradictory cancellation flags and unknown states hold',()=>{
 for(const change of [{state:'CANCELLED'},{cancelled:true},{state:'UNKNOWN'}])assert.equal(reconcile(fixture({payments:[payment('P1',change)]})).issues[0].code,'PAYMENT_STATE_INVALID');
});
test('currency/account/Company isolation and real scope deny',()=>{
 for(const change of [{currency:'USD'},{companyCode:'SYN_OTHER'},{accountCode:'SYN_OTHER'}])assert.equal(reconcile(fixture({bank:[bank('B1',change)]})).issues[0].code,'SCOPE_OR_CURRENCY_MISMATCH');assert.equal(reconcile(fixture({companyCode:'REAL'})).issues[0].code,'SYNTHETIC_SCOPE_REQUIRED');
});
test('duplicate identifiers hold even if excluded or unmatched',()=>{
 assert.equal(reconcile(fixture({bank:[bank('B1'),bank('B1',{reference:'OTHER'})]})).issues[0].code,'DUPLICATE_ROW_ID');assert.equal(reconcile(fixture({payments:[payment('P1'),payment('P1',{state:'DRAFT'})]})).issues[0].code,'DUPLICATE_ROW_ID');
});
test('invalid calendar date, period and fractional/nonpositive minor units hold',()=>{
 for(const change of [{date:'2026-02-30'},{satang:'0'},{satang:'01'},{satang:'1.5'},{satang:'-1'},{satang:'1e2'},{satang:1}])assert.equal(reconcile(fixture({bank:[bank('B1',change)]})).issues[0].code,'ROW_INVALID');assert.equal(reconcile(fixture({bank:[bank('B1',{date:'2026-12-03'})]})).issues[0].code,'DATE_OUTSIDE_INTERVAL');assert.equal(reconcile(fixture({fromDate:'2026-12-03'})).issues[0].code,'SYNTHETIC_SCOPE_REQUIRED');
});
test('mixed directions and unmatched differences remain separate, no netting',()=>{
 const b=[bank('B1',{satang:'100'}),bank('B2',{direction:'OUTBOUND',satang:'200',reference:'REF-B'}),bank('B3',{satang:'50',reference:'REF-C'})];const p=[payment('P1',{satang:'100'}),payment('P2',{direction:'OUTBOUND',satang:'200',reference:'REF-B'}),payment('P3',{direction:'OUTBOUND',satang:'50',reference:'REF-D'})];const r=reconcile(fixture({bank:b,payments:p}));assert.equal(r.counts.exactCandidates,2);assert.deepEqual(r.totals.matched,{inflowSatang:'100',outflowSatang:'200',netSatang:'-100'});assert.deepEqual(r.totals.unresolvedBank,{inflowSatang:'50',outflowSatang:'0',netSatang:'50'});assert.deepEqual(r.totals.unresolvedPayments,{inflowSatang:'0',outflowSatang:'50',netSatang:'-50'});
});
test('fingerprint binds row ordering and source changes; raw reference and IDs not emitted',()=>{
 const f=fixture();const r=reconcile(f);assert.match(r.sourceFingerprint,/^[a-f0-9]{64}$/);assert.equal(reconcile(f).sourceFingerprint,r.sourceFingerprint);assert.notEqual(reconcile(fixture({bank:[bank('B1',{reference:'PRIVATE'})]})).sourceFingerprint,r.sourceFingerprint);assert(!JSON.stringify(r).includes('REFERENCE-A'));assert(!JSON.stringify(r).includes('SYN_BANK'));assert(!JSON.stringify(r).includes('P1'));assert(!JSON.stringify(r).includes('B1'));
});
test('shape/row limits/accessors fail closed',()=>{
 assert.equal(reconcile(fixture({secret:'PRIVATE'})).status,'HOLD');assert.equal(reconcile(fixture({bank:Array(10001).fill(bank('B1'))})).issues[0].code,'ROW_LIMIT_OR_SHAPE');const b=bank('B1');let called=false;Object.defineProperty(b,'reference',{get(){called=true;return 'PRIVATE';},enumerable:true});assert.equal(reconcile(fixture({bank:[b]})).status,'HOLD');assert.equal(called,false);
});
test('CLI reports 0 candidate-only, 2 exceptions, 1 invalid; never leaks malformed input',()=>{
 const script=fileURLToPath(new URL('./bank-reconciliation.mjs',import.meta.url));const run=input=>spawnSync(process.execPath,[script],{input,encoding:'utf8',timeout:10000});const good=run(JSON.stringify(fixture()));assert.equal(good.status,0);assert.equal(JSON.parse(good.stdout).status,'SYNTHETIC_EXACT_CANDIDATES_ONLY');const partial=run(JSON.stringify(fixture({payments:[]})));assert.equal(partial.status,2);assert.equal(JSON.parse(partial.stdout).counts.bankUnresolved,1);const invalid=run('{"PRIVATE":');assert.equal(invalid.status,1);assert.equal(JSON.parse(invalid.stdout).status,'HOLD');assert(!(invalid.stdout+invalid.stderr).includes('PRIVATE'));
});
