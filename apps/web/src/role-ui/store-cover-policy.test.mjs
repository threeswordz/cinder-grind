import assert from 'node:assert/strict';
import test from 'node:test';
import { storeCoverRequest, storeCoverText } from '../projects/store-cover-policy.ts';

const view = { projectId: 'P', today: '2026-12-26', canManage: true, active: [], history: [] };
const people = [
  { id: 'A', employeeCode: 'E1', employeeName: 'Store A', reason: null },
  { id: 'B', employeeCode: 'E2', employeeName: 'Store B', reason: 'HAS_WIDER_AUTHORITY' },
];
const form = { employeeId: 'A', endDate: '', note: '' };

test('sends only an eligible person, with a last day of today or later', () => {
  assert.deepEqual(storeCoverRequest(view, people, form), { employeeId: 'A', endDate: null, note: null });
  assert.deepEqual(storeCoverRequest(view, people, { ...form, endDate: '2026-12-26', note: ' Leave ' }),
    { employeeId: 'A', endDate: '2026-12-26', note: 'Leave' });
  assert.equal(storeCoverRequest(view, people, { ...form, endDate: '2026-12-25' }), null);
  assert.equal(storeCoverRequest(view, people, { ...form, employeeId: 'B' }), null);
  assert.equal(storeCoverRequest(view, people, { ...form, employeeId: 'missing' }), null);
  assert.equal(storeCoverRequest(view, people, { ...form, note: 'x'.repeat(501) }), null);
});
test('sends nothing without manage authority or before the cover has loaded', () => {
  assert.equal(storeCoverRequest({ ...view, canManage: false }, people, form), null);
  assert.equal(storeCoverRequest(undefined, people, form), null);
});
test('every language has all the wording', () => {
  const keys = Object.keys(storeCoverText('en'));
  for (const locale of ['th', 'zh-TW']) {
    assert.deepEqual(Object.keys(storeCoverText(locale)), keys);
    for (const key of keys) assert.ok(storeCoverText(locale)[key].trim());
  }
  assert.match(storeCoverText('th').title, /[\u0E00-\u0E7F]/);
});
