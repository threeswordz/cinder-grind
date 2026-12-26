import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { parseSiteChange, replaySiteChange, siteChangeStages, SiteChangeInputError, type SiteChangeEvent } from './site-change-contract';

const doc = randomUUID();
const material = {
  kind: 'MATERIAL', title: 'Rebar grade', reason: 'Supplier stock',
  before: { specification: 'SD40', quantity: '10', unitPrice: '20.5' },
  after: { specification: 'SD50', quantity: '9.5', unitPrice: '22.1255' },
  unit: 'ton', scopeChange: false, safetyImpact: false, exceedsPlan: false, projectVariation: false,
  scheduleImpactDays: 0, scheduleImpact: 'None', documentIds: [doc],
};
const method = {
  ...material, kind: 'WORK_METHOD', unit: null, costDifference: '0',
  before: { specification: 'Pour by crane' }, after: { specification: 'Pour by pump' },
};
const refuses = (value: unknown, field: string) =>
  assert.throws(() => parseSiteChange(value), (error: unknown) => error instanceof SiteChangeInputError && error.field === field);

test('PM13 calculates the cost difference exactly and refuses a typed one', () => {
  assert.equal(parseSiteChange(material).costDifference, '5.19'); // 210.19225 - 205
  refuses({ ...material, costDifference: '0' }, 'costDifference');
  assert.equal(parseSiteChange({ ...material, after: material.before }).costDifference, '0.00');
  assert.equal(parseSiteChange({ ...method, scopeChange: true, costDifference: '-12.5' }).costDifference, '-12.50');
  assert.equal(parseSiteChange({ ...method, costDifference: '-0' }).costDifference, '0.00');
});
test('PM13 refuses incomplete, hidden or malformed facts', () => {
  refuses({ ...material, before: { specification: 'SD40' } }, 'before.quantity');
  refuses({ ...method, costDifference: undefined }, 'costDifference');
  refuses({ ...material, documentIds: [] }, 'documentIds');
  refuses({ ...material, documentIds: [doc, doc] }, 'documentIds');
  refuses({ ...material, scheduleImpactDays: 1.5 }, 'scheduleImpactDays');
  refuses({ ...material, budgetApproved: true }, 'change.budgetApproved');
  refuses({ ...material, after: { ...material.after, quantity: '1e3' } }, 'after.quantity');
});
test('PM13 routes each kind of change by the Owner rules, and accepts none without a rule', () => {
  const route = (change: object) => siteChangeStages(parseSiteChange(change));
  const same = { ...material, after: material.before };
  const cheaper = { ...material, after: { ...material.after, quantity: '1' } };
  assert.deepEqual(route(same), ['PURCHASING']);
  assert.deepEqual(route(cheaper), ['PURCHASING'], 'a saving is not a cost increase');
  assert.deepEqual(route(material), ['PURCHASING', 'BUDGET', 'FINANCE']);
  assert.deepEqual(route({ ...same, scopeChange: true }), ['PURCHASING', 'BUDGET']);
  assert.deepEqual(route({ ...same, projectVariation: true }), ['PURCHASING', 'BUDGET', 'FINANCE']);
  assert.deepEqual(route(method), ['PROJECT']);
  assert.deepEqual(route({ ...method, costDifference: '0.01' }), ['BUDGET', 'FINANCE']);
  assert.deepEqual(route({ ...method, scopeChange: true }), ['BUDGET']);
  assert.deepEqual(route({ ...method, projectVariation: true }), ['BUDGET', 'FINANCE']);
  // Not decided by the Owner yet: refused, never guessed.
  refuses({ ...method, costDifference: '-1' }, 'costDifference');
  for (const change of [method, material, { ...method, projectVariation: true }]) refuses({ ...change, safetyImpact: true }, 'safetyImpact');
  refuses({ ...method, safetyImpact: undefined }, 'safetyImpact');
});
test('PM13 history refuses forks, gaps, self-review and a skipped reviewer', () => {
  const [pm, jai, ben, nancy] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const projectId = randomUUID();
  const { documentIds: _ids, ...content } = parseSiteChange(material);
  const event = (id: string, action: string, actorUserId: string, previousEventId: string | null, values: object): SiteChangeEvent =>
    ({ id, action, actorUserId, occurredAt: new Date(), newValues: { projectId, previousEventId, ...values } });
  const at = (version: number, status: string, stage: string | null) => ({ result: { version, status, stage } });
  const root = event('a', 'SUBMIT', pm, null, { content: { ...content, evidence: [{ id: doc, checksum: 'x' }] }, ...at(1, 'PENDING', 'PURCHASING') });
  const check = event('b', 'DECIDE', jai, 'a', { stage: 'PURCHASING', decision: 'APPROVE', note: null, ...at(1, 'PENDING', 'BUDGET') });
  const approve = event('c', 'DECIDE', ben, 'b', { stage: 'BUDGET', decision: 'APPROVE', note: null, ...at(1, 'PENDING', 'FINANCE') });
  const pay = event('d', 'DECIDE', nancy, 'c', { stage: 'FINANCE', decision: 'APPROVE', note: null, ...at(1, 'APPROVED', null) });
  assert.equal(replaySiteChange('r', [pay, approve, root, check]).status, 'APPROVED');
  for (const events of [
    [], [check], [root, approve], [root, check, { ...approve, id: 'e' }, approve],
    [root, { ...check, actorUserId: pm }], [root, check, { ...approve, actorUserId: jai }],
    [root, event('b', 'DECIDE', ben, 'a', { stage: 'BUDGET', decision: 'APPROVE', ...at(1, 'PENDING', 'FINANCE') })],
    [root, check, approve, { ...pay, actorUserId: ben }],
    [root, check, event('c', 'REVISE', pm, 'b', { content: (root.newValues as { content: unknown }).content, ...at(2, 'PENDING', 'PURCHASING') })],
    // A saved result the rules do not produce, or none at all.
    [root, { ...check, newValues: { ...check.newValues as object, ...at(1, 'APPROVED', null) } }],
    [{ ...root, newValues: { ...root.newValues as object, result: undefined } }],
  ]) assert.throws(() => replaySiteChange('r', events), /SITE_CHANGE_HISTORY_INVALID/);
});
