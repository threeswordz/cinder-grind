import assert from 'node:assert/strict';
import test from 'node:test';
import { papersFor, receiptBody, receiptForm, receiptWords } from '../finance/receipt-evidence-policy.ts';

test('every label exists in Thai and Traditional Chinese', () => {
  for (const [locale, script] of [['th', /\p{Script=Thai}/u], ['zh-TW', /\p{Script=Han}/u]]) { assert.deepEqual(Object.keys(receiptWords[locale]).sort(), Object.keys(receiptWords.en).sort());
    for (const [key, value] of Object.entries(receiptWords[locale])) assert.match(value, script, locale + ' ' + key); }
});
test('only the papers that apply are asked for and sent', () => {
  const form = { ...receiptForm(null, []), files: { PAYMENT_EVIDENCE: 'p', CHEQUE_COPY: 'c', DEDUCTION_DETAILS: 'd' } };
  assert.deepEqual(papersFor(form), ['PAYMENT_EVIDENCE', 'COMPANY_RECEIPT']); assert.deepEqual(receiptBody(form, 0), { expectedVersion: 0, method: null, receiptNumber: null, receiptDate: null, chequeNumber: null, chequeClearedOn: null, deductions: null, evidence: [{ kind: 'PAYMENT_EVIDENCE', documentId: 'p' }] });
  const cheque = { ...form, method: 'CHEQUE', chequeNumber: ' 77 ', deducted: 'yes', deductions: [{ kind: 'OTHER', amount: '5', reason: ' Fine ' }] };
  assert.deepEqual(papersFor(cheque), ['CHEQUE_COPY', 'CHEQUE_CLEARANCE', 'COMPANY_RECEIPT', 'DEDUCTION_DETAILS']); const body = receiptBody(cheque, 2);
  assert.deepEqual([body.chequeNumber, body.deductions, body.evidence.map(row => row.kind)], ['77', [{ kind: 'OTHER', amount: '5', reason: 'Fine' }], ['CHEQUE_COPY', 'DEDUCTION_DETAILS']]); assert.equal(receiptBody({ ...cheque, method: 'TRANSFER', deducted: 'no' }, 2).chequeNumber, null);
  for (const row of [{ amount: '0' }, { amount: '1.001' }, { reason: ' ' }]) assert.equal(receiptBody({ ...cheque, deductions: [{ ...cheque.deductions[0], ...row }] }, 2), null);
});
test('a saved receipt opens with what was kept', () => {
  const details = { method: 'CHEQUE', receiptNumber: 'R', receiptDate: '2026-12-01', chequeNumber: '7', chequeClearedOn: null, deductions: [] };
  const form = receiptForm(details, [{ kind: 'CHEQUE_COPY', documentId: 'c' }, { kind: 'COMPANY_RECEIPT', documentId: 'archived', current: false }]); assert.deepEqual([form.deducted, form.chequeClearedOn, form.files], ['no', '', { CHEQUE_COPY: 'c' }]); assert.deepEqual(receiptBody(form, 1).deductions, []);
});
