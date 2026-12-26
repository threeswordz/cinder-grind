import assert from 'node:assert/strict';
import test from 'node:test';
import { canViewSiteChanges, emptySiteChange, siteChangeBody, siteChangeForm, siteChangeText } from '../projects/site-change-policy.ts';

const material = {
  ...emptySiteChange, title: ' Rebar ', reason: 'Stock', oldSpecification: 'SD40', oldQuantity: '10', oldPrice: '20',
  newSpecification: 'SD50', newQuantity: '10', newPrice: '21', unit: 'ton', scheduleImpact: 'None', documentIds: ['d'],
};
const method = { ...material, kind: 'WORK_METHOD', oldQuantity: '', oldPrice: '', newQuantity: '', newPrice: '', unit: '', costDifference: '-5' };

test('a priced change never sends a typed cost difference', () => {
  const body = siteChangeBody({ ...material, costDifference: '0' });
  assert.equal(body.title, 'Rebar');
  assert.equal('costDifference' in body, false);
  assert.equal(siteChangeBody(method).costDifference, '-5');
  assert.equal(siteChangeBody(method).unit, null);
});
test('an incomplete change cannot be sent', () => {
  for (const values of [{ title: ' ' }, { oldPrice: '' }, { newQuantity: '1,000' }, { unit: '' }, { documentIds: [] }, { scheduleImpactDays: '1.5' }]) {
    assert.equal(siteChangeBody({ ...material, ...values }), null, JSON.stringify(values));
  }
  assert.equal(siteChangeBody({ ...method, costDifference: '' }), null);
  assert.equal(siteChangeBody({ ...method, oldQuantity: '1' }), null);
});
test('a returned request reopens with the same facts', () => {
  for (const form of [material, method]) {
    const { documentIds, ...content } = siteChangeBody(form);
    const saved = { ...content, costDifference: content.costDifference ?? '10.00', evidence: documentIds.map((id) => ({ id })) };
    assert.deepEqual(siteChangeBody(siteChangeForm(saved)), siteChangeBody(form));
  }
});
test('only workflow roles with both permissions see the section, in every language', () => {
  const permissions = ['projects.project.view', 'documents.document.view'];
  assert.equal(canViewSiteChanges(permissions, ['PROCUREMENT_OFFICER']), true);
  assert.equal(canViewSiteChanges(permissions, ['STOREKEEPER']), false);
  assert.equal(canViewSiteChanges(permissions.slice(1), ['MANAGEMENT']), false);
  for (const locale of ['th', 'zh-TW']) {
    assert.deepEqual(Object.keys(siteChangeText(locale)), Object.keys(siteChangeText('en')));
    assert.ok(Object.values(siteChangeText(locale)).every((value) => value.trim()));
  }
});
