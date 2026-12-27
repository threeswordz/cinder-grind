import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { stockBalanceLabels, stockCountLabels } from '../inventory/stock-screen-labels.ts';

const flat = labels => Object.entries(labels).flatMap(([key, value]) =>
  typeof value === 'string' ? [[key, value]] :
    typeof value === 'object' ? Object.entries(value).map(([k, v]) => [key + '.' + k, v]) : []);

test('stock screens have complete Thai and Traditional Chinese text', () => {
  for (const labels of [stockBalanceLabels, stockCountLabels]) {
    const keys = flat(labels.en).map(([key]) => key);
    for (const [locale, script] of [['th', /\p{Script=Thai}/u], ['zh-TW', /\p{Script=Han}/u]]) {
      assert.deepEqual(flat(labels[locale]).map(([key]) => key), keys);
      for (const [key, value] of flat(labels[locale])) assert.match(value, script, locale + ' ' + key);
    }
  }
});

test('count review shows every figure and the evidence in each language', () => {
  const figures = { ledger: '11.0001', reserved: '12.0002', physical: '13.0003', variance: '14.0004', evidence: 'REF-15' };
  for (const labels of Object.values(stockCountLabels))
    for (const value of Object.values(figures)) assert.ok(labels.summary(figures).includes(value));
  assert.equal(stockCountLabels.en.summary(figures),
    'Ledger 11.0001; reserved 12.0002; physical 13.0003; variance 14.0004. Evidence: REF-15.');
});

test('stock screens have no hard-coded interface text', () => {
  for (const file of ['StockBalancePanel', 'StockCountsPanel']) {
    const source = readFileSync(new URL('../inventory/' + file + '.tsx', import.meta.url), 'utf8');
    const jsx = source.slice(source.indexOf('  return (\n    <Stack'));
    assert.doesNotMatch(jsx, /(?:label|helperText|placeholder|aria-label)="/);
    assert.doesNotMatch(jsx, />[A-Z][A-Za-z ,./-]+</);
    assert.doesNotMatch(jsx, /^\s+[A-Z][a-z]+(?: [A-Za-z]+)*[.;]?$/m);
  }
});
