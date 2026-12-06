import test from 'node:test';
import assert from 'node:assert/strict';
import { preparePaymentRun as prepare, paymentRunRevision as revision, paymentRunEligible as eligible, formatRunSatang } from './payment-run-preview.ts';
const row = (id, extra = {}) => ({id,companyId:'C',projectId:'P',paymentNumber:id,paymentDirection:'OUTBOUND',state:'DRAFT',amount:'90071992547409.93',currencyCode:'THB',updatedAt:'2026-12-03T00:00:00Z',approvalInstanceId:null,cancelledAt:null,...extra});
const pin = r => ({id:r.id,revision:revision(r)});
test('explicit selection preserves exact separate draft and submitted totals', () => {
  const a=row('A'), b=row('B',{state:'SUBMITTED',approvalInstanceId:'W',amount:'1.2'}), c=row('C');
  const r=prepare('P',[a,b,c],[pin(a),pin(b)]); assert.equal(r.status,'PREVIEW_ONLY'); assert.deepEqual(r.rows,[a,b]); assert.equal(r.draftCount,1); assert.equal(r.submittedCount,1); assert.equal(r.draftSatang,'9007199254740993'); assert.equal(r.submittedSatang,'120'); assert.equal(formatRunSatang(r.draftSatang),'90071992547409.93'); assert.equal(formatRunSatang('1'),'0.01');
});
test('changed amount, revision, state, approval or missing record invalidates selection', () => {
  const a=row('A'); for(const b of [row('A',{amount:'2'}),row('A',{updatedAt:'later'}),row('A',{state:'APPROVED'}),row('A',{state:'SUBMITTED',approvalInstanceId:'W'})]) assert.equal(prepare('P',[b],[pin(a)]).status,'HOLD'); assert.equal(prepare('P',[],[pin(a)]).status,'HOLD');
});
test('nonpayable directions, states, currencies, malformed amounts and approval evidence cannot enter preview', () => {
  for(const change of [{paymentDirection:'INBOUND'},{state:'APPROVED'},{state:'CANCELLED'},{state:'REJECTED'},{state:'SUBMITTED'},{approvalInstanceId:'W'},{cancelledAt:'now'},{currencyCode:'USD'},{amount:'0'},{amount:'1.001'},{amount:'1e2'},{amount:'-1'},{amount:'01'}]) { const a=row('A',change); assert.equal(eligible(a,'P'),false); assert.equal(prepare('P',[a],[pin(a)]).status,'HOLD'); }
});
test('duplicate records/selections and mixed company or project fail closed', () => {
  const a=row('A'); assert.equal(prepare('P',[a,a],[]).status,'HOLD'); assert.equal(prepare('P',[a],[pin(a),pin(a)]).status,'HOLD'); assert.equal(prepare('P',[a,row('B',{companyId:'X'})],[]).status,'HOLD'); assert.equal(prepare('P',[a,row('B',{projectId:'X'})],[]).status,'HOLD');
});
test('empty selection has zero totals and does not infer all rows', () => { const r=prepare('P',[row('A')],[]); assert.equal(r.status,'PREVIEW_ONLY'); assert.deepEqual(r.rows,[]); assert.equal(r.draftSatang,'0'); assert.equal(r.submittedSatang,'0'); });
