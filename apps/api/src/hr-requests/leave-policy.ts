// Owner decisions, 17 November 2026, section 2 (stated company policy). The people deciding are told; nothing is refused,
// and whether a day is paid stays HR's entry in payroll.
export const paidDaysPerYear = { SICK: 30, MATERNITY: 98 } as const;
export type PaidLeave = keyof typeof paidDaysPerYear;
export type LeaveNote = 'CERTIFICATE_NEEDED' | 'AFTER_FIRST_DAY' | 'SHORT_NOTICE' | 'ENTERED_LATE';

const daysAfter = (first: string, entered: string) => Math.round((Date.parse(entered + 'T00:00:00Z') - Date.parse(first + 'T00:00:00Z')) / 86_400_000);
/** Each requested day with the day it first reached the ERP (Bangkok), so days added later are judged from when they were added. */
export function leaveNotes(leaveType: string | null, days: readonly Readonly<{ date: string; enteredOn: string }>[]): LeaveNote[] {
  if (!days.length) return [];
  const late = Math.max(...days.map(d => daysAfter(d.date, d.enteredOn))), shortNotice = late > -7, notes: LeaveNote[] = [];
  if (leaveType === 'SICK') notes.push('CERTIFICATE_NEEDED');
  // Unpaid leave of one or two days may be told that day; anything longer, and maternity, needs seven days.
  const brief = leaveType === 'UNPAID' && days.length <= 2;
  if ((leaveType === 'SICK' || brief) && late > 0) notes.push('AFTER_FIRST_DAY');
  if ((leaveType === 'MATERNITY' || leaveType === 'UNPAID' && !brief) && shortNotice) notes.push('SHORT_NOTICE');
  // "Should not exceed two days from the first day absent, including holidays."
  if (late > 2) notes.push('ENTERED_LATE');
  return notes;
}

/** Approved sick and maternity days of one year against the paid days the policy states. */
export function paidLeaveUse(approved: readonly Readonly<{ workDate: string; leaveType: string | null; portion: string | null }>[], year: number) {
  return (Object.keys(paidDaysPerYear) as PaidLeave[]).map(kind => {
    // Bit 1 is the morning, bit 2 the afternoon, so a time recorded twice counts once.
    const slots = new Map<string, number>();
    for (const day of approved) if (day.leaveType === kind && day.workDate.startsWith(year + '-')) slots.set(day.workDate, (slots.get(day.workDate) ?? 0) | (day.portion === 'HALF_AM' ? 1 : day.portion === 'HALF_PM' ? 2 : 3));
    const usedHalfDays = [...slots.values()].reduce((sum, slot) => sum + (slot === 3 ? 2 : 1), 0), paidHalfDays = paidDaysPerYear[kind] * 2;
    return { kind, usedHalfDays, paidHalfDays, beyondHalfDays: Math.max(0, usedHalfDays - paidHalfDays) };
  });
}
