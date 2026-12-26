import type { PayInput } from './payroll-calculation';

// HR source 8.2 and 13: approved requests are shown to HR, who enters the pay treatment. Nothing here decides
// whether leave is paid or which overtime rate applies, and overtime is paid on actual time, not requested time.
export type RequestVersion = Readonly<{ version: number; operation: string; state: string; leaveType: string | null;
  days: readonly Readonly<{ date: string; leavePortion: string | null; requestedMinutes: number | null; actualMinutes: number | null }>[] }>;
export type WorkRequest = Readonly<{ employeeId: string; kind: string; revisions: readonly RequestVersion[] }>;
export type ApprovedTime = Readonly<{ date: string; kind: 'LEAVE' | 'OVERTIME'; leaveType: string | null; minutes: number; actual: boolean; changeWaiting: boolean }>;

/** The latest approved version counts, unless it is a cancellation. A later version still waiting is only flagged. */
export function approvedTime(requests: readonly WorkRequest[], start: string, end: string): Map<string, ApprovedTime[]> {
  const people = new Map<string, ApprovedTime[]>();
  for (const request of requests) {
    const newest = (rows: readonly RequestVersion[]) => rows.reduce<RequestVersion | null>((best, row) => !best || row.version > best.version ? row : best, null);
    const approved = newest(request.revisions.filter(row => row.state === 'APPROVED')), last = newest(request.revisions);
    if (!approved || approved.operation === 'CANCELLATION') continue;
    const items = approved.days.filter(day => day.date >= start && day.date <= end).map((day): ApprovedTime => ({ date: day.date, kind: request.kind === 'LEAVE' ? 'LEAVE' : 'OVERTIME', leaveType: approved.leaveType,
      minutes: request.kind === 'LEAVE' ? day.leavePortion === 'FULL_DAY' ? 480 : 240 : day.actualMinutes ?? day.requestedMinutes ?? 0, actual: request.kind === 'LEAVE' || day.actualMinutes !== null,
      changeWaiting: last !== approved && ['SUBMITTED', 'RETURNED'].includes(last!.state) }));
    if (items.length) people.set(request.employeeId, [...people.get(request.employeeId) ?? [], ...items].sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind)));
  }
  return people;
}

/** True when an approved day is missing from the payroll entry or has different minutes. */
export function approvedTimeDiffers(items: readonly ApprovedTime[], input: PayInput): boolean {
  const kinds = { LEAVE: ['PAID_LEAVE', 'UNPAID_LEAVE'], OVERTIME: ['OT_WORKDAY', 'WORK_HOLIDAY', 'OT_HOLIDAY'] } as const;
  return items.some(item => {
    const same = items.filter(row => row.date === item.date && row.kind === item.kind), due = same.reduce((sum, row) => sum + row.minutes, 0);
    const entered = input.time.filter(row => row.date === item.date && (kinds[item.kind] as readonly string[]).includes(row.kind)).reduce((sum, row) => sum + row.minutes, 0);
    // Section 8.2: without recorded actual time HR may enter less than requested; more, or none, needs a reason.
    return same.every(row => row.actual) ? entered !== due : entered === 0 || entered > due;
  });
}
