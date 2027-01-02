import { Prisma } from '@prisma/client';

import { choice, day, integer, invalid, object, text, uuid } from '../hr/hr-input';
import { confirmedPayrollPeriod } from '../hr/hr-payroll-canonical-input';
import { payComponents, timeKinds, type PayInput, type PayRates, type PaySetting } from './payroll-calculation';

export const runActions = {
  SAVE: { permission: 'prepare', from: ['DRAFT'], to: 'DRAFT' }, REVIEW: { permission: 'prepare', from: ['DRAFT'], to: 'REVIEWED' },
  APPROVE: { permission: 'approve', from: ['REVIEWED'], to: 'APPROVED' }, RETURN: { permission: 'approve', from: ['REVIEWED', 'APPROVED'], to: 'DRAFT' },
  PAY: { permission: 'approve', from: ['APPROVED'], to: 'APPROVED' },
  // A payroll that was never approved can be cancelled by its preparer; it stays in history.
  CANCEL: { permission: 'prepare', from: ['DRAFT'], to: 'CANCELLED' },
  // A recorded transfer is reversed by a request with bank evidence and a second person's decision.
  REVERSE: { permission: 'approve', from: ['APPROVED', 'PAID'], to: 'APPROVED' }, REVERSAL_APPROVE: { permission: 'approve', from: ['APPROVED', 'PAID'], to: 'APPROVED' },
  REVERSAL_REJECT: { permission: 'approve', from: ['APPROVED', 'PAID'], to: 'APPROVED' },
} as const;
export type RunAction = keyof typeof runActions;
const amount = (value: unknown, signed = false) => typeof value === 'string' && (signed ? /^-?\d{1,10}(\.\d{1,2})?$/ : /^\d{1,10}(\.\d{1,2})?$/).test(value) ? new Prisma.Decimal(value).toFixed(2) : invalid();
const optional = (value: unknown) => value == null ? null : amount(value);
const rate = (value: unknown, maximum: number) => typeof value === 'string' && /^\d{1,3}(\.\d{1,4})?$/.test(value) && Number(value) <= maximum ? value : invalid();
const base = ['requestId', 'expectedVersion'], list = (value: unknown, maximum: number): unknown[] => Array.isArray(value) && value.length <= maximum ? value : invalid();

export function ratesInput(raw: unknown) {
  const v = object(raw, ['requestId', 'expectedVersion', 'effectiveFrom', 'baseRate', 'position', 'housingFood', 'telephone', 'vehicleCare', 'fundOpeningEmployee', 'fundOpeningCompany', 'fundOpeningAsOf', 'fundOpeningSource']);
  const rates: PayRates = { baseRate: amount(v.baseRate), position: amount(v.position), housingFood: amount(v.housingFood), telephone: amount(v.telephone), vehicleCare: amount(v.vehicleCare),
    fundOpeningEmployee: optional(v.fundOpeningEmployee), fundOpeningCompany: optional(v.fundOpeningCompany) };
  if (rates.baseRate === '0.00') invalid();
  // Owner decision of 17 November 2026: a balance from before ERP records its cutoff and its source.
  const opened = rates.fundOpeningEmployee !== null || rates.fundOpeningCompany !== null, asOf = v.fundOpeningAsOf == null ? null : day(v.fundOpeningAsOf), source = v.fundOpeningSource == null ? null : text(v.fundOpeningSource, 500);
  if (opened !== (asOf !== null) || opened !== (source !== null) || asOf && asOf.getTime() > Date.now() + 7 * 3_600_000) invalid();
  return { requestId: uuid(v.requestId), expectedVersion: integer(v.expectedVersion), effectiveFrom: day(v.effectiveFrom), rates: opened ? { ...rates, fundOpeningAsOf: asOf!.toISOString().slice(0, 10), fundOpeningSource: source } : rates };
}
export function settingInput(raw: unknown) {
  const v = object(raw, ['requestId', 'expectedVersion', 'effectiveFrom', 'accountantReference', 'values']);
  const x = object(v.values, ['otWorkday', 'workHoliday', 'otHoliday', 'ssoEmployeePercent', 'ssoCompanyPercent', 'ssoMonthlyCap', 'ssoComponents', 'fundEmployeePercent', 'fundCompanyPercent', 'fundComponents']);
  const parts = (value: unknown) => { const rows = list(value, payComponents.length).map(item => choice(item, payComponents)); return new Set(rows).size === rows.length ? rows : invalid(); };
  const values: PaySetting = { otWorkday: rate(x.otWorkday, 10), workHoliday: rate(x.workHoliday, 10), otHoliday: rate(x.otHoliday, 10), ssoEmployeePercent: rate(x.ssoEmployeePercent, 100), ssoCompanyPercent: rate(x.ssoCompanyPercent, 100),
    ssoMonthlyCap: amount(x.ssoMonthlyCap), ssoComponents: parts(x.ssoComponents), fundEmployeePercent: rate(x.fundEmployeePercent, 100), fundCompanyPercent: rate(x.fundCompanyPercent, 100), fundComponents: parts(x.fundComponents) };
  const effectiveFrom = day(v.effectiveFrom);
  if (![1, 16].includes(effectiveFrom.getUTCDate())) invalid();
  return { requestId: uuid(v.requestId), expectedVersion: integer(v.expectedVersion), effectiveFrom, accountantReference: text(v.accountantReference, 500), values };
}
export function decisionInput(raw: unknown) {
  const v = object(raw, ['requestId', 'decision', 'reason']), decision = choice(v.decision, ['APPROVE', 'ACKNOWLEDGE', 'REJECT'] as const);
  if ((decision === 'REJECT') !== (v.reason != null)) invalid();
  return { requestId: uuid(v.requestId), decision, reason: v.reason == null ? null : text(v.reason) };
}
export function startInput(raw: unknown) {
  const v = object(raw, ['requestId', 'periodStart']), start = day(v.periodStart);
  if (![1, 16].includes(start.getUTCDate())) invalid();
  return { requestId: uuid(v.requestId), periodStart: start };
}
export const emptyInput: PayInput = { workedMinutes: null, timeNote: null, time: [], tax: null, priorSso: null, adjustments: [] };
const figures = ['workedMinutes', 'timeNote', 'time', 'tax', 'priorSso', 'adjustments'];
function lineInput(raw: unknown, period: { start: string; end: string }) {
  const { employeeId, corrections, ...rest } = object(raw, ['employeeId', 'corrections', ...figures]), input = payInput(rest, period);
  const rows = corrections == null ? [] : list(corrections, 6).map(item => {
    const row = object(item, ['periodStart', 'note', 'latestRates', ...figures]), start = day(row.periodStart).toISOString().slice(0, 10), { periodStart: _, note, latestRates, ...values } = row;
    if (!/-(01|16)$/.test(start) || start >= period.start || latestRates != null && typeof latestRates !== 'boolean') invalid();
    return { periodStart: start, note: text(note), ...(latestRates ? { latestRates: true as const } : {}), input: payInput(values, confirmedPayrollPeriod(start)) };
  }).sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  if (new Set(rows.map(row => row.periodStart)).size !== rows.length) invalid();
  return { employeeId: uuid(employeeId), input: rows.length ? { ...input, corrections: rows } : input };
}
function payInput(raw: unknown, period: { start: string; end: string }): PayInput {
  const v = object(raw, figures);
  const time = list(v.time, 200).map(item => {
    const row = object(item, ['date', 'kind', 'minutes']), date = day(row.date).toISOString().slice(0, 10), minutes = integer(row.minutes, 1);
    return date < period.start || date > period.end || minutes > 1440 ? invalid() : { date, kind: choice(row.kind, timeKinds), minutes };
  }).sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
  if (new Set(time.map(row => row.date + row.kind)).size !== time.length) invalid();
  const worked = v.workedMinutes == null ? null : integer(v.workedMinutes), prior = v.priorSso == null ? null : object(v.priorSso, ['employee', 'company']);
  if (worked !== null && worked > 16 * 1440) invalid();
  return { workedMinutes: worked, timeNote: v.timeNote == null ? null : text(v.timeNote), time, tax: optional(v.tax), priorSso: prior && { employee: amount(prior.employee), company: amount(prior.company) },
    adjustments: list(v.adjustments, 20).map(item => { const row = object(item, ['amount', 'note']), value = amount(row.amount, true); return Number(value) === 0 ? invalid() : { amount: value, note: text(row.note) }; }) };
}
/** SAVE with no lines prepares every missing or out-of-date person from the current records. */
export function runCommand(action: RunAction, raw: unknown, period: { start: string; end: string }) {
  const fields = { SAVE: ['lines'], REVIEW: [], APPROVE: ['substitution'], RETURN: ['reason'], PAY: ['payments'], CANCEL: ['reason'],
    REVERSE: ['paymentId', 'reason', 'evidenceReference', 'evidenceDate'], REVERSAL_APPROVE: ['reversalId'], REVERSAL_REJECT: ['reversalId', 'note'] } satisfies Record<RunAction, string[]>;
  const v = object(raw, [...base, ...fields[action]]);
  const reversal = action === 'REVERSE' ? { paymentId: uuid(v.paymentId), reason: text(v.reason), evidenceReference: text(v.evidenceReference, 200), evidenceDate: day(v.evidenceDate) } : null;
  const decision = action === 'REVERSAL_APPROVE' || action === 'REVERSAL_REJECT' ? { reversalId: uuid(v.reversalId), note: action === 'REVERSAL_REJECT' ? text(v.note) : null } : null;
  const lines = action === 'SAVE' ? list(v.lines, 200).map(row => lineInput(row, period)) : [], payments = action === 'PAY' ? list(v.payments, 1000).map(item => {
    const row = object(item, ['employeeId', 'amount', 'paidOn', 'reference']), value = amount(row.amount);
    return value === '0.00' ? invalid() : { employeeId: uuid(row.employeeId), amount: value, paidOn: day(row.paidOn), reference: text(row.reference, 200) };
  }) : [];
  for (const rows of [lines, payments]) if (new Set(rows.map(row => row.employeeId)).size !== rows.length) invalid();
  if (action === 'PAY' && !payments.length) invalid();
  const s = v.substitution == null ? null : object(v.substitution, ['reason', 'from', 'through']), substitution = s && { reason: text(s.reason), from: day(s.from), through: day(s.through) };
  if (substitution && substitution.through < substitution.from) invalid();
  return { requestId: uuid(v.requestId), expectedVersion: integer(v.expectedVersion, 1), reason: action === 'RETURN' || action === 'CANCEL' ? text(v.reason) : null, lines, payments, substitution, reversal, decision };
}
