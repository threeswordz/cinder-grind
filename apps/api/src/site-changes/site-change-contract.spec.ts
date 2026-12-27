import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { applySiteChange, parseSiteChange, replaySiteChange, siteChangeStages, SiteChangeInputError, type SiteChangeEvent } from './site-change-contract';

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
  assert.equal(parseSiteChange(material).costDifference, '5.19225', 'exact, never rounded');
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
test('PM13 routes each kind of change by the Owner rules, and refuses a safety effect', () => {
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
  const saving = { ...method, costDifference: '-0.01' };
  assert.deepEqual(route(saving), ['PROJECT', 'FINANCE']);
  assert.deepEqual(route({ ...saving, scopeChange: true }), ['PROJECT', 'BUDGET', 'FINANCE']);
  // Naming a further effect never removes a reviewer who judges cost.
  for (const change of [same, cheaper, material, { ...method, costDifference: '1' }, saving]) {
    for (const extra of [{ scopeChange: true }, { projectVariation: true }, { scopeChange: true, projectVariation: true }]) {
      const wider = route({ ...change, ...extra })!;
      assert.ok(route(change)!.every((stage) => wider.includes(stage)), JSON.stringify(extra));
    }
  }
  // The Owner requires a safety reviewer, whom ERP does not have: refused, never guessed.
  for (const change of [method, material, { ...method, projectVariation: true }]) refuses({ ...change, safetyImpact: true }, 'safetyImpact');
  refuses({ ...method, safetyImpact: undefined }, 'safetyImpact');
});
test('PM13 no increase is too small for management and finance', () => {
  const at = (before: string, after: string, quantity = '1', kind: object = material) => {
    const parsed = parseSiteChange({ ...kind, unit: 'ton', costDifference: undefined, before: { specification: 'A', quantity, unitPrice: before }, after: { specification: 'B', quantity, unitPrice: after } });
    return [parsed.costDifference, siteChangeStages(parsed)];
  };
  const full = ['PURCHASING', 'BUDGET', 'FINANCE'];
  assert.deepEqual(at('10.0040', '10.0060'), ['0.002', full]);
  assert.deepEqual(at('10.0049', '10.0050'), ['0.0001', full]);
  assert.deepEqual(at('0', '0.0001', '0.0001'), ['0.00000001', full]);
  assert.deepEqual(at('10.0060', '10.0040'), ['-0.002', ['PURCHASING']]);
  assert.deepEqual(at('10.0040', '10.004'), ['0.00', ['PURCHASING']]);
  assert.deepEqual(at('10', '10.5'), ['0.50', full]);
  assert.deepEqual(at('10.0040', '10.0060', '1', method), ['0.002', ['BUDGET', 'FINANCE']]);
  assert.deepEqual(at('10.0060', '10.0040', '1', method), ['-0.002', ['PROJECT', 'FINANCE']]);
});
test('PM13 history refuses forks, gaps, self-review and a skipped reviewer', () => {
  const [pm, jai, ben, nancy] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const projectId = randomUUID();
  const { documentIds: _ids, ...content } = parseSiteChange(material);
  const event = (id: string, action: string, actorUserId: string, previousEventId: string | null, values: object): SiteChangeEvent =>
    ({ id, action, actorUserId, occurredAt: new Date(), newValues: { projectId, previousEventId, ...values } });
  const at = (version: number, status: string, ...waiting: string[]) => ({ result: { version, status, waiting } });
  const root = event('a', 'SUBMIT', pm, null, { content: { ...content, evidence: [{ id: doc, checksum: 'x' }] }, ...at(1, 'PENDING', 'PURCHASING') });
  const check = event('b', 'DECIDE', jai, 'a', { stage: 'PURCHASING', decision: 'APPROVE', note: null, ...at(1, 'PENDING', 'BUDGET') });
  const approve = event('c', 'DECIDE', ben, 'b', { stage: 'BUDGET', decision: 'APPROVE', note: null, ...at(1, 'PENDING', 'FINANCE') });
  const pay = event('d', 'DECIDE', nancy, 'c', { stage: 'FINANCE', decision: 'APPROVE', note: null, ...at(1, 'APPROVED') });
  assert.equal(replaySiteChange('r', [pay, approve, root, check]).status, 'APPROVED');
  for (const events of [
    [], [check], [root, approve], [root, check, { ...approve, id: 'e' }, approve],
    [root, { ...check, actorUserId: pm }], [root, check, { ...approve, actorUserId: jai }],
    [root, event('b', 'DECIDE', ben, 'a', { stage: 'BUDGET', decision: 'APPROVE', ...at(1, 'PENDING', 'FINANCE') })],
    [root, check, approve, { ...pay, actorUserId: ben }],
    [root, check, event('c', 'REVISE', pm, 'b', { content: (root.newValues as { content: unknown }).content, ...at(2, 'PENDING', 'PURCHASING') })],
    // A saved result the rules do not produce, or none at all.
    [root, { ...check, newValues: { ...check.newValues as object, ...at(1, 'APPROVED') } }],
    [{ ...root, newValues: { ...root.newValues as object, result: undefined } }],
  ]) assert.throws(() => replaySiteChange('r', events), /SITE_CHANGE_HISTORY_INVALID/);
});
test('PM13 a saving needs both approvals in either order, and management still comes before finance', () => {
  const [pm, pm2, ben, nancy] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const run = (change: object, steps: [string, string][]) => {
    const { documentIds: _ids, ...content } = parseSiteChange(change);
    const event = { id: 'r', action: 'SUBMIT', actorUserId: pm, occurredAt: new Date(), newValues: null };
    let state = applySiteChange('r', null, event, { projectId: 'p', content: { ...content, evidence: [{ id: doc, checksum: 'x' }] } });
    const seen = [state.waiting];
    for (const [actorUserId, stage] of steps) {
      state = applySiteChange('r', state, { ...event, action: 'DECIDE', actorUserId }, { projectId: 'p', stage, decision: 'APPROVE' });
      seen.push(state.waiting);
    }
    return { status: state.status, seen };
  };
  const saving = { ...method, costDifference: '-5' }, wider = { ...saving, scopeChange: true };
  assert.deepEqual(run(saving, [[pm2, 'PROJECT'], [nancy, 'FINANCE']]), { status: 'APPROVED', seen: [['PROJECT', 'FINANCE'], ['FINANCE'], []] });
  assert.deepEqual(run(saving, [[nancy, 'FINANCE'], [pm2, 'PROJECT']]), { status: 'APPROVED', seen: [['PROJECT', 'FINANCE'], ['PROJECT'], []] });
  assert.equal(run(saving, [[nancy, 'FINANCE']]).status, 'PENDING');
  assert.deepEqual(run(wider, [[ben, 'BUDGET'], [nancy, 'FINANCE'], [pm2, 'PROJECT']]).seen, [['PROJECT', 'BUDGET'], ['PROJECT', 'FINANCE'], ['PROJECT'], []]);
  for (const [change, steps] of [
    [wider, [[nancy, 'FINANCE']]], [saving, [[pm, 'PROJECT']]], [saving, [[pm2, 'PROJECT'], [pm2, 'FINANCE']]],
    [saving, [[nancy, 'FINANCE'], [ben, 'FINANCE']]], [saving, [[ben, 'BUDGET']]],
  ] as [object, [string, string][]][]) assert.throws(() => run(change, steps), /SITE_CHANGE_HISTORY_INVALID/);
});
