import assert from 'node:assert/strict';
import test from 'node:test';
import { borrowingActions, borrowingBody, borrowingStepBody, borrowingWords, emptyBorrowing, emptyBorrowingStep, receiptActions, waitsForOther } from '../finance/company-borrowing-policy.ts';

const all = ['view', 'prepare', 'approve', 'receive'].map(name => 'finance.borrowing.' + name), clerk = { id: 'c', permissions: all }, boss = { id: 'b', permissions: all }, viewer = { id: 'v', permissions: all.slice(0, 1) };
const receipt = (state, method = 'TRANSFER') => ({ state, method, recordedBy: { id: 'c' } }), row = (state, receipts = [], remaining = '100') => ({ state, remaining, preparedBy: { id: 'c' }, receipts });
test('every label exists in Thai and Traditional Chinese', () => {
  for (const [locale, script] of [['th', /\p{Script=Thai}/u], ['zh-TW', /\p{Script=Han}/u]]) { assert.deepEqual(Object.keys(borrowingWords[locale]).sort(), Object.keys(borrowingWords.en).sort());
    for (const [key, value] of Object.entries(borrowingWords[locale])) assert.match(value, script, locale + ' ' + key); }
});
test('nobody is offered a decision on their own agreement or money', () => {
  assert.deepEqual(borrowingActions(row('SUBMITTED'), clerk), ['cancel']); assert.deepEqual(borrowingActions(row('SUBMITTED'), boss), ['approve', 'reject', 'cancel']); assert.ok(waitsForOther('SUBMITTED', { id: 'c' }, clerk) && !waitsForOther('SUBMITTED', { id: 'c' }, boss));
  assert.deepEqual(receiptActions(receipt('RECORDED'), clerk), ['withdraw']); assert.deepEqual(receiptActions(receipt('RECORDED'), boss), ['confirm', 'refuse', 'withdraw']);
  assert.deepEqual(receiptActions(receipt('CONFIRMED'), clerk), ['return']); assert.deepEqual(receiptActions(receipt('CONFIRMED', 'CASH'), clerk), []);
  for (const state of ['SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED']) assert.deepEqual(borrowingActions(row(state), viewer), []);
});
test('an agreement with money cannot be withdrawn, and a fully received one takes no more', () => {
  assert.deepEqual(borrowingActions(row('APPROVED'), clerk), ['receive', 'cancel']); assert.deepEqual(borrowingActions(row('APPROVED', [receipt('RECORDED')]), clerk), ['receive']);
  assert.deepEqual(borrowingActions(row('APPROVED', [receipt('RETURNED')]), clerk), ['receive', 'cancel']); assert.deepEqual(borrowingActions(row('APPROVED', [receipt('CONFIRMED')], '0.00'), clerk), []);
});
test('interest is always answered, and its terms are the words of the agreement', () => {
  const form = { ...emptyBorrowing, lenderKind: 'PERSON', lenderName: ' L ', agreementReference: 'A', agreedOn: '2026-12-01', purpose: 'P', principal: '10', interest: 'no', files: { AGREEMENT: 'a' } }, body = borrowingBody(form);
  assert.deepEqual([body.lenderName, body.interestBearing, body.interestTerms], ['L', false, null]); assert.equal(borrowingBody({ ...form, interest: 'yes', interestTerms: ' 5% ' }).interestTerms, '5%');
  for (const bad of [{ interest: '' }, { interest: 'yes' }, { lenderKind: '' }, { principal: '0' }, { principal: '1.234' }, { purpose: ' ' }, { files: {} }]) assert.equal(borrowingBody({ ...form, ...bad }), null, JSON.stringify(bad));
});
test('money is sent only whole and within the agreement', () => {
  const form = { ...emptyBorrowingStep, amount: '60', method: 'TRANSFER', date: '2026-12-01', reference: ' R ', files: { TRANSFER_SLIP: 's' } };
  assert.deepEqual(borrowingStepBody('receive', 2, '60', null, form), { expectedVersion: 2, evidence: [{ kind: 'TRANSFER_SLIP', documentId: 's' }], amount: '60', method: 'TRANSFER', date: '2026-12-01', reference: 'R' });
  for (const bad of [{ amount: '60.01' }, { amount: '' }, { method: '' }, { method: 'CHEQUE' }, { reference: ' ' }, { date: '' }, { files: {} }]) assert.equal(borrowingStepBody('receive', 2, '60', null, { ...form, ...bad }), null, JSON.stringify(bad));
  assert.deepEqual(borrowingStepBody('confirm', 3, '0', 'r', emptyBorrowingStep), { expectedVersion: 3, receiptId: 'r' }); assert.equal(borrowingStepBody('refuse', 3, '0', 'r', emptyBorrowingStep), null); assert.equal(borrowingStepBody('return', 3, '0', 'r', { ...emptyBorrowingStep, reason: 'x' }), null);
});
