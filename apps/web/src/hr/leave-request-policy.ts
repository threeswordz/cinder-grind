export type DayRow = { workDate: string; leavePortion: string | null; requestedOvertimeMinutes: number | null };
export type Revision = { id: string; version: number; operation: string; projectId: string | null; leaveType: string | null; reason: string; state: string; maker: { displayName: string }; project: { projectCode: string; projectName: string } | null;
  notes?: string[]; days: DayRow[]; decisions: { action: string; comment: string | null; actor: { displayName: string } }[] };
export type RequestItem = { id: string; kind: 'LEAVE' | 'OVERTIME'; employeeId: string; employeeCode: string; employeeName: string; version: number; state: string; step: number; waitingFor: string | null; canDecide: boolean;
  can: string[]; approvedVersion: number | null; revisions: Revision[] };
export type RequestOption = { kind: 'LEAVE' | 'OVERTIME'; projectId: string | null; projectName: string | null };
export type RequestPerson = { id: string; employeeCode: string; employeeName: string; options: RequestOption[] };

export const leaveLabels: Readonly<Record<string, string>> = { SICK: 'Sick leave', PERSONAL: 'Personal leave', ANNUAL: 'Annual leave', MATERNITY: 'Maternity leave', UNPAID: 'Unpaid leave' };
export const portionLabels: Readonly<Record<string, string>> = { FULL_DAY: 'Full day', HALF_AM: 'Morning', HALF_PM: 'Afternoon' };
export const operationLabels: Readonly<Record<string, string>> = { REQUEST: 'Request', CORRECTION: 'Change', CANCELLATION: 'Cancellation', RESUBMISSION: 'Correct and send again' };
const waiting: Readonly<Record<string, string>> = { FOREMAN: 'foreman', PM: 'project manager', HR: 'HR', BEN: 'General Manager', FINANCE: 'finance approver' };
export const optionText = (o: RequestOption) => (o.kind === 'LEAVE' ? 'Leave' : 'Overtime') + (o.projectName ? ' · ' + o.projectName : '');
export const dayText = (d: DayRow) => d.workDate + ' · ' + (d.leavePortion ? portionLabels[d.leavePortion] : Math.floor(d.requestedOvertimeMinutes! / 60) + ' h ' + d.requestedOvertimeMinutes! % 60 + ' min');
export function statusText(item: RequestItem): string {
  const last = item.revisions[0]!, what = last.operation === 'REQUEST' ? '' : operationLabels[last.operation] + ' ';
  const state = item.state === 'SUBMITTED' ? 'waiting for ' + (waiting[item.waitingFor ?? ''] ?? 'approval') : item.state === 'RETURNED' ? 'returned to correct' : item.state === 'REJECTED' ? 'rejected' : last.operation === 'CANCELLATION' ? 'approved: request cancelled' : 'approved';
  const text = what + state, kept = item.approvedVersion !== null && item.approvedVersion !== last.version ? '. The earlier approved request still applies.' : '';
  return text[0]!.toUpperCase() + text.slice(1) + kept;
}
/** Every date from first to last. The user removes days that are not working days. */
export function datesBetween(first: string, last: string): string[] {
  const from = Date.parse(first + 'T00:00:00Z'), through = Date.parse((last || first) + 'T00:00:00Z'), count = (through - from) / 86_400_000 + 1;
  return Number.isInteger(count) && count > 0 && count <= 366 ? Array.from({ length: count }, (_, i) => new Date(from + i * 86_400_000).toISOString().slice(0, 10)) : [];
}
export type RequestForm = { operation: string; requestId: string | null; version: number; employeeId: string; option: RequestOption | null; leaveType: string; reason: string; days: DayRow[] };
export const newForm: RequestForm = { operation: 'REQUEST', requestId: null, version: 0, employeeId: '', option: null, leaveType: '', reason: '', days: [] };
/** A returned version is corrected from itself; other changes start from the approved version. */
export function changeForm(item: RequestItem, operation: string): RequestForm {
  const from = item.revisions.find(r => r.version === (operation === 'RESUBMISSION' ? item.version : item.approvedVersion)) ?? item.revisions[0]!;
  return { operation, requestId: item.id, version: item.version, employeeId: item.employeeId, option: { kind: item.kind, projectId: from.projectId, projectName: null }, leaveType: from.leaveType ?? '', reason: '', days: from.days };
}
/** A cancellation always covers the whole approved request. */
export const daysFixed = (form: RequestForm, item: RequestItem | undefined) => form.operation === 'CANCELLATION' || form.operation === 'RESUBMISSION' && item?.revisions[0]?.operation === 'CANCELLATION';
export function addDays(form: RequestForm, dates: readonly string[], portion: string, minutes: number | null): DayRow[] {
  const rows = dates.map(workDate => form.option?.kind === 'LEAVE' ? { workDate, leavePortion: portion, requestedOvertimeMinutes: null } : { workDate, leavePortion: null, requestedOvertimeMinutes: minutes });
  return [...form.days.filter(d => !dates.includes(d.workDate)), ...rows].sort((a, b) => a.workDate.localeCompare(b.workDate));
}
export function requestBody(form: RequestForm): Record<string, unknown> | null {
  const { option, reason, days } = form, leave = option?.kind === 'LEAVE';
  if (!option || !form.employeeId || !reason.trim() || !days.length || leave && !leaveLabels[form.leaveType]) return null;
  return { requestId: form.requestId, expectedVersion: form.version, operation: form.operation, employeeId: form.employeeId, projectId: option.projectId, kind: option.kind, leaveType: leave ? form.leaveType : null, reason: reason.trim(),
    days: days.map(d => leave ? { workDate: d.workDate, leavePortion: d.leavePortion } : { workDate: d.workDate, requestedOvertimeMinutes: d.requestedOvertimeMinutes }) };
}
/** Company leave policy points for the people deciding. They inform; they refuse nothing. */
export const noteLabels: Readonly<Record<string, string>> = {
  CERTIFICATE_NEEDED: 'A medical certificate is needed for every sick leave.', AFTER_FIRST_DAY: 'Entered after the first day of leave.',
  SHORT_NOTICE: 'Entered less than seven days before the first day.', ENTERED_LATE: 'Entered more than two days after the first day of leave; company policy says leave should not be entered that late.' };
