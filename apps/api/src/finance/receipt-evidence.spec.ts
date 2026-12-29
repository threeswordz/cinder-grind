import assert from 'node:assert/strict';
import test from 'node:test';

import { receiptCommand, receiptMissing, replayReceipt } from './receipt-evidence-contract';

const id = '11111111-1111-4111-8111-000000000001', today = '2026-12-27', files = (...kinds: string[]) => kinds.map(kind => ({ kind, documentId: id }));
const save = (change = {}) => receiptCommand('SAVE', { requestKey: id, expectedVersion: 0, method: 'TRANSFER', receiptNumber: 'R-1', receiptDate: '2026-12-01', chequeNumber: null, chequeClearedOn: null, deductions: [], evidence: files('PAYMENT_EVIDENCE', 'COMPANY_RECEIPT'), ...change }, today);
const missing = (change = {}, facts = {}) => { const { details, evidence } = save(change); return receiptMissing(details, evidence, { taxDecided: true, certificateOnFile: true, allocated: true, ...facts }); };

test('each selected item is asked for only when it applies', () => {
  assert.deepEqual(missing(), []); assert.deepEqual(missing({}, { taxDecided: false, allocated: false }), ['TAX_DECISION', 'ALLOCATION']); assert.deepEqual(missing({}, { certificateOnFile: false }), ['WHT_CERTIFICATE']);
  assert.deepEqual(missing({ evidence: [], receiptNumber: null, deductions: null, method: null }), ['METHOD', 'PAYMENT_EVIDENCE', 'COMPANY_RECEIPT', 'DEDUCTION_DECISION']);
  assert.deepEqual(missing({ method: 'CHEQUE', evidence: files('COMPANY_RECEIPT', 'CHEQUE_COPY', 'CHEQUE_CLEARANCE') }), ['CHEQUE_COPY', 'CHEQUE_CLEARANCE']);
  assert.deepEqual(missing({ method: 'CHEQUE', chequeNumber: '77', chequeClearedOn: '2026-12-02', evidence: files('COMPANY_RECEIPT', 'CHEQUE_COPY', 'CHEQUE_CLEARANCE') }), []);
  assert.deepEqual(missing({ deductions: [{ kind: 'RETENTION', amount: '5', reason: '5%' }] }), ['DEDUCTION_DETAILS']);
  assert.deepEqual(receiptMissing(null, [], { taxDecided: false, certificateOnFile: true, allocated: true }), ['METHOD', 'PAYMENT_EVIDENCE', 'COMPANY_RECEIPT', 'DEDUCTION_DECISION', 'TAX_DECISION']);
});
test('wrong or contradictory entries are refused', () => {
  assert.deepEqual(save({ deductions: [{ kind: 'OTHER', amount: '5', reason: ' Fine ' }], evidence: files('DEDUCTION_DETAILS') }).details!.deductions, [{ kind: 'OTHER', amount: '5.00', reason: 'Fine' }]);
  for (const bad of [{ method: 'CASH' }, { receiptDate: '2026-12-28' }, { chequeNumber: '77' }, { evidence: files('CHEQUE_COPY') }, { evidence: files('DEDUCTION_DETAILS') }, { evidence: files('COMPANY_RECEIPT', 'COMPANY_RECEIPT') }, { evidence: files('SLIP') }, { expectedVersion: -1 }, { extra: 1 },
    { deductions: [{ kind: 'OTHER', amount: '0', reason: 'x' }] }, { deductions: [{ kind: 'OTHER', amount: '1.001', reason: 'x' }] }, { deductions: [{ kind: 'OTHER', amount: '1', reason: ' ' }] }, { deductions: [{ kind: 'TAX', amount: '1', reason: 'x' }] }]) assert.throws(() => save(bad), JSON.stringify(bad));
  assert.throws(() => receiptCommand('REOPEN', { requestKey: id, expectedVersion: 1 }, today)); assert.equal(receiptCommand('REOPEN', { requestKey: id, expectedVersion: 1, note: 'Wrong slip' }, today).note, 'Wrong slip');
});
test('reopening keeps what was collected, and a changed history is refused', () => {
  const { details } = save(), event = (n: number, action: string, state: string, extra = {}) => ({ id: 'e' + n, action, actorUserId: 'u', occurredAt: new Date(n), newValues: { version: n, state, previousEventId: n > 1 ? 'e' + (n - 1) : null, note: null, requestKey: 'k' + n, bodyDigest: 'd', evidence: [{ kind: 'COMPANY_RECEIPT', documentId: id, fileName: 'r', checksum: 'c' }], details: JSON.parse(JSON.stringify(details)), ...extra } });
  const done = event(1, 'COMPLETE', 'COMPLETE'), again = event(2, 'REOPEN', 'OPEN', { details: null, evidence: [] }), record = replayReceipt([again, done]);
  assert.deepEqual([record.state, record.details?.receiptNumber, record.evidence.length], ['OPEN', 'R-1', 1]);
  for (const bad of [[again], [done, event(2, 'SAVE', 'OPEN')], [event(1, 'SAVE', 'OPEN', { details: null })], [event(1, 'SAVE', 'OPEN', { details: { ...details, deductions: [{}] } })]]) assert.throws(() => replayReceipt(bad), (error: any) => error.getResponse().code === 'RECEIPT_HISTORY_INVALID');
});
