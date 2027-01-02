import * as input from '../hr/hr-input';
import { requestRoute, type HrActor, type RequestKind, type WorkerKind } from '../hr/requests/request-contract';

// HR source 8.1 and 13.2. The route follows the employee's record, never the person asking.
export const leaveTypes = ['SICK', 'PERSONAL', 'ANNUAL', 'MATERNITY', 'UNPAID'] as const;
export type RequestActor = HrActor | 'FINANCE';
export const actorRight: Readonly<Record<RequestActor, string>> = { FINANCE: 'hr.request.manager_leave', STORE: 'hr.request.store', FOREMAN: 'hr.request.foreman', PM: 'hr.request.pm', HR: 'hr.request.hr', BEN: 'hr.request.manager', SELF: 'hr.request.self' };
export const routes = {
  HR_LEAVE_SITE: requestRoute('LEAVE', 'SITE_WORKER'), HR_LEAVE_FOREMAN: requestRoute('LEAVE', 'FOREMAN'), HR_LEAVE_OFFICE: requestRoute('LEAVE', 'OFFICE'),
  HR_OVERTIME_SITE: requestRoute('OVERTIME', 'SITE_WORKER'), HR_OVERTIME_OFFICE: requestRoute('OVERTIME', 'OFFICE'),
  // Owner decisions, 26 December 2026: site leaders above foreman send their own leave; HR's own requests go to the General Manager alone.
  HR_LEAVE_LEADER: { maker: 'SELF', checkers: ['HR', 'BEN'] }, HR_LEAVE_HR: { maker: 'SELF', checkers: ['BEN'] }, HR_OVERTIME_HR: { maker: 'SELF', checkers: ['BEN'] },
  HR_OVERTIME_LEADER: { maker: 'SELF', checkers: ['HR', 'BEN'] }, HR_LEAVE_MANAGER: { maker: 'SELF', checkers: ['FINANCE'] },
  // Owner decision D19: a Foreman or Storekeeper sends their own overtime through the same checkers as a Foreman's leave.
  HR_OVERTIME_SITE_SELF: { maker: 'SELF', checkers: ['PM', 'HR', 'BEN'] },
} as const satisfies Record<string, { maker: HrActor; checkers: readonly RequestActor[] }>;
export type RouteCode = keyof typeof routes;
export const isRoute = (code: string): code is RouteCode => Object.hasOwn(routes, code);
export type RouteWorker = WorkerKind | 'STOREKEEPER' | 'HR' | 'MANAGER';
export const workerKind = (siteKind: string, rights: readonly string[]): RouteWorker => rights.includes(actorRight.BEN) ? 'MANAGER' : siteKind === 'OFFICE' ? rights.includes(actorRight.HR) ? 'HR' : 'OFFICE'
  : [actorRight.PM, actorRight.HR].some(right => rights.includes(right)) ? 'SITE_LEADER' : rights.includes(actorRight.FOREMAN) ? 'FOREMAN' : rights.includes(actorRight.STORE) ? 'STOREKEEPER' : 'SITE_WORKER';
/** Null when nobody has decided the route: the General Manager's own overtime. */
export function routeFor(kind: RequestKind, worker: RouteWorker): RouteCode | null {
  if (worker === 'HR') return kind === 'OVERTIME' ? 'HR_OVERTIME_HR' : 'HR_LEAVE_HR';
  if (worker === 'MANAGER') return kind === 'OVERTIME' ? null : 'HR_LEAVE_MANAGER';
  if (worker === 'SITE_LEADER') return kind === 'OVERTIME' ? 'HR_OVERTIME_LEADER' : 'HR_LEAVE_LEADER';
  if (kind === 'OVERTIME') return worker === 'OFFICE' ? 'HR_OVERTIME_OFFICE' : worker === 'FOREMAN' || worker === 'STOREKEEPER' ? 'HR_OVERTIME_SITE_SELF' : 'HR_OVERTIME_SITE';
  return worker === 'OFFICE' ? 'HR_LEAVE_OFFICE' : worker === 'FOREMAN' ? 'HR_LEAVE_FOREMAN' : 'HR_LEAVE_SITE';
}

export type RequestDay = { workDate: Date; leavePortion: string | null; requestedOvertimeMinutes: number | null };
export function submitInput(raw: unknown) {
  const v = input.object(raw, ['requestKey', 'requestId', 'expectedVersion', 'operation', 'employeeId', 'projectId', 'kind', 'leaveType', 'reason', 'days']);
  const kind = input.choice(v.kind, ['LEAVE', 'OVERTIME'] as const), operation = input.choice(v.operation, ['REQUEST', 'CORRECTION', 'CANCELLATION', 'RESUBMISSION'] as const), expectedVersion = input.integer(v.expectedVersion);
  if ((expectedVersion === 0) !== (operation === 'REQUEST') || (v.requestId == null) !== (operation === 'REQUEST') || kind === 'OVERTIME' && v.leaveType != null || !Array.isArray(v.days) || v.days.length < 1 || v.days.length > 366) input.invalid();
  const days = (v.days as unknown[]).map((row): RequestDay => {
    const d = input.object(row, ['workDate', 'leavePortion', 'requestedOvertimeMinutes']), minutes = kind === 'OVERTIME' ? input.integer(d.requestedOvertimeMinutes, 1) : null;
    if (kind === 'LEAVE' ? d.requestedOvertimeMinutes != null : d.leavePortion != null || minutes! > 1440) input.invalid();
    return { workDate: input.day(d.workDate), leavePortion: kind === 'LEAVE' ? input.choice(d.leavePortion, ['FULL_DAY', 'HALF_AM', 'HALF_PM'] as const) : null, requestedOvertimeMinutes: minutes };
  }).sort((a, b) => a.workDate.getTime() - b.workDate.getTime());
  if (new Set(days.map(d => d.workDate.getTime())).size !== days.length) input.invalid();
  const revisionId = input.uuid(v.requestKey);
  return { revisionId, requestId: v.requestId == null ? revisionId : input.uuid(v.requestId), expectedVersion, operation, employeeId: input.uuid(v.employeeId), projectId: v.projectId == null ? null : input.uuid(v.projectId), kind,
    leaveType: kind === 'LEAVE' ? input.choice(v.leaveType, leaveTypes) : null, reason: input.text(v.reason), days };
}
export function decideInput(raw: unknown) {
  const v = input.object(raw, ['requestKey', 'expectedVersion', 'step', 'action', 'reason']), action = input.choice(v.action, ['APPROVE', 'REJECT', 'RETURN'] as const), reason = v.reason == null ? null : input.text(v.reason);
  if (action !== 'APPROVE' && !reason) input.invalid();
  return { version: input.integer(v.expectedVersion, 1), step: input.integer(v.step, 1), action, reason };
}

type Stored = Readonly<{ version: number; operation: string; state: string; days: readonly RequestDay[] }>;
/** Days a request still occupies: its approved version plus any version still being decided or corrected. */
export function heldDays(revisions: readonly Stored[]): RequestDay[] {
  const ordered = [...revisions].sort((a, b) => b.version - a.version), approved = ordered.find(r => r.state === 'APPROVED'), last = ordered[0];
  return [...approved && approved.operation !== 'CANCELLATION' ? approved.days : [], ...last && last !== approved && last.operation !== 'CANCELLATION' && ['SUBMITTED', 'RETURNED'].includes(last.state) ? last.days : []];
}
const half = (portion: string | null) => portion === 'HALF_AM' ? 1 : portion === 'HALF_PM' ? 2 : 3;
export const clashes = (wanted: readonly RequestDay[], held: readonly RequestDay[]) => wanted.filter(a => held.some(b => a.workDate.getTime() === b.workDate.getTime() && (half(a.leavePortion) & half(b.leavePortion)) !== 0)).map(d => d.workDate.toISOString().slice(0, 10));
