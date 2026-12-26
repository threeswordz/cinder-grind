import { Prisma } from '@prisma/client';

import type { PayResult } from './payroll-calculation';
import { companyChange, type Figures } from './payroll-corrections';

// HR source 4.3 (answer 66): wages, allowances and company contributions follow actual hours per Project.
export type WorkedTime = Readonly<{ projectId: string | null; minutes: number }>;
export type CostShare = Readonly<{ projectId: string | null; minutes: number; amount: string }>;
/** Pay before deductions taken from the employee, plus what the company adds. */
export function labourCost(result: PayResult): string {
  return labourCosts(result).reduce((sum, row) => sum.plus(row.cost), new Prisma.Decimal(0)).toFixed(2);
}
/** This period's own cost, then each corrected period's change, which belongs to the hours of that period. */
export function labourCosts(result: PayResult): { periodStart: string | null; cost: string }[] {
  return [{ periodStart: null, cost: costOf({ ...result, lines: result.lines.filter(line => !line.code.startsWith('CORRECTION')) }) },
    ...(result.corrections ?? []).map(row => ({ periodStart: row.periodStart, cost: costOf({ lines: row.changes, company: companyChange(row) }) }))];
}
function costOf(result: Pick<Figures, 'lines' | 'company'>): string {
  const withheld = ['SSO', 'FUND', 'TAX'];
  return result.lines.reduce((sum, line) => withheld.includes(line.code) ? sum : sum.plus(line.amount), new Prisma.Decimal(0)).plus(result.company.sso).plus(result.company.fund).toFixed(2);
}
/** Shares always add up to the exact cost; leftover satang go to the largest remainders. Null when no time is recorded. */
export function splitCost(cost: string, worked: readonly WorkedTime[]): CostShare[] | null {
  const totals = new Map<string | null, number>();
  for (const row of worked) totals.set(row.projectId, (totals.get(row.projectId) ?? 0) + row.minutes);
  const rows = [...totals].filter(([, minutes]) => minutes > 0).sort(([a], [b]) => (a ?? '').localeCompare(b ?? '')), all = rows.reduce((sum, [, minutes]) => sum + minutes, 0);
  if (!all) return null;
  const satang = BigInt(new Prisma.Decimal(cost).times(100).toFixed(0)), sign = satang < 0n ? -1n : 1n, size = satang * sign, whole = BigInt(all);
  const parts = rows.map(([projectId, minutes]) => ({ projectId, minutes, part: size * BigInt(minutes) / whole, rest: size * BigInt(minutes) % whole }));
  let left = size - parts.reduce((sum, row) => sum + row.part, 0n);
  for (const row of [...parts].sort((a, b) => a.rest === b.rest ? 0 : a.rest > b.rest ? -1 : 1)) { if (left === 0n) break; row.part += 1n; left -= 1n; }
  return parts.map(({ projectId, minutes, part }) => ({ projectId, minutes, amount: new Prisma.Decimal((part * sign).toString()).div(100).toFixed(2) }));
}
