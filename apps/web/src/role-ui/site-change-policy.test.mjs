import assert from 'node:assert/strict';
import test from 'node:test';
import { canViewSiteChanges, emptySiteChange, joinSiteChangePages, siteChangeBody, siteChangeForm, siteChangeStatus, siteChangeText } from '../projects/site-change-policy.ts';

const material = {
  ...emptySiteChange, title: ' Rebar ', reason: 'Stock', oldSpecification: 'SD40', oldQuantity: '10', oldPrice: '20',
  newSpecification: 'SD50', newQuantity: '10', newPrice: '21', unit: 'ton', scheduleImpact: 'None', documentIds: ['d'],
};
const method = { ...material, kind: 'WORK_METHOD', oldQuantity: '', oldPrice: '', newQuantity: '', newPrice: '', unit: '', costDifference: '5' };

test('a priced change never sends a typed cost difference', () => {
  const body = siteChangeBody({ ...material, costDifference: '0' });
  assert.equal(body.title, 'Rebar');
  assert.equal('costDifference' in body, false);
  assert.equal(siteChangeBody(method).costDifference, '5');
  assert.equal(siteChangeBody(method).unit, null);
});
test('an incomplete change cannot be sent', () => {
  for (const values of [{ title: ' ' }, { oldPrice: '' }, { newQuantity: '1,000' }, { unit: '' }, { documentIds: [] }, { scheduleImpactDays: '1.5' }]) {
    assert.equal(siteChangeBody({ ...material, ...values }), null, JSON.stringify(values));
  }
  assert.equal(siteChangeBody({ ...method, costDifference: '' }), null);
  assert.equal(siteChangeBody({ ...method, oldQuantity: '1' }), null);
});
test('a safety effect is never sent, and a saving is', () => {
  for (const form of [material, method]) assert.equal(siteChangeBody({ ...form, safetyImpact: true }), null);
  assert.equal(siteChangeBody({ ...method, costDifference: '-5' }).costDifference, '-5');
});
test('the status names everyone whose approval can be given now', () => {
  const saving = { status: 'PENDING', waiting: ['PROJECT', 'FINANCE'] };
  assert.equal(siteChangeStatus(saving, 'en'), 'Waiting for another Project Manager and Finance');
  for (const locale of ['th', 'zh-TW']) {
    const t = siteChangeText(locale), shown = siteChangeStatus(saving, locale);
    assert.ok(shown.includes(t.PROJECT) && shown.includes(t.FINANCE), shown);
  }
  assert.equal(siteChangeStatus({ status: 'APPROVED', waiting: [] }, 'en'), 'Approved');
});
test('a returned request reopens with the same facts', () => {
  for (const form of [material, method]) {
    const { documentIds, ...content } = siteChangeBody(form);
    const saved = { ...content, costDifference: content.costDifference ?? '10.00' }, files = documentIds.map((id) => ({ id, fileName: 'x' }));
    assert.deepEqual(siteChangeBody(siteChangeForm({ content: saved, files })), siteChangeBody(form));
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
test('older pages join the list, and a request that moved between pages is shown once as last read', () => {
  const row = (id, status) => ({ id, status });
  const joined = joinSiteChangePages([{ requests: [row('a', 'PENDING'), row('b', 'PENDING')] }, { requests: [row('c', 'APPROVED'), row('b', 'APPROVED')] }]);
  assert.deepEqual(joined.map((item) => item.id + item.status), ['aPENDING', 'bAPPROVED', 'cAPPROVED']);
  assert.deepEqual(joinSiteChangePages([]), []);
});
