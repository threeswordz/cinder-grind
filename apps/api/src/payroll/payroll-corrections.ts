import { Prisma } from '@prisma/client';

// HR source section 11: an error found after payment is shown per person and period as old, new and
// difference, approved with the next payroll and paid there. The paid period itself never changes.
type Line = Readonly<{ code: string; amount: string }>;
export type Figures = Readonly<{ lines: readonly Line[]; net: string; sso: string; fundEmployee: string; company: Readonly<{ sso: string; fund: string }> }>;
// automatic: added by the system, not entered by HR.
export type Correction = Readonly<{ periodStart: string; note: string; latestRates?: true; automatic?: true; lineId: string; before: Figures; after: Figures; difference: string; changes: readonly Line[]; problems: readonly string[] }>;
const D = Prisma.Decimal, add = (values: readonly string[]) => values.reduce((sum, value) => sum.plus(value), new D(0));
const taken: Readonly<Record<string, string>> = { SSO: 'CORRECTION_SSO', FUND: 'CORRECTION_FUND', TAX: 'CORRECTION_TAX' };

/** One period's own figures, without corrections of other periods that were paid with it. */
export function figures(result: Figures): Figures {
  const lines = result.lines.filter(line => !line.code.startsWith('CORRECTION'));
  return { lines, net: add(lines.map(line => line.amount)).toFixed(2), sso: result.sso, fundEmployee: result.fundEmployee, company: { sso: result.company.sso, fund: result.company.fund } };
}
export function correct(periodStart: string, note: string, lineId: string, before: Figures, after: Figures, problems: readonly string[]): Correction {
  const of = (side: Figures, code: string) => add(side.lines.filter(line => line.code === code).map(line => line.amount));
  const changes = [...new Set([...before.lines, ...after.lines].map(line => line.code))].map(code => ({ code, amount: of(after, code).minus(of(before, code)).toFixed(2) })).filter(line => Number(line.amount) !== 0);
  return { periodStart, note, lineId, before, after, difference: new D(after.net).minus(before.net).toFixed(2), changes, problems };
}
/** Pay, social security, fund and tax stay apart so the accountant can see each one. */
export function correctionLines(row: Correction): Line[] {
  const totals = new Map<string, Prisma.Decimal>();
  for (const line of row.changes) { const code = taken[line.code] ?? 'CORRECTION'; totals.set(code, (totals.get(code) ?? new D(0)).plus(line.amount)); }
  return [...totals].map(([code, amount]) => ({ code, amount: amount.toFixed(2) }));
}
export const companyChange = (row: Correction) => ({ sso: new D(row.after.company.sso).minus(row.before.company.sso).toFixed(2), fund: new D(row.after.company.fund).minus(row.before.company.fund).toFixed(2) });
export const fundChange = (row: Correction) => new D(row.after.fundEmployee).minus(row.before.fundEmployee).toFixed(2);
