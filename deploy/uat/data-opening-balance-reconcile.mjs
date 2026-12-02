import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { isDataIntakeFixture, requireFixtureUrl } from './data-intake-disposable-target.mjs';
import { readIntakeJson } from './data-master-intake.mjs';
import { batchLimit, dimension, sourceDimensions, isSyntheticCompany, verifyOpeningBalanceSourcePin } from './data-opening-balance-source.mjs';

import { checkOpeningTargetPinMode, bindOpeningTargetPin } from './data-opening-balance-target-pin.mjs';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));

function hold(code) {
  return { status: 'HOLD', code, writeCount: 0, actualImport: false, productionAuthorized: false };
}

export async function reconcileOpeningBalance({ url, identity, companyCode, payload, expectedSourceFingerprint, targetPinMode, expectedTargetFingerprint }) {
  if (!isSyntheticCompany(companyCode)) return hold('INTAKE_SCOPE_INVALID');
  const expected = sourceDimensions(payload);
  if (!expected) return hold('OPENING_BALANCE_SOURCE_INVALID');
  // Legacy unpinned synthetic mode remains available; pinned mode requires the independent preflight receipt.
  if (expectedSourceFingerprint !== undefined) {
    const pin = verifyOpeningBalanceSourcePin(companyCode, payload, expectedSourceFingerprint);
    if (pin.status === 'HOLD') return pin;
  }
  const invalidTargetPin = checkOpeningTargetPinMode(targetPinMode, expectedSourceFingerprint, expectedTargetFingerprint);
  if (invalidTargetPin) return invalidTargetPin;
  try { requireFixtureUrl(url, identity); }
  catch { return hold('DISPOSABLE_DATABASE_REQUIRED'); }

  const { PrismaClient } = require('@prisma/client');
  const db = new PrismaClient({ datasourceUrl: url, log: [] });
  try {
    return await db.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      if (!await isDataIntakeFixture(tx, identity)) return hold('DISPOSABLE_DATABASE_REQUIRED');
      const company = await tx.company.findFirst({
        where: { companyCode, isActive: true, baseCurrencyCode: 'THB' },
        select: { id: true },
      });
      if (!company) return hold('OPENING_BALANCE_TARGET_UNAVAILABLE');
      const journal = await tx.glJournal.findFirst({
        where: {
          companyId: company.id,
          sourceEventKey: payload.sourceEventKey, sourceType: 'SYNTHETIC_GENERAL',
          ruleRevision: { evidenceReference: 'DISPOSABLE_NATIVE_TEST_ONLY' },
          sealedAt: { not: null }, reversesJournalId: null, reversal: null, currencyCode: 'THB',
        },
        select: { id: true, lines: {
          take: batchLimit + 1, orderBy: { lineNo: 'asc' },
          select: { lineNo: true, amountSatang: true, side: true, account: { select: { code: true } },
            project: { select: { projectCode: true } } },
        } },
      });
      if (!journal || journal.lines.length > batchLimit) return hold('OPENING_BALANCE_TARGET_UNAVAILABLE');
      const actual = new Map();
      for (const line of journal.lines) {
        const key = dimension(line.account.code, line.project?.projectCode ?? null, line.side);
        actual.set(key, (actual.get(key) ?? 0n) + line.amountSatang);
      }
      const matches = actual.size === expected.size && [...expected].every(([key, total]) => actual.get(key) === total);
      if (!matches) return hold('OPENING_BALANCE_DIMENSION_MISMATCH');
      const targetEvidence = bindOpeningTargetPin({ mode: targetPinMode, sourcePin: expectedSourceFingerprint,
        targetPin: expectedTargetFingerprint, journalId: journal.id, lines: journal.lines });
      if (targetEvidence.status === 'HOLD') return targetEvidence;
      return { status: 'SYNTHETIC_OPENING_BALANCE_RECONCILED', dimensionsMatched: expected.size,
        ...(expectedSourceFingerprint === undefined ? {} : { sourceFingerprint: expectedSourceFingerprint }),
        ...targetEvidence, writeCount: 0, actualImport: false, productionAuthorized: false };
    }, { isolationLevel: 'RepeatableRead' });
  } catch {
    return hold('OPENING_BALANCE_TARGET_UNAVAILABLE');
  } finally {
    await db.$disconnect().catch(() => {});
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let result = hold('OPENING_BALANCE_SOURCE_INVALID');
  try {
    if ([3, 4].includes(process.argv.length) || (process.argv.length === 5 && process.argv[4] === 'fingerprint') || (process.argv.length === 6 && process.argv[4] === 'compare')) {
      result = await reconcileOpeningBalance({
        companyCode: process.argv[2], payload: await readIntakeJson(process.stdin),
        expectedSourceFingerprint: process.argv[3], targetPinMode: process.argv[4], expectedTargetFingerprint: process.argv[5],
        url: process.env.DATA_INTAKE_FIXTURE_DATABASE_URL, identity: process.env.DATA_INTAKE_FIXTURE_IDENTITY,
      });
    }
  } catch {}
  console.log(JSON.stringify(result));
  if (result.status === 'HOLD') process.exitCode = 1;
}
