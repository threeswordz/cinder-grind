/** ACC09: supplier and expense payments go out on the 15th and at month end, with documents complete 7 working days before.
 * Owner decision, 26 December 2026: when that day is not a working day, pay on the working day before.
 * Working days come only from the company calendar; nothing is assumed when it is missing. */
export type WorkCalendar = Readonly<{ weekdays: readonly { weekdayNo: number; isWorking: boolean }[]; exceptions: readonly { exceptionDate: Date; isWorkingOverride: boolean }[] }>;
export type PayDate = Readonly<{ nominal: string; payOn: string; documentsBy: string }>;
const DAY = 86_400_000, NOTICE = 7, iso = (at: number) => new Date(at).toISOString().slice(0, 10);

export function workingDays(calendar: WorkCalendar) {
  const week = new Map(calendar.weekdays.map(d => [d.weekdayNo, d.isWorking])), changed = new Map(calendar.exceptions.map(d => [iso(d.exceptionDate.getTime()), d.isWorkingOverride]));
  if (![...week.values()].some(Boolean) || week.size !== 7) return null;
  const works = (at: number) => changed.get(iso(at)) ?? week.get(WEEKDAY(at))!;
  /** The latest working day on or before a date; null if a whole month has none. */
  const back = (at: number): number | null => { for (let i = 0; i < 31; i++) if (works(at - i * DAY)) return at - i * DAY; return null; };
  return { back };
}
const WEEKDAY = (at: number) => new Date(at).getUTCDay() || 7;

/** The two payment dates of a month (month is 1 to 12). */
export function payDates(calendar: WorkCalendar, year: number, month: number): PayDate[] | null {
  const days = workingDays(calendar);
  if (!days) return null;
  const rows = [Date.UTC(year, month - 1, 15), Date.UTC(year, month, 0)].map(nominal => {
    const payOn = days.back(nominal);
    let documentsBy = payOn;
    for (let i = 0; i < NOTICE && documentsBy !== null; i++) documentsBy = days.back(documentsBy - DAY);
    return payOn === null || documentsBy === null ? null : { nominal: iso(nominal), payOn: iso(payOn), documentsBy: iso(documentsBy) };
  });
  return rows.every(row => row !== null) ? rows : null;
}
export function isPayDate(calendar: WorkCalendar, date: string): boolean | null {
  const rows = payDates(calendar, Number(date.slice(0, 4)), Number(date.slice(5, 7)));
  return rows && rows.some(row => row.payOn === date);
}
export function upcomingPayDates(calendar: WorkCalendar, today: string, count = 6): PayDate[] | null {
  const found: PayDate[] = [], year = Number(today.slice(0, 4)), month = Number(today.slice(5, 7));
  for (let i = 0; found.length < count; i++) {
    const rows = payDates(calendar, year + Math.floor((month - 1 + i) / 12), (month - 1 + i) % 12 + 1);
    if (!rows) return null;
    found.push(...rows.filter(row => row.payOn >= today));
  }
  return found.slice(0, count);
}
/** The first payment date whose document deadline this item met. */
export const payDateFor = (dates: readonly PayDate[], readyOn: string) => dates.find(row => row.documentsBy >= readyOn)?.payOn ?? null;
