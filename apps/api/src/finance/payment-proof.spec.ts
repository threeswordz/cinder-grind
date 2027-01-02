import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import type { ChainEvent } from './finance-event-chain';
import { paymentProofActions, paymentProofCommand, replayPaymentProof, type PaymentProofAction } from './payment-proof-contract';

const base = (action: PaymentProofAction) => ({ requestKey: randomUUID(), expectedVersion: 0, note: 'x', evidence: paymentProofActions[action].evidence.map(kind => ({ kind, documentId: randomUUID() })) });
const forms: Record<PaymentProofAction, () => Record<string, unknown>> = { SEND: () => ({ ...base('SEND'), date: '2026-12-26', reference: 'TRX-1' }), CONFIRM: () => ({ ...base('CONFIRM'), date: '2026-12-26' }),
  CASH: () => ({ ...base('CASH'), date: '2026-12-26', recipientName: 'Payee' }), FAIL: () => base('FAIL') };

test('every step needs its own evidence and details, and nothing else', () => {
  for (const action of Object.keys(forms) as PaymentProofAction[]) {
    const form = forms[action](), kinds = paymentProofActions[action].evidence;
    assert.deepEqual(paymentProofCommand(action, form, '2026-12-26').evidence.map(row => row.kind), [...kinds]);
    for (const kind of kinds) assert.throws(() => paymentProofCommand(action, { ...form, evidence: (form.evidence as Array<{ kind: string }>).filter(row => row.kind !== kind) }, '2026-12-26'));
    assert.throws(() => paymentProofCommand(action, { ...form, amount: '1.00' }, '2026-12-26'));
    if (form.date) assert.throws(() => paymentProofCommand(action, form, '2026-12-25'));
  }
  assert.throws(() => paymentProofCommand('SEND', { ...forms.SEND(), reference: ' ' }, '2026-12-26')); assert.throws(() => paymentProofCommand('CASH', { ...forms.CASH(), recipientName: '' }, '2026-12-26'));
  for (const action of ['CASH', 'FAIL'] as const) assert.throws(() => paymentProofCommand(action, { ...forms[action](), note: '' }, '2026-12-26'));
  assert.equal(paymentProofCommand('CONFIRM', { ...forms.CONFIRM(), note: undefined }, '2026-12-26').note, null);
});

test('a payment is paid once: no second route after sending, paying or failing', () => {
  const chain = (...actions: PaymentProofAction[]): ChainEvent[] => actions.map((action, i) => ({ id: 'e' + (i + 1), action, actorUserId: 'u', occurredAt: new Date(i),
    newValues: { version: i + 1, state: paymentProofActions[action].to, previousEventId: i ? 'e' + i : null, note: null, evidence: [], requestKey: 'k' + i, bodyDigest: 'd' } }));
  assert.deepEqual([[], ['SEND'], ['SEND', 'CONFIRM'], ['SEND', 'FAIL'], ['CASH']].map(list => replayPaymentProof(chain(...list as PaymentProofAction[])).state), ['NONE', 'SENT', 'COMPLETED', 'FAILED', 'COMPLETED']);
  for (const bad of [['CONFIRM'], ['FAIL'], ['SEND', 'SEND'], ['SEND', 'CASH'], ['CASH', 'FAIL'], ['SEND', 'CONFIRM', 'FAIL'], ['SEND', 'FAIL', 'SEND']]) assert.throws(() => replayPaymentProof(chain(...bad as PaymentProofAction[])));
  assert.throws(() => replayPaymentProof(chain('SEND', 'CONFIRM').slice(1)));
});
