import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

import type { ApprovedTime } from './payroll-approved-time';

export type PaymentState = 'UNPAID' | 'PARTIAL' | 'PAID';
export type Settlement = Readonly<{ paid: string; outstanding: string; state: PaymentState }>;
/** What one person was sent against that person's own approved net. Nobody else's transfer counts. */
export function settlement(net: string, amounts: readonly string[]): Settlement {
  const paid = amounts.reduce((sum, amount) => sum.plus(amount), new Prisma.Decimal(0)), outstanding = new Prisma.Decimal(net).minus(paid);
  return { paid: paid.toFixed(2), outstanding: outstanding.toFixed(2), state: outstanding.lte(0) ? 'PAID' : paid.isZero() ? 'UNPAID' : 'PARTIAL' };
}

export type ClockTime = Readonly<{ date: string; projectId: string | null; startMinute: number; endMinute: number }>;
/**
 * Fingerprint of the submitted attendance and approved requests one calculation was made from. It is kept inside the
 * encrypted line, so a later change is noticed even when a note explains a difference or the totals stay the same.
 * A change that is still waiting for approval is not an approved input and does not count.
 */
export function timeEvidence(attendance: readonly ClockTime[], approved: readonly ApprovedTime[]): string {
  const rows = (values: readonly (readonly (string | number | boolean | null)[])[]) => values.map(value => JSON.stringify(value)).sort();
  return createHash('sha256').update(JSON.stringify([rows(attendance.map(row => [row.date, row.projectId, row.startMinute, row.endMinute])),
    rows(approved.map(row => [row.date, row.kind, row.leaveType, row.minutes, row.actual]))])).digest('hex');
}
