import { createHash } from 'node:crypto';
import type { CloseFacts } from './ledger-book-contract';

type Period = Readonly<{ id: string; startDate: Date; endDate: Date; closedAt: Date | null }>;
type ReviewRow = Readonly<{
  accountId: string; code: string; name: string; accountType: string; isActive: boolean;
  opening: string; debit: string; credit: string; closing: string;
}>;
type Review = Readonly<{
  companyId: string; period: Period; facts: CloseFacts; rows: readonly ReviewRow[];
  journalFingerprint: string; bankFingerprint: string;
}>;

/** Close authorization binds what the checker saw, not only its numerical totals.
 * The two opaque member fingerprints are built in the same scoped DB snapshot. */
export function closeReviewDigest(input: Review): string {
  const { companyId, period, facts, journalFingerprint, bankFingerprint } = input;
  const validPin = (value: string) => typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/u.test(value);
  if (!validPin(journalFingerprint) || !validPin(bankFingerprint)) throw new Error('LEDGER_CLOSE_EVIDENCE_INVALID');
  const rows = [...input.rows].sort((a, b) => a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0);
  if (new Set(rows.map(row => row.accountId)).size !== rows.length) throw new Error('LEDGER_CLOSE_EVIDENCE_INVALID');
  return createHash('sha256').update(JSON.stringify([
    'LEDGER_CLOSE_REVIEW_V2', companyId, period.id, period.startDate.toISOString(), period.endDate.toISOString(), period.closedAt?.toISOString() ?? null,
    [facts.periodOver, facts.earlierOpen, facts.movementsWaiting, facts.movementsHeld, facts.paymentsUnposted, facts.invoicesUnposted, facts.draftsUnposted,
      facts.balanced, facts.openingMissing, facts.bankMonthsChecked, facts.bankMonthsUnchecked],
    rows.map(row => [row.accountId, row.code, row.name, row.accountType, row.isActive, row.opening, row.debit, row.credit, row.closing]),
    journalFingerprint, bankFingerprint,
  ])).digest('hex');
}
