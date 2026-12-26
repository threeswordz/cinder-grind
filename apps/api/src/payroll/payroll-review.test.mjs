import assert from 'node:assert/strict';
import test from 'node:test';
import { settlement, timeEvidence } from '../../dist/payroll/payroll-review.js';

test('payment state follows the exact satang of one person', () => {
  assert.deepEqual(settlement('100.00', []), { paid: '0.00', outstanding: '100.00', state: 'UNPAID' });
  assert.deepEqual(settlement('100.00', ['60.00', '39.99']), { paid: '99.99', outstanding: '0.01', state: 'PARTIAL' });
  assert.deepEqual(settlement('0.30', ['0.10', '0.20']), { paid: '0.30', outstanding: '0.00', state: 'PAID' });
  assert.equal(settlement('0.00', []).state, 'PAID');
});
test('time evidence notices any changed record but not the order or a change still waiting', () => {
  const a = { date: '2026-01-05', projectId: null, startMinute: 480, endMinute: 960 }, b = { ...a, date: '2026-01-06' };
  const leave = { date: '2026-01-07', kind: 'LEAVE', leaveType: 'ANNUAL', minutes: 480, actual: true, changeWaiting: false }, base = timeEvidence([a, b], [leave]);
  assert.match(base, /^[0-9a-f]{64}$/); assert.equal(timeEvidence([b, a], [{ ...leave, changeWaiting: true }]), base);
  for (const [clock, approved] of [[[a], [leave]], [[a, { ...b, startMinute: 420, endMinute: 900 }], [leave]], [[a, { ...b, projectId: 'p' }], [leave]], [[a, b], []], [[a, b], [{ ...leave, leaveType: 'SICK' }]], [[a, b], [{ ...leave, minutes: 240 }]]]) assert.notEqual(timeEvidence(clock, approved), base);
});
