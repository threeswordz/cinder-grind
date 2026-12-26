import { attendanceClockCoverage } from '../hr/hr-payroll-draft-inputs';
import type { ApprovedTime } from '../payroll/payroll-approved-time';

// HR source section 18, reports 1 to 3. Recorded clock time and approved requests only: no rates, amounts or deductions.
export type MonthPerson = Readonly<{ id: string; employeeCode: string; employeeName: string; employmentForm: string; siteKind: string; place: string | null }>;
export type ClockLine = Readonly<{ employeeId: string; workDate: string; startMinute: number; endMinute: number }>;
export function monthDates(month: string) {
  const [year, number] = month.split('-').map(Number), end = new Date(Date.UTC(year!, number!, 0));
  return { start: month + '-01', half: month + '-16', end: end.toISOString().slice(0, 10) };
}
/** `leave` is null for site roles: they see people and time of their own sites, and nothing else. */
export function monthReport(people: readonly MonthPerson[], lines: readonly ClockLine[], approved: ReadonlyMap<string, readonly ApprovedTime[]>, withLeave: boolean) {
  const clock = new Map<string, Map<string, ClockLine[]>>();
  for (const line of lines) {
    const days = clock.get(line.employeeId) ?? new Map<string, ClockLine[]>();
    days.set(line.workDate, [...days.get(line.workDate) ?? [], line]); clock.set(line.employeeId, days);
  }
  const rows = people.map(person => {
    const days = [...clock.get(person.id)?.values() ?? []], items = approved.get(person.id) ?? [], overtime = items.filter(item => item.kind === 'OVERTIME'), leave: Record<string, number> = {};
    for (const item of items) if (item.kind === 'LEAVE') leave[item.leaveType ?? 'UNPAID'] = (leave[item.leaveType ?? 'UNPAID'] ?? 0) + item.minutes / 480;
    return { ...person, days: days.length, minutes: days.reduce((sum, day) => sum + attendanceClockCoverage(day).coveredMinutes, 0), overtimeMinutes: overtime.reduce((sum, item) => sum + item.minutes, 0),
      overtimeEstimated: overtime.some(item => !item.actual), leave: withLeave ? leave : null };
  });
  const groups = new Map<string, { place: string | null; employmentForm: string; count: number }>();
  for (const { place, employmentForm } of people) {
    const key = JSON.stringify([place, employmentForm]);
    groups.set(key, { place, employmentForm, count: (groups.get(key)?.count ?? 0) + 1 });
  }
  return { headcount: [...groups.values()].sort((a, b) => (a.place ?? '').localeCompare(b.place ?? '') || a.employmentForm.localeCompare(b.employmentForm)), rows };
}
