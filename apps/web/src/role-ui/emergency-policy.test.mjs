import assert from 'node:assert/strict';
import test from 'node:test';
import { checkDue, emergencyActions, emergencyStepBody, emergencyWords, emptyEmergencyStep, incidentBody } from '../finance/emergency-policy.ts';

const all = ['view', 'authorize', 'spend', 'review_work', 'review_finance'].map(name => 'finance.emergency.' + name), who = id => ({ id, permissions: all });
const row = (state, events = [], spends = [{ state: 'RECORDED', recordedBy: { id: 'site' } }]) => ({ state, authorisedBy: { id: 'ben' }, spends, events });

test('every label exists in Thai and Traditional Chinese', () => {
  for (const [locale, script] of [['th', /\p{Script=Thai}/u], ['zh-TW', /\p{Script=Han}/u]]) { assert.deepEqual(Object.keys(emergencyWords[locale]).sort(), Object.keys(emergencyWords.en).sort());
    for (const [key, value] of Object.entries(emergencyWords[locale])) assert.match(value, script, locale + ' ' + key); }
});
test('the person who set the limit is not offered spending, and spenders are not offered a check', () => {
  assert.deepEqual(emergencyActions(row('OPEN'), who('ben')), ['withdraw', 'close']);
  assert.deepEqual(emergencyActions(row('OPEN', [], []), who('site')), ['record', 'close']);
  assert.deepEqual(emergencyActions(row('CLOSED'), who('site')), []); assert.equal(checkDue(row('CLOSED'), who('site')).own, true);
  assert.deepEqual(emergencyActions(row('CLOSED'), who('ben')), ['check-work', 'return']);
  const checked = row('WORK_CHECKED', [{ action: 'CHECK_WORK', actor: { id: 'ben' } }]);
  assert.deepEqual(emergencyActions(checked, who('ben')), []); assert.deepEqual(emergencyActions(checked, who('nancy')), ['check-finance', 'return']);
  assert.deepEqual(emergencyActions(row('FINANCE_CHECKED'), who('nancy')), []); assert.deepEqual(emergencyActions(row('OPEN'), { id: 'v', permissions: ['finance.emergency.view'] }), []);
});
test('nothing is sent until the facts are complete', () => {
  assert.equal(incidentBody({ incidentType: 'SAFETY', description: 'x', limit: '0' }), null);
  assert.deepEqual(incidentBody({ incidentType: 'SAFETY', description: ' x ', limit: '10.50' }), { incidentType: 'SAFETY', description: 'x', limit: '10.50' });
  const spend = { ...emptyEmergencyStep, amount: '5', spentOn: '2026-01-02', description: 'Pump', reason: 'Flood', proof: 'doc' };
  assert.deepEqual(emergencyStepBody('record', 2, spend).evidence, [{ kind: 'PROOF', documentId: 'doc' }]);
  assert.equal(emergencyStepBody('record', 2, { ...spend, proof: '' }), null);
  for (const action of ['check-work', 'check-finance', 'return']) assert.equal(emergencyStepBody(action, 2, emptyEmergencyStep), null);
  assert.deepEqual(emergencyStepBody('close', 2, emptyEmergencyStep), { expectedVersion: 2 });
});
