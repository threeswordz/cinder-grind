import { say, type Say } from './payroll-words';

export type RunState = 'DRAFT' | 'REVIEWED' | 'APPROVED' | 'PAID' | 'CANCELLED';
export type Reversal = { id: string; state: 'REQUESTED' | 'APPROVED' | 'REJECTED'; evidenceDate: string; reason: string; evidenceReference: string; requestedBy: { id: string; displayName: string }; decidedBy: { id: string; displayName: string } | null; note: string | null };
export const reversalLabel: Readonly<Record<Reversal['state'], string>> = { REQUESTED: 'Reversal waiting for a second person', APPROVED: 'Reversed', REJECTED: 'Reversal rejected' };
export type TimeRow = { date: string; kind: string; minutes: string };
export type LineForm = { hours: string; timeNote: string; time: TimeRow[]; tax: string; priorEmployee: string; priorCompany: string; adjustments: { amount: string; note: string }[] };
export type LineInput = { workedMinutes: number | null; timeNote: string | null; time: { date: string; kind: string; minutes: number }[]; tax: string | null; priorSso: { employee: string; company: string } | null; adjustments: { amount: string; note: string }[];
  corrections?: { periodStart: string; note: string; latestRates?: boolean; input: LineInput }[] };
/** An earlier period this person was fully paid for. Other people's transfers in the same payroll do not count. */
export type PaidPeriod = { periodStart: string; periodEnd: string; daily: boolean; input: LineInput; net: string;
  /** Rates or settings approved after this period was paid also cover it. */ newRates: boolean };
/** An earlier period this person is still owed money for; it cannot be corrected until that is transferred. */
export type UnpaidPeriod = { periodStart: string; periodEnd: string; paid: string; outstanding: string };
export type PaymentState = 'UNPAID' | 'PARTIAL' | 'PAID';
export const paymentLabel: Readonly<Record<PaymentState, string>> = { UNPAID: 'Not paid yet', PARTIAL: 'Partly paid', PAID: 'Paid' };
export type FixForm = { periodStart: string; note: string; latestRates: boolean; form: LineForm };
type FixBody = LineInput & { periodStart: string; note: string; latestRates?: true };
export const stateLabel: Readonly<Record<RunState, string>> = { DRAFT: 'Being prepared', REVIEWED: 'Waiting for approval', APPROVED: 'Approved, to be transferred', PAID: 'Paid', CANCELLED: 'Cancelled' };
export const actionLabel: Readonly<Record<string, string>> = { START: 'started', SAVE: 'saved', REVIEW: 'sent for approval', APPROVE: 'approved', RETURN: 'returned', PAY: 'transfers recorded', CANCEL: 'cancelled', REVERSE: 'reversal asked', REVERSAL_APPROVE: 'reversal approved', REVERSAL_REJECT: 'reversal rejected' };
export const rateState: Readonly<Record<string, string>> = { SUBMITTED: 'Waiting for approval', APPROVED: 'Waiting for finance to acknowledge', ACKNOWLEDGED: 'In use', REJECTED: 'Rejected' };
export const timeLabel: Readonly<Record<string, string>> = { ABSENT: 'Absent', UNPAID_LEAVE: 'Unpaid leave', PAID_LEAVE: 'Paid leave', LATE: 'Late', OT_WORKDAY: 'Overtime, working day', WORK_HOLIDAY: 'Work on a holiday', OT_HOLIDAY: 'Overtime on a holiday' };
export const componentLabel: Readonly<Record<string, string>> = { BASE: 'Basic pay', POSITION: 'Position allowance', HOUSING_FOOD: 'Housing and food', TELEPHONE: 'Telephone', VEHICLE_CARE: 'Vehicle care', OT: 'Overtime' };
export const lineLabel: Readonly<Record<string, string>> = { ...componentLabel, ...timeLabel, SSO: 'Social security', FUND: 'Employee welfare fund', TAX: 'Withholding tax', ADJUSTMENT: 'Adjustment',
  CORRECTION: 'Correction of an earlier period', CORRECTION_SSO: 'Correction: social security', CORRECTION_FUND: 'Correction: employee welfare fund', CORRECTION_TAX: 'Correction: withholding tax' };
export const problemLabel: Readonly<Record<string, string>> = { RATES_NOT_APPROVED: 'Pay rates are not approved yet', NOT_PREPARED: 'Not calculated yet', OUT_OF_DATE: 'Attendance, approved requests, rates or settings changed; calculate again', NOT_EMPLOYED: 'Not employed in this period',
  WORKED_TIME_MISSING: 'Enter hours worked', TIME_NOTE_MISSING: 'Hours differ from attendance; add a note', APPROVED_TIME_DIFFERS: 'Approved leave or overtime is not entered the same way; enter it or add a note', SETTINGS_NOT_APPROVED: 'Accountant settings are not approved yet', FIRST_HALF_SSO_UNKNOWN: 'Social security for days 1–15 is not known yet',
  TIME_OUTSIDE_EMPLOYMENT: 'Absence, leave or overtime is dated outside the employment', SECOND_HALF_NOT_TRANSFERRED: 'This correction also changes social security for day 16 to month end; transfer that period first',
  TAX_MISSING: 'Enter withholding tax, even if it is 0', NEGATIVE_NET: 'Net pay is below zero', CORRECTION_INCOMPLETE: 'A correction still misses figures, such as tax or hours', CORRECTION_NO_CHANGE: 'A correction changes nothing; correct its figures or remove it', PARTIAL_PERIOD_ALLOWANCES: 'Worked part of the period; check the allowances' };
/** Thai payslip wording. */
export const thaiLine: Readonly<Record<string, string>> = { BASE: 'เงินเดือน/ค่าแรง', POSITION: 'ค่าตำแหน่ง', HOUSING_FOOD: 'ค่าที่พัก–ค่าอาหาร', TELEPHONE: 'ค่าโทรศัพท์', VEHICLE_CARE: 'ค่าดูแลรถ', PAID_LEAVE: 'ค่าแรงวันลาที่ได้รับค่าจ้าง',
  ABSENT: 'หักขาดงาน/ลาไม่รับค่าจ้าง', LATE: 'หักมาสาย', OT_WORKDAY: 'โอทีวันทำงาน', WORK_HOLIDAY: 'ค่าทำงานวันหยุด', OT_HOLIDAY: 'โอทีวันหยุด', SSO: 'ประกันสังคม', FUND: 'กองทุนสงเคราะห์ลูกจ้าง', TAX: 'ภาษีหัก ณ ที่จ่าย', ADJUSTMENT: 'รายการปรับ',
  CORRECTION: 'ปรับยอดงวดก่อน', CORRECTION_SSO: 'ปรับประกันสังคมงวดก่อน', CORRECTION_FUND: 'ปรับกองทุนสงเคราะห์ลูกจ้างงวดก่อน', CORRECTION_TAX: 'ปรับภาษีหัก ณ ที่จ่ายงวดก่อน' };
export type ApprovedTime = { date: string; kind: 'LEAVE' | 'OVERTIME'; leaveType: string | null; minutes: number; actual: boolean; changeWaiting: boolean };
export const leaveLabel: Readonly<Record<string, string>> = { SICK: 'Sick leave', PERSONAL: 'Personal leave', ANNUAL: 'Annual leave', MATERNITY: 'Maternity leave', UNPAID: 'Unpaid leave' };
export const approvedText = (item: ApprovedTime, t: Say = say('en')) => item.date + ' · ' + t(item.kind === 'LEAVE' ? leaveLabel[item.leaveType ?? ''] ?? 'Leave' : 'Overtime') + ' · ' + hoursText(item.minutes, t) + (item.actual ? '' : ' ' + t('requested, actual time not recorded')) + (item.changeWaiting ? ' · ' + t('a change is waiting for approval') : '');
/** Adds rows for approved days not entered yet. HR still chooses paid or unpaid, and the overtime type. */
export function withApproved(time: readonly TimeRow[], items: readonly ApprovedTime[]): TimeRow[] {
  const leave = ['PAID_LEAVE', 'UNPAID_LEAVE'], missing = items.filter(item => !time.some(row => row.date === item.date && row.kind && (item.kind === 'LEAVE' ? leave.includes(row.kind) : !leave.includes(row.kind) && row.kind !== 'ABSENT' && row.kind !== 'LATE')));
  return [...time, ...missing.map(item => ({ date: item.date, kind: item.leaveType === 'UNPAID' ? 'UNPAID_LEAVE' : '', minutes: item.actual ? String(item.minutes) : '' }))];
}
export const money = (value: string) => { const [whole, part = ''] = value.replace('-', '').split('.'); return (value.startsWith('-') ? '-' : '') + whole!.replace(/\B(?=(\d{3})+$)/g, ',') + '.' + part.padEnd(2, '0'); };
export const amountText = (value: string, signed = false) => (signed ? /^-?\d{1,10}(\.\d{1,2})?$/ : /^\d{1,10}(\.\d{1,2})?$/).test(value.trim());
export const hoursText = (minutes: number, t: Say = say('en')) => minutes % 60 ? t('{0} h {1} min', Math.floor(minutes / 60), minutes % 60) : t('{0} h', minutes / 60);
/** 80 or 80:30 hours as whole minutes. */
export function hoursToMinutes(text: string): number | null {
  const match = /^(\d{1,3})(?::([0-5]\d))?$/.exec(text.trim());
  return match ? Number(match[1]) * 60 + Number(match[2] ?? 0) : null;
}
export function lineForm(input: LineInput | null, attendanceMinutes: number | null): LineForm {
  const worked = input ? input.workedMinutes : attendanceMinutes;
  return { hours: worked === null ? '' : Math.floor(worked / 60) + ':' + String(worked % 60).padStart(2, '0'), timeNote: input?.timeNote ?? '', time: input?.time.map(row => ({ ...row, minutes: String(row.minutes) })) ?? [], tax: input?.tax ?? '',
    priorEmployee: input?.priorSso?.employee ?? '', priorCompany: input?.priorSso?.company ?? '', adjustments: input?.adjustments.map(row => ({ ...row })) ?? [] };
}
/** Null while something typed is incomplete. Blank tax stays unknown; it is never sent as zero. */
export function lineBody(form: LineForm, daily: boolean): LineInput | null {
  const worked = daily && form.hours.trim() ? hoursToMinutes(form.hours) : null, prior = form.priorEmployee.trim() || form.priorCompany.trim();
  if (daily && form.hours.trim() && worked === null || form.tax.trim() && !amountText(form.tax) || prior && !(amountText(form.priorEmployee) && amountText(form.priorCompany))) return null;
  if (form.time.some(row => !row.date || !row.kind || !/^[1-9]\d{0,3}$/.test(row.minutes)) || form.adjustments.some(row => !amountText(row.amount, true) || Number(row.amount) === 0 || !row.note.trim())) return null;
  return { workedMinutes: worked, timeNote: form.timeNote.trim() || null, time: form.time.map(row => ({ ...row, minutes: Number(row.minutes) })), tax: form.tax.trim() || null,
    priorSso: prior ? { employee: form.priorEmployee.trim(), company: form.priorCompany.trim() } : null, adjustments: form.adjustments.map(row => ({ amount: row.amount.trim(), note: row.note.trim() })) };
}
export const fixForms = (input: LineInput | null): FixForm[] => input?.corrections?.map(row => ({ periodStart: row.periodStart, note: row.note, latestRates: row.latestRates === true, form: lineForm(row.input, null) })) ?? [];
/** Null while a correction is incomplete. */
export function fixBodies(fixes: readonly FixForm[], periods: readonly PaidPeriod[]): FixBody[] | null {
  const rows = fixes.map(row => { const body = lineBody(row.form, periods.find(p => p.periodStart === row.periodStart)?.daily ?? false); return body && row.note.trim() ? { ...body, periodStart: row.periodStart, note: row.note.trim(), ...(row.latestRates ? { latestRates: true as const } : {}) } : null; });
  return rows.some(row => !row) ? null : rows as FixBody[];
}
type Event = { action: string; actor: { id: string } };
// Display only; the server applies the same rules again.
export function runSteps(run: { state: RunState; events: readonly Event[]; employees: readonly { problems: readonly string[]; payments: readonly unknown[] }[] }, user: { id: string; permissions: readonly string[] }) {
  const can = (name: string) => user.permissions.includes('hr.payroll.' + name), draft = run.state === 'DRAFT' && can('prepare'), reviewed = run.state === 'REVIEWED' && can('approve'), approved = run.state === 'APPROVED' && can('approve');
  const changed = run.employees.some(row => row.problems.length > 0);
  // A payroll that was ever approved is corrected, never cancelled.
  return { cancel: draft && !run.events.some(e => e.action === 'APPROVE'), reverse: ['APPROVED', 'PAID'].includes(run.state) && can('approve'), edit: draft, review: draft && run.employees.length > 0 && !changed, approve: reviewed && !changed, stale: run.state === 'REVIEWED' && changed, standIn: reviewed && !changed && run.events.some(e => ['START', 'SAVE', 'REVIEW'].includes(e.action) && e.actor.id === user.id),
    giveBack: reviewed || approved && !run.employees.some(row => row.payments.length), pay: approved, transfer: ['APPROVED', 'PAID'].includes(run.state) && can('transfer'), slips: ['APPROVED', 'PAID'].includes(run.state) };
}
const csvCell = (value: string | null) => '"' + (/^[=+\-@\t\r]/.test(value ?? '') ? "'" : '') + (value ?? '').replace(/"/g, '""') + '"';
export type SummaryData = { periodStart: string; periodEnd: string; payDate: string; total: string; projects: { projectId: string | null; label: string; otherCompany: string | null; minutes: number; amount: string }[];
  rows: { employeeId: string; employeeCode: string; employeeName: string; net: string; cost: string; company: { sso: string; fund: string }; lines: { code: string; amount: string }[];
    time: { late: number; absent: number; unpaidLeave: number; paidLeave: number; overtime: { kind: string; minutes: number }[] }; fundEmployee: string; fund: { employee: string; company: string; total: string; complete: boolean } }[] };
/** One row per person; every pay and deduction code used in the period has its own column. */
export function accountantCsv(data: SummaryData): string {
  const codes = Object.keys(lineLabel).filter(code => data.rows.some(row => row.lines.some(line => line.code === code)));
  const sum = (row: SummaryData['rows'][number], code: string) => (row.lines.filter(line => line.code === code).reduce((total, line) => total + Math.round(Number(line.amount) * 100), 0) / 100).toFixed(2);
  return '\uFEFF' + [['Employee code', 'Name', 'From', 'To', 'Pay date', ...codes.map(code => lineLabel[code]!), 'Net pay', 'Company social security', 'Company welfare fund'].map(csvCell).join(','),
    ...data.rows.map(row => [csvCell(row.employeeCode), csvCell(row.employeeName), data.periodStart, data.periodEnd, data.payDate, ...codes.map(code => sum(row, code)), row.net, row.company.sso, row.company.fund].join(','))].join('\r\n');
}
/** HR source section 18, reports 2 and 3: time as approved in payroll, without any amount. Lateness is after rounding. */
export function hoursCsv(data: SummaryData): string {
  const kinds = ['OT_WORKDAY', 'WORK_HOLIDAY', 'OT_HOLIDAY'] as const, hours = (minutes: number) => (minutes / 60).toFixed(2);
  return '\uFEFF' + [['Employee code', 'Name', 'From', 'To', 'Absent hours', 'Late hours deducted', 'Paid leave hours', 'Unpaid leave hours', ...kinds.map(kind => timeLabel[kind] + ' hours')].map(csvCell).join(','),
    ...data.rows.map(({ time, ...row }) => [csvCell(row.employeeCode), csvCell(row.employeeName), data.periodStart, data.periodEnd, hours(time.absent), hours(time.late), hours(time.paidLeave), hours(time.unpaidLeave),
      ...kinds.map(kind => hours(time.overtime.filter(item => item.kind === kind).reduce((sum, item) => sum + item.minutes, 0)))].join(','))].join('\r\n');
}
/** Report 6: the fund total is shown as unknown, never as a number, until HR has entered the opening balance. */
export function fundCsv(data: SummaryData): string {
  return '\uFEFF' + [['Employee code', 'Name', 'Period end', 'Employee this period', 'Company this period', 'Employee total', 'Company total', 'Fund total'].map(csvCell).join(','),
    ...data.rows.map(row => [csvCell(row.employeeCode), csvCell(row.employeeName), data.periodEnd, row.fundEmployee, row.company.fund, ...row.fund.complete ? [row.fund.employee, row.fund.company, row.fund.total] : Array(3).fill(csvCell('Opening balance missing'))].join(','))].join('\r\n');
}
/** Spreadsheet-safe transfer list: text cells cannot start a formula and account numbers keep leading zeros. */
export function transferCsv(rows: readonly { employeeCode: string; employeeName: string; bankName: string | null; accountNumber: string | null; accountHolder: string | null; amount: string }[]) {
  return '\uFEFF' + [['Employee code', 'Name', 'Bank', 'Account number', 'Account holder', 'Amount THB'].map(csvCell).join(','), ...rows.map(row => [csvCell(row.employeeCode), csvCell(row.employeeName), csvCell(row.bankName),
    '"=""' + (row.accountNumber ?? '').replace(/[^0-9-]/g, '') + '"""', csvCell(row.accountHolder), row.amount].join(','))].join('\r\n');
}
