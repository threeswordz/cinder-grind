import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { emergencyActions, emergencyCommand, incidentInput } from '../../dist/finance/emergency-contract.js';

const base = () => ({ requestKey: randomUUID(), expectedVersion: 1 });
const spend = () => ({ ...base(), amount: '10.50', spentOn: '2026-01-02', description: 'Pump hire', reason: 'Flooded footing', evidence: [{ kind: 'PROOF', documentId: randomUUID() }] });

test('a limit is positive money for one of the three confirmed emergency types', () => {
  const input = { requestKey: randomUUID(), incidentType: 'SAFETY', description: 'Scaffold failing', limit: '5000' };
  assert.equal(incidentInput(input).limitAmount.toFixed(2), '5000.00');
  for (const bad of [{ limit: '0' }, { limit: '-1' }, { limit: '1.001' }, { incidentType: 'OTHER' }, { description: ' ' }, { projectBudget: '1' }]) assert.throws(() => incidentInput({ ...input, ...bad }));
});

test('spending needs a reason and proof, and every check says why', () => {
  assert.equal(emergencyCommand('RECORD', spend(), '2026-01-02').spend.amount.toFixed(2), '10.50');
  for (const bad of [{ reason: '' }, { evidence: [] }, { spentOn: '2026-01-03' }, { amount: '0' }, { note: 'x' }]) assert.throws(() => emergencyCommand('RECORD', { ...spend(), ...bad }, '2026-01-02'));
  for (const action of ['CHECK_WORK', 'CHECK_FINANCE', 'RETURN']) assert.throws(() => emergencyCommand(action, base()), action);
  assert.equal(emergencyCommand('CLOSE', base()).note, null);
  assert.throws(() => emergencyCommand('WITHDRAW', { ...base(), note: 'mistake' }));
});

test('money is checked only after the work, and nothing leaves a finished check', () => {
  assert.equal(emergencyActions.CHECK_FINANCE.from, 'WORK_CHECKED');
  assert.ok(Object.values(emergencyActions).every(rule => !rule.from.split('|').includes('FINANCE_CHECKED')));
});
