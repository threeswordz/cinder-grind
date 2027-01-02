import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { Prisma } from '@prisma/client';

import type { ChainEvent } from './finance-event-chain';
import { assertTaxFits, replayTaxRecord, taxCommand, taxKinds, type TaxAction, type TaxDetails, type TaxKind } from './tax-record-contract';

const today = '2026-12-27', line = { incomeType: 'Services', base: '100', tax: '3' };
const form = (kind: TaxKind): Record<string, unknown> => ({ requestKey: randomUUID(), expectedVersion: 0, applies: true, documentNumber: 'N1', documentDate: '2026-12-01', reportMonth: '2026-12', evidence: taxKinds[kind].evidence.map(name => ({ kind: name, documentId: randomUUID() })),
  ...(taxKinds[kind].vat ? { base: '100', tax: '7', untaxed: '0' } : { lines: [line, { ...line, base: '50.5', tax: '1.51' }], ...(kind === 'wht-paid' ? { form: 'PND3' } : {}) }) });
const kinds = Object.keys(taxKinds) as TaxKind[];

test('every kind takes exactly its own fields and never a guessed figure', () => {
  for (const kind of kinds) {
    const good = form(kind), details = taxCommand(kind, 'RECORD', good, today).details!;
    assert.ok(details.applies); assert.deepEqual([details.base, details.tax], taxKinds[kind].vat ? ['100.00', '7.00'] : ['150.50', '4.51']);
    for (const wrong of [{ documentNumber: ' ' }, { documentDate: '2026-12-28' }, { reportMonth: '2026-11' }, { reportMonth: '2028-01' }, { applies: 'yes' }, { rate: 7 }, { expectedVersion: -1 }]) assert.throws(() => taxCommand(kind, 'RECORD', { ...good, ...wrong }, today), JSON.stringify(wrong));
    for (const name of taxKinds[kind].evidence) assert.throws(() => taxCommand(kind, 'RECORD', { ...good, evidence: [] }, today), name);
    assert.throws(() => taxCommand(kind, 'CORRECT', good, today)); assert.equal(taxCommand(kind, 'CORRECT', { ...good, note: 'Why' }, today).note, 'Why');
    assert.throws(() => taxCommand(kind, 'RECORD', { requestKey: randomUUID(), expectedVersion: 0, applies: false }, today));
    assert.deepEqual(taxCommand(kind, 'RECORD', { requestKey: randomUUID(), expectedVersion: 0, applies: false, note: 'None' }, today).details, { applies: false });
    assert.throws(() => taxCommand(kind, 'REMOVE', { requestKey: randomUUID(), expectedVersion: 1 }, today));
  }
  for (const wrong of [{ base: 100 }, { base: '1e3' }, { tax: '0' }, { tax: '7.001' }, { tax: '100' }, { untaxed: '-1' }]) assert.throws(() => taxCommand('input-vat', 'RECORD', { ...form('input-vat'), ...wrong }, today), JSON.stringify(wrong));
  for (const lines of [[], [{ ...line, tax: '100' }], [{ ...line, incomeType: '' }], Array(11).fill(line)]) assert.throws(() => taxCommand('wht-paid', 'RECORD', { ...form('wht-paid'), lines }, today));
});

test('figures must fit the invoice or payment they belong to', () => {
  const details = (kind: TaxKind) => taxCommand(kind, 'RECORD', form(kind), today).details!, amount = (value: string) => new Prisma.Decimal(value);
  assertTaxFits('input-vat', details('input-vat'), amount('107')); assert.throws(() => assertTaxFits('input-vat', details('input-vat'), amount('107.01')));
  // Whether the payment was recorded before or after the tax was taken off, the certificate still fits.
  for (const value of ['150.50', '145.99']) assertTaxFits('wht-paid', details('wht-paid'), amount(value));
  assert.throws(() => assertTaxFits('wht-paid', details('wht-paid'), amount('145.98')));
});

test('the history is replayed in order and damaged records are refused', () => {
  const details = taxCommand('input-vat', 'RECORD', form('input-vat'), today).details as TaxDetails;
  const chain = (...steps: Array<[TaxAction, unknown]>): ChainEvent[] => steps.map(([action, saved], i) => ({ id: 'e' + (i + 1), action, actorUserId: 'u', occurredAt: new Date(i),
    newValues: { version: i + 1, state: action === 'REMOVE' ? 'REMOVED' : 'RECORDED', previousEventId: i ? 'e' + i : null, note: null, evidence: [], requestKey: 'k' + i, bodyDigest: 'd', details: saved } as never }));
  const again = replayTaxRecord('input-vat', chain(['RECORD', details], ['CORRECT', details], ['REMOVE', null], ['RECORD', { applies: false }]).reverse());
  assert.deepEqual([again.state, again.version, again.details], ['RECORDED', 4, { applies: false }]); assert.equal(replayTaxRecord('input-vat', []).details, null);
  for (const bad of [chain(['CORRECT', details]), chain(['RECORD', details], ['RECORD', details]), chain(['RECORD', null]), chain(['RECORD', { ...details, tax: 7 }]), chain(['RECORD', details], ['REMOVE', details]), chain(['RECORD', details], ['CORRECT', details]).slice(1)]) assert.throws(() => replayTaxRecord('input-vat', bad));
  assert.throws(() => replayTaxRecord('wht-paid', chain(['RECORD', details])));
});
