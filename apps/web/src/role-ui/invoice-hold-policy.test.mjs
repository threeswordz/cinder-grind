import assert from 'node:assert/strict';
import test from 'node:test';
import { correctionKinds, emptyHoldForm, holdBody, holdStepBody, holdWords } from '../finance/invoice-hold-policy.ts';

test('every hold label exists in Thai and Traditional Chinese', () => {
  for (const [locale, script] of [['th', /\p{Script=Thai}/u], ['zh-TW', /\p{Script=Han}/u]]) {
    assert.deepEqual(Object.keys(holdWords[locale]).sort(), Object.keys(holdWords.en).sort());
    for (const [key, value] of Object.entries(holdWords[locale])) assert.match(value, script, locale + ' ' + key);
  }
});
test('a hold needs a reason and what differs; the original invoice is optional', () => {
  assert.equal(holdBody({ ...emptyHoldForm, note: 'x' }, 0), null);
  assert.equal(holdBody({ ...emptyHoldForm, note: ' ', differences: ['PRICE'] }, 0), null);
  assert.deepEqual(holdBody({ note: ' x ', files: {}, differences: ['PRICE', 'QUANTITY'] }, 3), { expectedVersion: 3, note: 'x', differences: ['QUANTITY', 'PRICE'], evidence: [] });
});
test('a correction needs every document, a return needs a reason, a release sends what was reviewed', () => {
  const files = Object.fromEntries(correctionKinds.map(kind => [kind, 'd-' + kind])), form = { ...emptyHoldForm, note: 'x', files };
  assert.equal(holdStepBody('correct', form, 1, 'p').evidence.length, 4);
  for (const kind of correctionKinds) assert.equal(holdStepBody('correct', { ...form, files: { ...files, [kind]: '' } }, 1, 'p'), null);
  assert.equal(holdStepBody('correct', { ...form, note: '' }, 1, 'p'), null);
  assert.equal(holdStepBody('return', emptyHoldForm, 2, 'p'), null);
  assert.deepEqual(holdStepBody('release', emptyHoldForm, 2, 'p'), { expectedVersion: 2, reviewPin: 'p' });
});
