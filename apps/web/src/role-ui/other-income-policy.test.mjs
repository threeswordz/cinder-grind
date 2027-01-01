import assert from 'node:assert/strict';
import test from 'node:test';
import { certificateMissing, emptyIncome, emptyIncomeStep, incomeActions, incomeBody, incomePapers, incomeStepBody, incomeWords, netReceived, waitsForOther } from '../finance/other-income-policy.ts';

const all = ['view', 'prepare', 'approve', 'receive'].map(name => 'finance.other_income.' + name), clerk = { id: 'c', permissions: all }, boss = { id: 'b', permissions: all };
const row = (state, extra = {}) => ({ state, preparedBy: { id: 'c' }, receivedMethod: null, withheldAmount: null, events: [], ...extra });
test('every label exists in Thai and Traditional Chinese', () => {
  for (const [locale, script] of [['th', /\p{Script=Thai}/u], ['zh-TW', /\p{Script=Han}/u]]) { assert.deepEqual(Object.keys(incomeWords[locale]).sort(), Object.keys(incomeWords.en).sort());
    for (const [key, value] of Object.entries(incomeWords[locale])) assert.match(value, script, locale + ' ' + key); }
});
test('nobody is offered a decision on their own record', () => {
  assert.deepEqual(incomeActions(row('SUBMITTED'), clerk), ['cancel']); assert.ok(waitsForOther(row('SUBMITTED'), clerk)); assert.deepEqual(incomeActions(row('SUBMITTED'), boss), ['approve', 'reject', 'cancel']); assert.ok(!waitsForOther(row('SUBMITTED'), boss));
  assert.deepEqual(incomeActions(row('APPROVED'), clerk), ['receive', 'cancel']); assert.deepEqual(incomeActions(row('RECEIVED', { receivedMethod: 'CHEQUE' }), clerk), ['papers', 'return']); assert.deepEqual(incomeActions(row('RECEIVED', { receivedMethod: 'CASH' }), clerk), ['papers']);
  for (const state of ['SUBMITTED', 'APPROVED', 'RECEIVED', 'REJECTED', 'CANCELLED']) assert.deepEqual(incomeActions(row(state), { id: 'v', permissions: all.slice(0, 1) }), []);
});
test('withheld tax is never assumed, and the money received is exact', () => {
  assert.equal(netReceived('1000', '30.5'), '969.50'); assert.equal(netReceived('9007199254740993.10', '0'), '9007199254740993.10'); for (const bad of ['', '-1', '1.001', '1000', 'x']) assert.equal(netReceived('1000', bad), null);
  const form = { ...emptyIncomeStep, method: 'TRANSFER', date: '2026-12-01', reference: ' R ', withheld: '0', files: { TRANSFER_SLIP: 's', RETURN_PROOF: 'x' } };
  assert.deepEqual(incomeStepBody('receive', 2, '100', form), { expectedVersion: 2, evidence: [{ kind: 'TRANSFER_SLIP', documentId: 's' }], method: 'TRANSFER', date: '2026-12-01', reference: 'R', withheld: '0' });
  for (const bad of [{ withheld: '' }, { withheld: '100' }, { method: '' }, { date: '' }, { reference: ' ' }, { files: {} }, { method: 'CHEQUE' }]) assert.equal(incomeStepBody('receive', 2, '100', { ...form, ...bad }), null, JSON.stringify(bad));
  assert.equal(incomeStepBody('receive', 2, '100', { ...form, method: 'CASH', reference: '', files: { COMPANY_RECEIPT: 'r' } }).reference, null);
});
test('a missing certificate is shown until it is added after the latest receipt', () => {
  const event = (action, ...kinds) => ({ action, evidence: kinds.map(kind => ({ kind })) }), received = (...events) => row('RECEIVED', { withheldAmount: '3', events });
  assert.ok(certificateMissing(received(event('RECEIVE')))); assert.ok(!certificateMissing(received(event('RECEIVE'), event('PAPERS', 'WHT_CERTIFICATE')))); assert.ok(certificateMissing(received(event('RECEIVE', 'WHT_CERTIFICATE'), event('RETURN'), event('RECEIVE')))); assert.ok(!certificateMissing(row('RECEIVED', { withheldAmount: '0' })));
});
test('a form is sent only when it is whole', () => {
  const form = { ...emptyIncome, kind: 'SCRAP', payerName: ' Buyer ', description: 'Steel', amount: '10', agreedOn: '2026-12-01', files: { AGREEMENT: 'a' } }, body = incomeBody(form); assert.deepEqual([body.payerName, body.dueOn, 'rentalFrom' in body, body.evidence.length], ['Buyer', null, false, 1]);
  for (const bad of [{ kind: '' }, { payerName: ' ' }, { amount: '0' }, { amount: '1.234' }, { agreedOn: '' }, { files: {} }, { kind: 'RENTAL' }, { kind: 'RENTAL', rentalFrom: '2026-12-02', rentalThrough: '2026-12-01' }]) assert.equal(incomeBody({ ...form, ...bad }), null, JSON.stringify(bad));
  assert.equal(incomeStepBody('papers', 4, '10', emptyIncomeStep), null); assert.equal(incomeStepBody('return', 4, '10', { ...emptyIncomeStep, reason: 'x' }), null); assert.deepEqual(incomeStepBody('approve', 2, '10', emptyIncomeStep), { expectedVersion: 2 }); assert.deepEqual(incomePapers('approve', ''), []);
});
