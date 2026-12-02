import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { isDataIntakeFixture, requireFixtureUrl } from './data-intake-disposable-target.mjs';
import { reconcileOpeningBalance } from './data-opening-balance-reconcile.mjs';
import { preflightOpeningBalanceSource } from './data-opening-balance-source.mjs';

const url = process.env.DATA_INTAKE_FIXTURE_DATABASE_URL;
const identity = process.env.DATA_INTAKE_FIXTURE_IDENTITY;
const companyCode = 'SYN_OPENING_BALANCE';

test('opening balance compares exact satang and dimensions against one sealed journal without writes', async () => {
  requireFixtureUrl(url, identity);
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const { PrismaClient } = require('@prisma/client');
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    assert.equal(await isDataIntakeFixture(db, identity), true);
    const company = await db.company.create({ data: { companyCode, companyName: 'Opening fixture', baseCurrencyCode: 'THB' } });
    const companyId = company.id;
    const actor = await db.user.create({ data: { companyId, email: 'opening@example.invalid',
      displayName: 'Opening fixture', passwordHash: 'synthetic-only' } });
    const cash = await db.glAccount.create({ data: { companyId, code: 'CASH', name: 'Cash', accountType: 'ASSET' } });
    const equity = await db.glAccount.create({ data: { companyId, code: 'EQUITY', name: 'Equity', accountType: 'EQUITY' } });
    const period = await db.glPeriod.create({ data: { companyId, startDate: new Date('2026-01-01'),
      endDate: new Date('2026-12-31') } });
    const rule = await db.glRuleRevision.create({ data: { companyId, ruleCode: 'SYNTHETIC', version: 1,
      sourceType: 'SYNTHETIC_GENERAL', evidenceReference: 'DISPOSABLE_NATIVE_TEST_ONLY',
      syntheticMapping: { debitAccountIds: [cash.id], creditAccountIds: [equity.id] } } });
    const sourceEventKey = 'SYNTHETIC:' + randomUUID();
    const journalData = { companyId, periodId: period.id, ruleRevisionId: rule.id,
      sourceType: 'SYNTHETIC_GENERAL', postingDate: new Date('2026-01-01'), actorUserId: actor.id };
    const rows = [
      { accountId: cash.id, side: 'DEBIT', amountSatang: 9007199254740992n },
      { accountId: cash.id, side: 'DEBIT', amountSatang: 1n },
      { accountId: equity.id, side: 'CREDIT', amountSatang: 9007199254740993n },
    ];
    const post = (key, lines, reversesJournalId) => db.$transaction(async tx => {
      const journal = await tx.glJournal.create({ data: { ...journalData, sourceEventKey: key, reversesJournalId } });
      await tx.glJournalLine.createMany({ data: lines.map((line, i) => ({
        ...line, companyId, journalId: journal.id, lineNo: i + 1,
      })) });
      await tx.glJournal.update({ where: { id: journal.id }, data: { sealedAt: new Date() } });
      return journal.id;
    }, { isolationLevel: 'Serializable' });
    const journalId = await post(sourceEventKey, rows, null);
    const payload = { sourceEventKey, currency: 'THB', rows: [
      { accountCode: 'CASH', projectCode: null, side: 'DEBIT', satang: '9007199254740993' },
      { accountCode: 'EQUITY', projectCode: null, side: 'CREDIT', satang: '9007199254740993' },
    ] };
    const run = (overrides = {}) => reconcileOpeningBalance({ url, identity, companyCode, payload, ...overrides });
    assert.deepEqual(await run(), { status: 'SYNTHETIC_OPENING_BALANCE_RECONCILED', dimensionsMatched: 2,
      writeCount: 0, actualImport: false, productionAuthorized: false });
    const expectedSourceFingerprint = preflightOpeningBalanceSource(companyCode, payload).sourceFingerprint;
    const pinned = await run({ expectedSourceFingerprint });
    assert.equal(pinned.status, 'SYNTHETIC_OPENING_BALANCE_RECONCILED');
    assert.equal(pinned.sourceFingerprint, expectedSourceFingerprint);
    const targetPinned = await run({ expectedSourceFingerprint, targetPinMode: 'fingerprint' });
    assert.equal(targetPinned.status, 'SYNTHETIC_OPENING_BALANCE_RECONCILED');
    assert.equal(targetPinned.targetPinStatus, 'CREATED');
    assert.match(targetPinned.targetFingerprint, /^[a-f0-9]{64}$/u);
    assert.equal((await run({ expectedSourceFingerprint, targetPinMode: 'compare', expectedTargetFingerprint: targetPinned.targetFingerprint })).targetPinStatus, 'MATCHED');
    assert.equal((await run({ expectedSourceFingerprint, targetPinMode: 'compare', expectedTargetFingerprint: '0'.repeat(64) })).code, 'OPENING_BALANCE_TARGET_PIN_MISMATCH');
    assert.equal((await run({ targetPinMode: 'fingerprint', url: 'invalid' })).code, 'OPENING_BALANCE_TARGET_PIN_INVALID');
    assert.equal((await run({ expectedSourceFingerprint, url: 'invalid', payload: { ...payload, rows: payload.rows.map(row => ({ ...row, satang: '9007199254740994' })) } })).code, 'OPENING_BALANCE_SOURCE_PIN_MISMATCH');
    assert.equal((await run({ expectedSourceFingerprint: 'invalid', url: 'invalid' })).code, 'OPENING_BALANCE_SOURCE_PIN_INVALID');
    const changed = { ...payload, rows: payload.rows.map(row => ({ ...row, satang: '9007199254740992' })) };
    assert.equal((await run({ payload: changed })).code, 'OPENING_BALANCE_DIMENSION_MISMATCH');
    const otherProject = { ...payload, rows: payload.rows.map(row => ({ ...row, projectCode: 'OTHER' })) };
    assert.equal((await run({ payload: otherProject })).code, 'OPENING_BALANCE_DIMENSION_MISMATCH');
    assert.equal((await run({ payload: { ...payload, currency: 'USD' } })).code, 'OPENING_BALANCE_SOURCE_INVALID');
    assert.equal((await run({ companyCode: 'SYN_OTHER' })).code, 'OPENING_BALANCE_TARGET_UNAVAILABLE');
    assert.equal((await run({ identity: '0'.repeat(32) })).code, 'DISPOSABLE_DATABASE_REQUIRED');
    assert.equal(await db.glJournal.count({ where: { companyId } }), 1);
    await post('SYNTHETIC:' + randomUUID(), rows.map(row => ({
      ...row, side: row.side === 'DEBIT' ? 'CREDIT' : 'DEBIT',
    })), journalId);
    assert.equal((await run()).code, 'OPENING_BALANCE_TARGET_UNAVAILABLE');
    assert.equal((await run({ expectedSourceFingerprint })).code, 'OPENING_BALANCE_TARGET_UNAVAILABLE');
    assert.equal((await run({ expectedSourceFingerprint, targetPinMode: 'compare', expectedTargetFingerprint: targetPinned.targetFingerprint })).code, 'OPENING_BALANCE_TARGET_UNAVAILABLE');
    assert.equal(await db.glJournal.count({ where: { companyId } }), 2);
  } finally {
    await db.$disconnect();
  }
});
