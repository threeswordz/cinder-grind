import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyTaxForm, formOf, lineTotals, taxBody, taxFile, taxReportParts, taxWords, vatDifference } from '../finance/tax-record-policy.ts';

const line = { incomeType: 'Services', base: '1000', tax: '30' };
const full = kind => ({ ...emptyTaxForm, documentNumber: ' N1 ', documentDate: '2026-12-01', reportMonth: '2026-12', documentId: 'd', ...(kind.endsWith('vat') ? { base: '1000', tax: '70' } : { lines: [line], form: 'PND53' }) });

test('every tax label exists in Thai and Traditional Chinese', () => {
  for (const [locale, script] of [['th', /\p{Script=Thai}/u], ['zh-TW', /\p{Script=Han}/u]]) {
    assert.deepEqual(Object.keys(taxWords[locale]).sort(), Object.keys(taxWords.en).sort());
    for (const [key, value] of Object.entries(taxWords[locale])) assert.match(value, script, locale + ' ' + key);
  }
});
test('a paper is sent only when it is complete and matches its invoice', () => {
  for (const kind of Object.keys(taxFile)) {
    const form = full(kind), body = taxBody(kind, 'record', form, 0, '1070.00');
    assert.deepEqual([body.documentNumber, body.evidence.length, 'base' in body, 'form' in body], ['N1', 1, kind.endsWith('vat'), kind === 'wht-paid']);
    for (const field of ['documentNumber', 'documentDate', 'reportMonth']) assert.equal(taxBody(kind, 'record', { ...form, [field]: '' }, 0, '1070.00'), null, field);
    assert.equal(taxBody(kind, 'record', { ...form, documentId: '' }, 0, '1070.00') === null, taxFile[kind].required);
    assert.equal(taxBody(kind, 'correct', form, 1, '1070.00'), null); assert.equal(taxBody(kind, 'correct', { ...form, note: 'x' }, 1, '1070.00').note, 'x');
    assert.equal(taxBody(kind, 'record', { ...form, applies: false }, 0, '1070.00'), null); assert.deepEqual(taxBody(kind, 'record', { ...form, applies: false, note: 'x' }, 0, '1070.00'), { expectedVersion: 0, note: 'x', applies: false });
    assert.equal(taxBody(kind, 'remove', form, 1, '1070.00'), null); assert.deepEqual(taxBody(kind, 'remove', { ...form, note: 'x' }, 1, '1070.00'), { expectedVersion: 1, note: 'x' });
  }
  assert.equal(taxBody('input-vat', 'record', full('input-vat'), 0, '1070.01'), null);
  assert.equal(taxBody('wht-paid', 'record', { ...full('wht-paid'), form: '' }, 0, '1'), null); assert.equal(taxBody('wht-paid', 'record', { ...full('wht-paid'), lines: [line, { ...line, tax: '0' }] }, 0, '1'), null);
});
test('each part of the report follows its own permission', () => {
  assert.deepEqual([taxReportParts([]), taxReportParts(['finance.payment.view', 'finance.ap.view']), taxReportParts(['finance.payment.view', 'finance.client_invoice.view', 'finance.supplier_invoice.view'])], [[], ['withholding'], ['input-vat', 'output-vat', 'withholding']]);
});
test('money is added in satang and a correction starts from the saved figures', () => {
  assert.equal(vatDifference({ ...full('input-vat'), base: '0.1', tax: '0.2', untaxed: '0' }, '0.30'), null); assert.equal(vatDifference(full('input-vat'), '1071.00'), '1.00'); assert.equal(vatDifference(full('input-vat'), '1069.5'), '-0.50'); assert.equal(vatDifference({ ...full('input-vat'), base: '' }, '1'), null);
  assert.deepEqual(lineTotals([line, { incomeType: '', base: '0.1', tax: 'x' }]), { base: '1000.10', tax: '30.00' });
  const saved = { applies: true, documentNumber: 'N1', documentDate: '2026-12-01', reportMonth: '2026-12', base: '1000.00', tax: '70.00', untaxed: '0.00', form: null, lines: [] }, form = formOf(saved, 'd');
  assert.deepEqual([form.base, form.lines.length, form.documentId, taxBody('input-vat', 'correct', { ...form, note: 'x' }, 1, '1070.00').tax], ['1000.00', 1, 'd', '70.00']);
});
