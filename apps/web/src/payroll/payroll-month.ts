import { amountOf, satang } from './payroll-compare';
import { lineLabel, type SummaryData } from './payroll-policy';
import { say, type Language } from './payroll-words';

type Head = { id: string; periodStart: string; state: string };

/** Months whose two halves are both approved, newest first. An unfinished month never goes to the accountant. */
export function finishedMonths<T extends Head>(runs: readonly T[]): { month: string; halves: [T, T] }[] {
  const at = (start: string) => runs.find(run => run.periodStart.slice(0, 10) === start && ['APPROVED', 'PAID'].includes(run.state));
  return [...new Set(runs.map(run => run.periodStart.slice(0, 7)))].sort().reverse().flatMap(month => {
    const first = at(month + '-01'), second = at(month + '-16');
    return first && second ? [{ month, halves: [first, second] as [T, T] }] : [];
  });
}

const cell = (value: string) => '"' + (/^[=+\-@\t\r]/.test(value) ? "'" : '') + value.replace(/"/g, '""') + '"';
const exact = (value: string) => { const amount = satang(value); if (amount === null) throw new Error('PAYROLL_MONTH_AMOUNT'); return amount; };

/**
 * HR source section 18: one row per person with the approved pay of the whole month worked. Every pay line is
 * kept, also one this screen has no name for, and each row must add up to the net pay or there is no file.
 */
export function monthCsv(month: string, halves: readonly SummaryData[], language: Language = 'en'): string {
  const t = say(language), sum = (values: readonly string[]) => values.reduce((total, value) => total + exact(value), 0n);
  if (halves.length !== 2 || halves[0]!.periodStart !== month + '-01' || halves[1]!.periodStart !== month + '-16') throw new Error('PAYROLL_MONTH_HALVES');
  const all = halves.flatMap(half => half.rows.map(row => ({ ...row, payDate: half.payDate }))), used = new Set(all.flatMap(row => row.lines.map(line => line.code)));
  const codes = [...Object.keys(lineLabel).filter(code => used.has(code)), ...[...used].filter(code => !(code in lineLabel)).sort()];
  const people = [...new Set(all.map(row => row.employeeId))].map(id => all.filter(row => row.employeeId === id)).sort((a, b) => a[0]!.employeeCode.localeCompare(b[0]!.employeeCode));
  return '\uFEFF' + [['Month', 'Employee code', 'Name', 'Pay dates', ...codes.map(code => lineLabel[code] ?? code), 'Net pay', 'Company social security', 'Company welfare fund'].map(label => cell(t(label))).join(','),
    ...people.map(rows => {
      const last = rows[rows.length - 1]!, amounts = codes.map(code => sum(rows.flatMap(row => row.lines.filter(line => line.code === code).map(line => line.amount)))), net = sum(rows.map(row => row.net));
      if (amounts.reduce((total, amount) => total + amount, 0n) !== net) throw new Error('PAYROLL_MONTH_TOTAL');
      return [cell(month), cell(last.employeeCode), cell(last.employeeName), cell(rows.map(row => row.payDate).join(' / ')), ...amounts.map(amountOf), amountOf(net), amountOf(sum(rows.map(row => row.company.sso))), amountOf(sum(rows.map(row => row.company.fund)))].join(',');
    })].join('\r\n');
}
