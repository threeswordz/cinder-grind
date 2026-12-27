import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyProofForm, proofBody, proofFiles, proofWords } from '../finance/payment-proof-policy.ts';

test('every payment proof label exists in Thai and Traditional Chinese', () => {
  for (const [locale, script] of [['th', /\p{Script=Thai}/u], ['zh-TW', /\p{Script=Han}/u]]) {
    assert.deepEqual(Object.keys(proofWords[locale]).sort(), Object.keys(proofWords.en).sort());
    for (const [key, value] of Object.entries(proofWords[locale])) assert.match(value, script, locale + ' ' + key);
  }
});
test('a step can be sent only with all its documents and details', () => {
  for (const [action, kinds] of Object.entries(proofFiles)) {
    const form = { date: '2026-12-26', reference: 'TRX', recipientName: 'Payee', note: 'x', files: Object.fromEntries(kinds.map(kind => [kind, 'd'])) }, body = proofBody(action, form, 1);
    assert.deepEqual([body.evidence.map(row => row.kind), 'date' in body, 'reference' in body, 'recipientName' in body], [[...kinds], action !== 'fail', action === 'send', action === 'cash']);
    for (const kind of kinds) assert.equal(proofBody(action, { ...form, files: { ...form.files, [kind]: '' } }, 1), null);
    assert.equal(proofBody(action, { ...form, date: '' }, 1) === null, action !== 'fail');
    assert.equal(proofBody(action, { ...form, reference: ' ' }, 1) === null, action === 'send');
    assert.equal(proofBody(action, { ...form, recipientName: '' }, 1) === null, action === 'cash');
    assert.equal(proofBody(action, { ...form, note: '' }, 1) === null, action === 'cash' || action === 'fail');
  }
  assert.equal(proofBody('send', emptyProofForm, 0), null);
});
