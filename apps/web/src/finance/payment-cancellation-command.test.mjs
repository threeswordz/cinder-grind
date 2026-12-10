import assert from 'node:assert/strict';
import test from 'node:test';
import {canRetryCancellation, discardCancellation, pendingCancellation, sendCancellation} from './payment-cancellation-command.ts';

const scope = {companyId: 'company', projectId: 'project', paymentId: 'payment'};
const permissions = ['finance.payment.view', 'finance.payment.cancel'];
const cancelledAt = '2026-12-10T12:00:00.000Z';
const input = () => ({...scope, reason: '  Duplicate payment  ', expectedReviewPin: 'a'.repeat(64)});
const context = (overrides = {}) => ({...scope, permissions, fresh: true, paymentState: 'APPROVED', cancelledAt: null, ...overrides});
const receipt = (overrides = {}) => ({data: {
  id: scope.paymentId, projectId: scope.projectId, companyId: scope.companyId,
  state: 'CANCELLED', cancelledAt, cancellationReason: 'Duplicate payment', reviewPin: 'b'.repeat(64), ...overrides,
}});

test('a lost response is recovered with the original cancellation after a fresh cancelled read', async () => {
  const owner = {};
  const draft = input();
  const sent = [];
  await assert.rejects(() => sendCancellation(owner, context(), draft, () => 'original', async command => {
    sent.push(command);
    throw new Error('Response lost');
  }), /Response lost/);
  draft.reason = 'Different reason';
  assert.ok(Object.isFrozen(pendingCancellation(owner, scope).command));
  assert.equal(pendingCancellation(owner, scope).command.reason, 'Duplicate payment');
  const latest = context({paymentState: 'CANCELLED', cancelledAt});
  await sendCancellation(owner, latest, null, () => assert.fail('Retry must keep the original key'), async command => {
    sent.push(command);
    return receipt();
  });
  assert.equal(sent[0], sent[1]);
  assert.equal(pendingCancellation(owner, scope), undefined);
});

test('wrong scope, incomplete read, and lost permissions cannot retry or reveal another record command', async () => {
  const owner = {};
  await assert.rejects(() => sendCancellation(owner, context(), input(), () => 'key', async () => { throw new Error('Lost'); }), /Lost/);
  assert.equal(pendingCancellation(owner, {...scope, companyId: 'foreign'}), undefined);
  assert.equal(pendingCancellation({}, scope), undefined);
  for (const denied of [context({fresh: false}), context({permissions: ['finance.payment.view']}), context({paymentState: 'DRAFT'})]) {
    assert.equal(canRetryCancellation(denied), false);
    await assert.rejects(() => sendCancellation(owner, denied, null, () => 'new', async () => assert.fail()), /unavailable/);
  }
  await assert.rejects(() => sendCancellation(owner, context({companyId: 'foreign'}), null, () => 'new', async () => assert.fail()), /original/);
  await assert.rejects(() => sendCancellation({}, context({paymentState: 'CANCELLED', cancelledAt}), input(), () => 'new', async () => assert.fail()), /approved/);
});

test('only a matching terminal receipt releases custody and sending blocks concurrent retries', async () => {
  const owner = {};
  let resolve;
  const first = sendCancellation(owner, context(), input(), () => 'key', () => new Promise(done => { resolve = done; }));
  const pending = pendingCancellation(owner, scope).command;
  assert.equal(discardCancellation(owner, pending), false);
  await assert.rejects(() => sendCancellation(owner, context(), null, () => 'new', async () => receipt()), /already/);
  resolve(receipt({cancellationReason: 'Other reason'}));
  await assert.rejects(first, /did not confirm/);
  for (const invalid of [{state: 'APPROVED'}, {cancelledAt: null}, {companyId: 'foreign'}, {reviewPin: 'a'.repeat(64)}]) {
    await assert.rejects(() => sendCancellation(owner, context(), null, () => 'new', async () => receipt(invalid)), /did not confirm/);
    assert.equal(pendingCancellation(owner, scope).command, pending);
  }
  assert.equal(discardCancellation(owner, pending), true);
});
