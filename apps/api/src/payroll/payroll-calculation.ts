import { Prisma } from '@prisma/client';

import { correctionLines, fundChange, companyChange, type Correction } from './payroll-corrections';

// KOH-05. Company rules: HR source sections 7, 9 and 10, 27 October 2026, and DEC-049.
// Accountant-owned figures (OT multipliers, social security, fund, tax) are never defaulted here.
type Money = Prisma.Decimal;
const D = (value: Prisma.Decimal.Value) => new Prisma.Decimal(value), zero = D(0);
export const round = (value: Money) => value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
export const timeKinds = ['ABSENT', 'UNPAID_LEAVE', 'PAID_LEAVE', 'LATE', 'OT_WORKDAY', 'WORK_HOLIDAY', 'OT_HOLIDAY'] as const;
export type TimeKind = typeof timeKinds[number];
export const payComponents = ['BASE', 'POSITION', 'HOUSING_FOOD', 'TELEPHONE', 'VEHICLE_CARE', 'OT'] as const;
export type PayComponent = typeof payComponents[number];
export type PayRates = Readonly<{ baseRate: string; position: string; housingFood: string; telephone: string; vehicleCare: string; fundOpeningEmployee: string | null; fundOpeningCompany: string | null;
  // Up to which day the balance before ERP counts, and where it comes from.
  fundOpeningAsOf?: string | null; fundOpeningSource?: string | null }>;
export type PaySetting = Readonly<{ otWorkday: string; workHoliday: string; otHoliday: string; ssoEmployeePercent: string; ssoCompanyPercent: string; ssoMonthlyCap: string; ssoComponents: readonly PayComponent[];
  fundEmployeePercent: string; fundCompanyPercent: string; fundComponents: readonly PayComponent[] }>;
export type TimeEntry = Readonly<{ date: string; kind: TimeKind; minutes: number }>;
export type PayInput = Readonly<{ workedMinutes: number | null; timeNote: string | null; time: readonly TimeEntry[]; tax: string | null; priorSso: Readonly<{ employee: string; company: string }> | null;
  adjustments: readonly Readonly<{ amount: string; note: string }>[];
  // Corrected inputs of earlier paid periods; absent when there are none. latestRates: recalculate with the rates and settings approved since.
  corrections?: readonly Readonly<{ periodStart: string; note: string; latestRates?: true; input: PayInput }>[] }>;
export type PayFacts = Readonly<{ period: Readonly<{ start: string; end: string }>; basis: 'MONTHLY' | 'DAILY'; employedFrom: string; employedThrough: string | null; rates: PayRates; setting: PaySetting | null; input: PayInput;
  // Social security already taken for days 1-15 of the same work month; null when it is not known.
  firstHalfSso: Readonly<{ employee: string; company: string }> | null; fundBefore: Readonly<{ employee: string; company: string }>;
  corrections?: readonly Correction[] }>;

/** Section 9: overtime and lateness round differently. */
export function roundedMinutes(kind: 'OT' | 'LATE', minutes: number): number {
  const hours = Math.floor(minutes / 60) * 60, rest = minutes % 60;
  if (rest === 0) return hours;
  return hours + (kind === 'OT' ? rest < 30 ? 0 : rest < 56 ? 30 : 60 : rest < 36 ? 30 : 60);
}
const dayCount = (from: string, through: string) => through < from ? 0 : (Date.parse(through) - Date.parse(from)) / 86_400_000 + 1;

export function calculatePay(facts: PayFacts) {
  const { period, rates, setting, input } = facts, second = period.start.endsWith('-16'), monthly = facts.basis === 'MONTHLY', problems: string[] = [], warnings: string[] = [];
  const from = facts.employedFrom > period.start ? facts.employedFrom : period.start, through = facts.employedThrough && facts.employedThrough < period.end ? facts.employedThrough : period.end;
  const days = dayCount(from, through), full = days === dayCount(period.start, period.end), minutes = (kind: TimeKind) => input.time.filter(row => row.kind === kind).reduce((sum, row) => sum + row.minutes, 0);
  const rounded = (kind: TimeKind) => input.time.filter(row => row.kind === kind).reduce((sum, row) => sum + roundedMinutes(kind === 'LATE' ? 'LATE' : 'OT', row.minutes), 0);
  // A day is salary / 30 and 8 hours. The division is the last step, so an exact half satang still rounds up.
  const base = D(rates.baseRate), pay = (amount: number, multiplier: Prisma.Decimal.Value = 1) => base.times(amount).times(multiplier).div(monthly ? 30 * 480 : 480);
  const late = minutes('LATE'), lateRounded = rounded('LATE'), lost = minutes('ABSENT') + minutes('UNPAID_LEAVE'), worked = input.workedMinutes ?? 0;
  if (!full) warnings.push('PARTIAL_PERIOD_ALLOWANCES');
  if (!monthly && input.workedMinutes === null) problems.push('WORKED_TIME_MISSING');
  if (input.time.some(row => row.date < from || row.date > through)) problems.push('TIME_OUTSIDE_EMPLOYMENT');
  // Daily pay counts scheduled time, then takes off rounded lateness, so lateness is deducted once.
  const regular = round(monthly ? full ? base.div(2) : base.times(days).div(30) : pay(worked + late));
  const lines: { code: string; amount: Money }[] = [], add = (code: string, amount: Money) => { if (!amount.isZero()) lines.push({ code, amount: round(amount) }); };
  add('BASE', regular);
  if (!monthly) add('PAID_LEAVE', pay(minutes('PAID_LEAVE')));
  if (monthly) add('ABSENT', pay(lost).negated());
  add('LATE', pay(lateRounded).negated());
  const baseNet = lines.reduce((sum, line) => sum.plus(line.amount), zero);
  const allowance = { POSITION: monthly ? second ? zero : round(D(rates.position)) : round(D(rates.position).times(worked).div(480)), HOUSING_FOOD: round(D(rates.housingFood).div(2)),
    TELEPHONE: second ? round(D(rates.telephone)) : zero, VEHICLE_CARE: second ? round(D(rates.vehicleCare)) : zero };
  for (const [code, amount] of Object.entries(allowance)) add(code, amount);
  const ot = { OT_WORKDAY: rounded('OT_WORKDAY'), WORK_HOLIDAY: minutes('WORK_HOLIDAY'), OT_HOLIDAY: rounded('OT_HOLIDAY') };
  let otPay = zero;
  if (setting) for (const [code, amount, multiplier] of [['OT_WORKDAY', ot.OT_WORKDAY, setting.otWorkday], ['WORK_HOLIDAY', ot.WORK_HOLIDAY, setting.workHoliday], ['OT_HOLIDAY', ot.OT_HOLIDAY, setting.otHoliday]] as const) {
    const value = round(pay(amount, multiplier));
    otPay = otPay.plus(value);
    add(code, value);
  }
  for (const item of input.adjustments) add('ADJUSTMENT', D(item.amount));
  const corrections = facts.corrections ?? [];
  for (const line of corrections.flatMap(correctionLines)) add(line.code, D(line.amount));
  if (corrections.some(row => row.problems.length)) problems.push('CORRECTION_INCOMPLETE');
  if (corrections.some(row => !row.automatic && !row.changes.length)) problems.push('CORRECTION_NO_CHANGE');
  const wage: Record<PayComponent, Money> = { BASE: baseNet, ...allowance, OT: otPay }, of = (codes: readonly PayComponent[], percent: string) => {
    const sum = codes.reduce((total, code) => total.plus(wage[code]), zero);
    return sum.lte(0) ? zero : round(sum.times(percent).div(100));
  };
  const company = { sso: zero, fund: zero };
  let fundEmployee = zero;
  if (!setting) problems.push('SETTINGS_NOT_APPROVED');
  else {
    // The monthly limit covers both halves of the work month.
    const used = second && facts.employedFrom < period.start ? facts.firstHalfSso ?? input.priorSso : { employee: '0', company: '0' };
    if (!used) problems.push('FIRST_HALF_SSO_UNKNOWN');
    else {
      const cap = (percent: string, taken: string) => Prisma.Decimal.max(0, Prisma.Decimal.min(of(setting.ssoComponents, percent), D(setting.ssoMonthlyCap).minus(taken)));
      add('SSO', cap(setting.ssoEmployeePercent, used.employee).negated());
      company.sso = cap(setting.ssoCompanyPercent, used.company);
    }
    fundEmployee = of(setting.fundComponents, setting.fundEmployeePercent);
    company.fund = of(setting.fundComponents, setting.fundCompanyPercent);
    add('FUND', fundEmployee.negated());
  }
  if (input.tax === null) problems.push('TAX_MISSING');
  else add('TAX', D(input.tax).negated());
  const net = lines.reduce((sum, line) => sum.plus(line.amount), zero);
  if (net.isNegative()) problems.push('NEGATIVE_NET');
  const corrected = { employee: corrections.reduce((sum, row) => sum.plus(fundChange(row)), zero), company: corrections.reduce((sum, row) => sum.plus(companyChange(row).fund), zero) };
  const total = (before: string, opening: string | null, now: Money) => D(before).plus(opening ?? 0).plus(now).toFixed(2), fund = { employee: total(facts.fundBefore.employee, rates.fundOpeningEmployee, fundEmployee.plus(corrected.employee)), company: total(facts.fundBefore.company, rates.fundOpeningCompany, company.fund.plus(corrected.company)) };
  return { eligibleDays: days, workedMinutes: monthly ? null : input.workedMinutes, lateMinutes: lateRounded, absentMinutes: minutes('ABSENT'), unpaidLeaveMinutes: minutes('UNPAID_LEAVE'), paidLeaveMinutes: minutes('PAID_LEAVE'),
    overtime: Object.entries(ot).filter(([, value]) => value > 0).map(([kind, value]) => ({ kind, minutes: value })), hourlyRate: round(base.div(monthly ? 240 : 8)).toFixed(2),
    lines: lines.map(line => ({ code: line.code, amount: line.amount.toFixed(2) })), net: net.toFixed(2), sso: lines.find(line => line.code === 'SSO')?.amount.negated().toFixed(2) ?? '0.00',
    company: { sso: company.sso.toFixed(2), fund: company.fund.toFixed(2) }, fundEmployee: fundEmployee.toFixed(2),
    fund: { ...fund, total: D(fund.employee).plus(fund.company).toFixed(2), complete: rates.fundOpeningEmployee !== null && rates.fundOpeningCompany !== null }, problems, warnings, ...(corrections.length ? { corrections } : {}) };
}
export type PayResult = ReturnType<typeof calculatePay>;
