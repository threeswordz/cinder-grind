import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { isDataIntakeFixture, requireFixtureUrl } from './data-intake-disposable-target.mjs';
import { readIntakeJson } from './data-master-intake.mjs';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const batchLimit = 1000;
const label = /^[A-Z0-9][A-Z0-9._-]{0,49}$/;
const eventKey = /^SYNTHETIC:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const satang = /^(0|[1-9][0-9]{0,18})$/;

function hold(code) {
  return { status: 'HOLD', code, writeCount: 0, actualImport: false, productionAuthorized: false };
}

function dimension(accountCode, projectCode, side) {
  return JSON.stringify([accountCode, projectCode, side]);
}

function sourceDimensions(payload) {
  if (!payload || Object.keys(payload).sort().join(',') !== 'currency,rows,sourceEventKey' ||
      payload.currency !== 'THB' || typeof payload.sourceEventKey !== 'string' ||
      payload.sourceEventKey.length !== 46 || !eventKey.test(payload.sourceEventKey) ||
      !Array.isArray(payload.rows) || payload.rows.length < 2 || payload.rows.length > batchLimit) return null;
  const rows = new Map();
  let difference = 0n;
  for (const row of payload.rows) {
    if (!row || Object.keys(row).sort().join(',') !== 'accountCode,projectCode,satang,side' ||
        typeof row.accountCode !== 'string' || !label.test(row.accountCode) || row.accountCode.trim() !== row.accountCode ||
        (row.projectCode !== null && (typeof row.projectCode !== 'string' ||
          !label.test(row.projectCode) || row.projectCode.trim() !== row.projectCode)) ||
        !['DEBIT', 'CREDIT'].includes(row.side) || typeof row.satang !== 'string' || !satang.test(row.satang) ||
        row.satang.trim() !== row.satang) return null;
    const amount = BigInt(row.satang);
    const key = dimension(row.accountCode, row.projectCode, row.side);
    if (rows.has(key) || amount < 1n || amount > 9223372036854775807n) return null;
    rows.set(key, amount);
    difference += row.side === 'DEBIT' ? amount : -amount;
  }
  return difference === 0n ? rows : null;
}

export async function reconcileOpeningBalance({ url, identity, companyCode, payload }) {
  if (typeof companyCode !== 'string' || !/^SYN_[A-Z0-9_]{1,46}$/.test(companyCode) ||
      companyCode.trim() !== companyCode) return hold('INTAKE_SCOPE_INVALID');
  const expected = sourceDimensions(payload);
  if (!expected) return hold('OPENING_BALANCE_SOURCE_INVALID');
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
        select: { lines: {
          take: batchLimit + 1, orderBy: { lineNo: 'asc' },
          select: { amountSatang: true, side: true, account: { select: { code: true } },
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
      return matches
        ? { status: 'SYNTHETIC_OPENING_BALANCE_RECONCILED', dimensionsMatched: expected.size,
          writeCount: 0, actualImport: false, productionAuthorized: false }
        : hold('OPENING_BALANCE_DIMENSION_MISMATCH');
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
    if (process.argv.length === 3) {
      result = await reconcileOpeningBalance({
        companyCode: process.argv[2], payload: await readIntakeJson(process.stdin),
        url: process.env.DATA_INTAKE_FIXTURE_DATABASE_URL, identity: process.env.DATA_INTAKE_FIXTURE_IDENTITY,
      });
    }
  } catch {}
  console.log(JSON.stringify(result));
  if (result.status === 'HOLD') process.exitCode = 1;
}
