import type { Prisma } from '@prisma/client';
import { isCanonicalPayrollId } from './hr-payroll-canonical-input';

export type SyntheticPayrollGlSelection = Readonly<{
  periodId: string;
  ruleId: string;
  fixtureDate: string;
}>;

function fixtureDay(value: string) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

// Called inside the owned, read-only payroll transaction after Company and
// source authorization. The date is supplied fixture evidence.
export async function readSyntheticPayrollGlReviewSource(
  tx: Prisma.TransactionClient,
  companyId: string,
  selection: SyntheticPayrollGlSelection,
) {
  if (process.env.NODE_ENV !== 'test' || !selection || !isCanonicalPayrollId(companyId) ||
      !isCanonicalPayrollId(selection.periodId) || !isCanonicalPayrollId(selection.ruleId)) return null;
  const date = fixtureDay(selection.fixtureDate);
  if (!date) return null;

  const period = await tx.glPeriod.findFirst({
    where: { id: selection.periodId, companyId, closedAt: null, startDate: { lte: date }, endDate: { gte: date } },
    select: { id: true, startDate: true, endDate: true },
  });
  if (!period) return null;
  const revision = await tx.glRuleRevision.findFirst({
    where: { id: selection.ruleId, companyId, sourceType: 'SYNTHETIC_GENERAL', evidenceReference: 'DISPOSABLE_NATIVE_TEST_ONLY' },
    select: { id: true, ruleCode: true, version: true, syntheticMapping: true },
  });
  if (!revision || !/^SYNTHETIC(?:-[A-Z0-9-]+)?$/.test(revision.ruleCode) || revision.version < 1) return null;

  const mapping = revision.syntheticMapping;
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) || Object.keys(mapping).length !== 2 ||
      !Array.isArray(mapping.debitAccountIds) || !Array.isArray(mapping.creditAccountIds)) return null;
  const debitAccountIds = mapping.debitAccountIds.filter(isCanonicalPayrollId).sort();
  const credits = mapping.creditAccountIds.filter(isCanonicalPayrollId);
  const [creditAccountId] = credits;
  if (!debitAccountIds.length || debitAccountIds.length > 1000 || debitAccountIds.length !== mapping.debitAccountIds.length ||
      credits.length !== 1 || mapping.creditAccountIds.length !== 1 || !creditAccountId) return null;
  const ids = new Set([...debitAccountIds, creditAccountId]);
  if (ids.size !== debitAccountIds.length + 1) return null;

  const accounts = await tx.glAccount.findMany({
    where: { companyId, id: { in: [...ids] }, isActive: true },
    select: { id: true, code: true, accountType: true },
    orderBy: { id: 'asc' },
  });
  if (accounts.length !== ids.size || !accounts.every(account => /^SYN-[A-Z0-9-]+$/.test(account.code))) return null;
  return {
    rule: { id: revision.id, debitAccountIds, creditAccountId },
    pin: [companyId, period.id, period.startDate, period.endDate, selection.fixtureDate,
      revision.id, revision.ruleCode, revision.version, debitAccountIds, creditAccountId, accounts],
  };
}
