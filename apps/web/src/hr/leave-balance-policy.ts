export type Balance = { kind: 'ANNUAL' | 'PERSONAL'; eligibleFrom: string; halfDays: number; usedHalfDays: number; remainingHalfDays: number; excessHalfDays: number };
export type PersonBalance = { id: string; employeeCode: string; employeeName: string; waiting: number; status: 'HELD' | 'REVIEW_ONLY'; holds: string[]; balances: Balance[] | null };
const kinds = { ANNUAL: 'Annual leave', PERSONAL: 'Personal leave' } as const;
const holdText: Readonly<Record<string, string>> = { EMPLOYMENT_START_UNRESOLVED: 'the start date differs between records', NOT_EMPLOYED_IN_YEAR: 'not employed in this year', LEAVING_YEAR_RULE_MISSING: 'employment ends this year and that rule is not confirmed',
  LEAVE_TYPE_UNCLASSIFIED: 'an approved request has an unknown leave type', LEAVE_DAY_CONFLICT: 'the same leave time was approved twice', LEAVE_OUTSIDE_EMPLOYMENT: 'approved leave falls outside the employment dates' };
export const daysText = (halfDays: number) => Math.floor(halfDays / 2) + (halfDays % 2 ? '.5' : '') + (halfDays === 2 ? ' day' : ' days');
/** One line per leave type, or why no figure can be shown. */
export function balanceLines(row: PersonBalance): string[] {
  const waiting = row.waiting ? [row.waiting + (row.waiting === 1 ? ' request' : ' requests') + ' waiting for approval, not deducted yet'] : [];
  if (!row.balances) return ['No balance shown: ' + row.holds.map(hold => holdText[hold] ?? 'HR must check the record').join('; ') + '.', ...waiting];
  return [...row.balances.map(b => kinds[b.kind] + ': ' + daysText(b.remainingHalfDays) + ' left of ' + daysText(b.halfDays) + ' (' + daysText(b.usedHalfDays) + ' used)' + (b.halfDays ? '' : ', available from ' + b.eligibleFrom)
    + (b.excessHalfDays ? '. ' + daysText(b.excessHalfDays) + ' over the allowance: send a separate unpaid leave request' : '')), ...waiting];
}
