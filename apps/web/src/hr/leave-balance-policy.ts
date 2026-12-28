export type Balance = { kind: 'ANNUAL' | 'PERSONAL'; eligibleFrom: string; halfDays: number; usedHalfDays: number; remainingHalfDays: number; excessHalfDays: number };
export type PersonBalance = { id: string; employeeCode: string; employeeName: string; waiting: number; status: 'HELD' | 'REVIEW_ONLY'; holds: string[]; balances: Balance[] | null; paid?: PaidUse[] };
export type PaidUse = { kind: 'SICK' | 'MATERNITY'; usedHalfDays: number; paidHalfDays: number; beyondHalfDays: number };
const kinds = { ANNUAL: 'Annual leave', PERSONAL: 'Personal leave' } as const;
const holdText: Readonly<Record<string, string>> = { EMPLOYMENT_START_UNRESOLVED: 'the start date differs between records', NOT_EMPLOYED_IN_YEAR: 'not employed in this year', LEAVING_YEAR_RULE_MISSING: 'employment ends this year and that rule is not confirmed',
  LEAVE_TYPE_UNCLASSIFIED: 'an approved request has an unknown leave type', LEAVE_DAY_CONFLICT: 'the same leave time was approved twice', LEAVE_OUTSIDE_EMPLOYMENT: 'approved leave falls outside the employment dates' };
export const daysText = (halfDays: number) => Math.floor(halfDays / 2) + (halfDays % 2 ? '.5' : '') + (halfDays === 2 ? ' day' : ' days');
const paidKinds = { SICK: 'Sick leave', MATERNITY: 'Maternity leave' } as const;
/** Sick and maternity days do not depend on the start date, so they show even when the other balances are held. */
const paidLines = (rows: readonly PaidUse[] = []) => rows.map(b => paidKinds[b.kind] + ': ' + daysText(b.usedHalfDays) + ' used of ' + daysText(b.paidHalfDays) + ' paid a year'
  + (b.beyondHalfDays ? '. ' + daysText(b.beyondHalfDays) + ' beyond the paid days: check the pay entry' : ''));
/** One line per leave type, or why no figure can be shown. */
export function balanceLines(row: PersonBalance): string[] {
  const waiting = row.waiting ? [row.waiting + (row.waiting === 1 ? ' request' : ' requests') + ' waiting for approval, not deducted yet'] : [];
  if (!row.balances) return ['No balance shown: ' + row.holds.map(hold => holdText[hold] ?? 'HR must check the record').join('; ') + '.', ...paidLines(row.paid), ...waiting];
  return [...row.balances.map(b => kinds[b.kind] + ': ' + daysText(b.remainingHalfDays) + ' left of ' + daysText(b.halfDays) + ' (' + daysText(b.usedHalfDays) + ' used)' + (b.halfDays ? '' : ', available from ' + b.eligibleFrom)
    + (b.excessHalfDays ? '. ' + daysText(b.excessHalfDays) + ' over the allowance: send a separate unpaid leave request' : '')), ...paidLines(row.paid), ...waiting];
}
