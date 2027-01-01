import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { ApprovalService } from '../approval/approval.service';
import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import { reviewLeaveYear } from '../hr/requests/leave-entitlement';
import { matchesCommittedHrRequest } from '../hr/requests/hr-request-replay';
import { approvedTime } from '../payroll/payroll-approved-time';
import { PrismaService } from '../prisma/prisma.service';
import { monthDates, monthReport } from './hr-month-report';
import { actorRight, clashes, decideInput, heldDays, isRoute, routeFor, routes, submitInput, workerKind, type RequestActor, type RouteCode } from './hr-request-contract';

type Tx = Prisma.TransactionClient;
type Auth = AuthenticatedUserContext;
type Context = { auth: Auth; correlationId?: string };
type Me = { auth: Auth; employeeId: string; projects: string[]; hr: boolean };
const entityType = 'HR_WORK_REQUEST_REVISION', named = { select: { id: true, displayName: true } } as const;
const conflict = (code: string, detail: string): never => { throw new ConflictException({ code, detail }); };
const missing = (): never => { throw new NotFoundException({ code: 'HR_REQUEST_NOT_FOUND', detail: 'Leave or overtime request not found.' }); };
const refuse = (code: string, detail: string): never => { throw new ForbiddenException({ code, detail }); };
const day = (date: Date) => date.toISOString().slice(0, 10), today = () => new Date(new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10));
const active = (from: Date, through = from) => ({ isActive: true, AND: [{ OR: [{ startDate: null }, { startDate: { lte: from } }] }, { OR: [{ endDate: null }, { endDate: { gte: through } }] }] });
const revisionSelect = { id: true, version: true, operation: true, projectId: true, leaveType: true, reason: true, createdAt: true, maker: named, project: { select: { projectCode: true, projectName: true } },
  days: { orderBy: { workDate: 'asc' }, select: { workDate: true, leavePortion: true, requestedOvertimeMinutes: true } },
  approvalInstance: { select: { approvalState: true, currentStepNo: true, workflow: { select: { workflowCode: true } }, actions: { orderBy: { actionAt: 'asc' }, select: { action: true, comment: true, actionAt: true, actionByUser: named } } } } } satisfies Prisma.HrWorkRequestRevisionSelect;

@Injectable()
export class HrRequestService {
  constructor(private readonly prisma: PrismaService, private readonly approvals: ApprovalService, private readonly audit: AuditService) {}

  private async within<T>(auth: Auth, work: (tx: Tx, me: Me) => Promise<T>) {
    try {
      return await withXpAuthorityRead(this.prisma, auth, async ({ tx, auth: live }) => {
        if (!live.permissions.includes('hr.request.view')) return missing();
        const user = await tx.user.findUniqueOrThrow({ where: { id: live.userId }, select: { employeeId: true } }), employeeId = user.employeeId ?? missing();
        const projects = await tx.projectMember.findMany({ where: { employeeId, ...active(today()), project: { companyId: live.companyId, isActive: true } }, select: { projectId: true } });
        const hr = live.permissions.includes(actorRight.HR) && await tx.hrCompanyAccess.count({ where: { companyId: live.companyId, userId: live.userId, category: 'employment', isActive: true } }) > 0;
        return work(tx, { auth: live, employeeId, projects: [...new Set(projects.map(p => p.projectId))], hr });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && (['P2034', 'P2002'].includes(error.code) || error.code === 'P2010' && ['40001', '40P01'].includes(String(error.meta?.code)))) {
        return conflict('HR_REQUEST_RETRY', 'Another change happened at the same time. Reload and send the same details again.');
      }
      throw error;
    }
  }
  /** A person acts in a role only with its right, and in site roles only in their own current Projects. */
  private acts(me: Me, role: RequestActor, projectId: string | null, employeeId: string) {
    if (role === 'HR') return me.hr;
    if (!me.auth.permissions.includes(actorRight[role])) return false;
    if (role === 'SELF' && me.employeeId !== employeeId) return false;
    const wide = role === 'BEN' || role === 'FINANCE';
    return wide || projectId === null ? wide || role === 'SELF' : me.projects.includes(projectId);
  }
  /** Employment and current rights of the linked login decide the route. */
  private async people(tx: Tx, companyId: string, where: Prisma.EmployeeWhereInput) {
    const rows = await tx.employee.findMany({ where: { ...where, companyId, isActive: true, hrEmployment: { isNot: null } }, orderBy: { employeeCode: 'asc' }, select: { id: true, employeeCode: true, employeeName: true,
      hrEmployment: { select: { currentVersion: true, revisions: { orderBy: { version: 'desc' }, take: 1, select: { id: true, version: true, siteKind: true, startDate: true, endDate: true } } } },
      projectMembers: { where: { isActive: true, project: { isActive: true, companyId } }, select: { projectId: true, startDate: true, endDate: true, project: { select: { projectCode: true, projectName: true } } } },
      user: { select: { isActive: true, userRoles: { where: { role: { isActive: true } }, select: { role: { select: { rolePermissions: { select: { permission: { select: { permissionCode: true } } } } } } } } } } } });
    return rows.flatMap(row => {
      const revision = row.hrEmployment?.revisions[0];
      if (!revision || revision.version !== row.hrEmployment?.currentVersion) return [];
      const rights = row.user?.isActive ? row.user.userRoles.flatMap(r => r.role.rolePermissions.map(p => p.permission.permissionCode)) : [];
      return [{ id: row.id, employeeCode: row.employeeCode, employeeName: row.employeeName, revision, members: row.projectMembers, worker: workerKind(revision.siteKind, rights) }];
    });
  }
  private async workflow(tx: Tx, companyId: string, code: RouteCode) {
    const found = await tx.approvalWorkflow.findFirst({ where: { companyId, workflowCode: code, entityType, isActive: true }, include: { steps: { orderBy: { stepNo: 'asc' } } } });
    if (!found || found.steps.length !== routes[code].checkers.length || found.steps.some((step, i) => step.stepNo !== i + 1 || step.requiredApprovals !== 1)) {
      throw new UnprocessableEntityException({ code: 'HR_REQUEST_ROUTE_NOT_READY', detail: 'The approval steps for this request are not set up yet. Ask the administrator to set up ' + code + '.' });
    }
    return found;
  }

  async list(auth: Auth) {
    return this.within(auth, async (tx, me) => {
      const { companyId } = me.auth, has = (role: RequestActor) => me.auth.permissions.includes(actorRight[role]);
      // Reading needs the same present authority as acting: who once raised or decided a request gives no lasting view.
      const codes = (...roles: RequestActor[]) => (Object.keys(routes) as RouteCode[]).filter(code => roles.some(role => has(role) && (routes[code].checkers as readonly RequestActor[]).includes(role)));
      const on = (workflowCodes: RouteCode[], extra: Prisma.HrWorkRequestRevisionWhereInput = {}): Prisma.HrWorkRequestWhereInput => ({ revisions: { some: { ...extra, approvalInstance: { workflow: { workflowCode: { in: workflowCodes } } } } } });
      const site = [...codes('FOREMAN', 'PM'), ...has('PM') ? ['HR_OVERTIME_SITE' as const] : []];
      const visible: Prisma.HrWorkRequestWhereInput = { companyId, ...me.hr ? {} : { OR: [{ employeeId: me.employeeId }, on(codes('BEN', 'FINANCE')), on(site, { projectId: { in: me.projects } }),
        ...has('STORE') ? [on(['HR_LEAVE_SITE'], { projectId: { in: me.projects }, makerUserId: me.auth.userId })] : []] } };
      const select = { id: true, kind: true, currentVersion: true, employeeId: true, employee: { select: { employeeCode: true, employeeName: true } }, revisions: { orderBy: { version: 'desc' }, select: revisionSelect } } satisfies Prisma.HrWorkRequestSelect;
      const open = await tx.hrWorkRequest.findMany({ where: { AND: [visible, { revisions: { some: { approvalInstance: { approvalState: 'SUBMITTED' } } } }] }, orderBy: { createdAt: 'asc' }, take: 500, select });
      const recent = await tx.hrWorkRequest.findMany({ where: { AND: [visible, { id: { notIn: open.map(r => r.id) } }] }, orderBy: { createdAt: 'desc' }, take: 200, select });
      const items = [...open, ...recent].map(row => {
        const last = row.revisions[0]!, code = last.approvalInstance.workflow.workflowCode, state = last.approvalInstance.approvalState, route = isRoute(code) ? routes[code] : null, step = last.approvalInstance.currentStepNo;
        const checker = state === 'SUBMITTED' ? route?.checkers[step - 1] : undefined, approved = row.revisions.find(r => r.approvalInstance.approvalState === 'APPROVED'), live = approved && approved.operation !== 'CANCELLATION' ? approved : null;
        const mine = last.maker.id === me.auth.userId && !!route && this.acts(me, route.maker, last.projectId, row.employeeId), settled = ['APPROVED', 'REJECTED'].includes(state);
        return { id: row.id, kind: row.kind, employeeId: row.employeeId, ...row.employee, version: row.currentVersion, state, step, waitingFor: checker ?? null,
          canDecide: !!checker && last.maker.id !== me.auth.userId && row.employeeId !== me.employeeId && !last.approvalInstance.actions.some(a => a.actionByUser.id === me.auth.userId) && this.acts(me, checker, last.projectId, row.employeeId),
          can: mine ? state === 'RETURNED' ? ['RESUBMISSION'] : settled && live ? ['CORRECTION', 'CANCELLATION'] : [] : [], approvedVersion: live?.version ?? null,
          revisions: row.revisions.map(({ days, approvalInstance, ...r }) => ({ ...r, state: approvalInstance.approvalState, days: days.map(d => ({ ...d, workDate: day(d.workDate) })),
            decisions: approvalInstance.actions.map(a => ({ action: a.action, comment: a.comment, actionAt: a.actionAt, actor: a.actionByUser })) })) };
      });
      const makes = (['STORE', 'PM'] as const).some(has), people = await this.people(tx, companyId, { OR: [...has('SELF') ? [{ id: me.employeeId }] : [], ...makes ? [{ projectMembers: { some: { projectId: { in: me.projects }, isActive: true } } }] : [], { id: { in: [] } }] });
      const choices = people.map(p => ({ id: p.id, employeeCode: p.employeeCode, employeeName: p.employeeName, options: (['LEAVE', 'OVERTIME'] as const).flatMap(kind => {
        const code = routeFor(kind, p.worker);
        if (!code) return [];
        const places = p.revision.siteKind === 'OFFICE' ? [null] : [...new Map([...p.members].sort((a, b) => (a.endDate?.getTime() ?? Number.MAX_SAFE_INTEGER) - (b.endDate?.getTime() ?? Number.MAX_SAFE_INTEGER)).map(m => [m.projectId, m])).values()];
        // An assignment that has ended still takes a request for one of its own days, so it stays listed and says when it ran.
        const span = (from: Date | null, to: Date | null) => to && day(to) < day(today()) ? ' (\u2192 ' + day(to) + ')' : from && from > today() ? ' (' + day(from) + ' \u2192)' : '';
        return places.filter(place => this.acts(me, routes[code].maker, place?.projectId ?? null, p.id)).map(place => ({ kind, projectId: place?.projectId ?? null, projectName: place ? place.project.projectCode + ' · ' + place.project.projectName + span(place.startDate, place.endDate) : null }));
      }) })).filter(p => p.options.length);
      return { items, people: choices };
    });
  }

  /** Annual and personal leave left in a year. Employees see their own; HR sees everyone. Unresolved facts give no figure. */
  async balances(auth: Auth, year: number) {
    return this.within(auth, async (tx, me) => {
      const { companyId } = me.auth, rows = await tx.employee.findMany({ where: { companyId, isActive: true, hrEmployment: { isNot: null }, ...me.hr ? {} : { id: me.employeeId } }, orderBy: { employeeCode: 'asc' }, select: { id: true, employeeCode: true, employeeName: true,
        hrEmployment: { select: { revisions: { orderBy: { version: 'desc' }, select: { startDate: true, endDate: true } } } } } });
      const requests = await tx.hrWorkRequest.findMany({ where: { companyId, kind: 'LEAVE', employeeId: { in: rows.map(r => r.id) } }, select: { employeeId: true, currentVersion: true,
        revisions: { orderBy: { version: 'desc' }, select: { version: true, operation: true, leaveType: true, approvalInstance: { select: { approvalState: true } }, days: { select: { workDate: true, leavePortion: true } } } } } });
      const byPerson = new Map<string, typeof requests>();
      for (const r of requests) byPerson.set(r.employeeId, [...byPerson.get(r.employeeId) ?? [], r]);
      return { year, people: rows.map(({ hrEmployment, ...person }) => {
        const mine = byPerson.get(person.id) ?? [], history = hrEmployment!.revisions, end = history[0]?.endDate;
        const approved = mine.flatMap(request => {
          const live = request.revisions.find(r => r.approvalInstance.approvalState === 'APPROVED');
          return !live || live.operation === 'CANCELLATION' ? [] : live.days.map(d => ({ workDate: day(d.workDate), leaveType: live.leaveType, portion: d.leavePortion }));
        });
        const waiting = mine.filter(r => r.revisions[0]?.approvalInstance.approvalState === 'SUBMITTED' && r.revisions[0].days.some(d => d.workDate.getUTCFullYear() === year)).length;
        return { ...person, waiting, ...reviewLeaveYear({ startDates: history.map(r => day(r.startDate)), endDate: end ? day(end) : null, year, approved }) };
      }) };
    });
  }

  /** HR sees the whole company. Site roles see people and hours of their own current Projects, without leave. */
  async report(auth: Auth, month: string) {
    return this.within(auth, async (tx, me) => {
      const { companyId } = me.auth, site = (['STORE', 'FOREMAN', 'PM'] as const).some(role => me.auth.permissions.includes(actorRight[role]));
      if (!me.hr && !site) return refuse('HR_REPORT_DENIED', 'This report is for HR and for site leaders of their own projects.');
      const { start, half, end } = monthDates(month), first = new Date(start), last = new Date(end), own = me.hr ? {} : { projectId: { in: me.projects } };
      const batches = await tx.hrAttendanceBatch.findMany({ where: { companyId, periodStart: { in: [first, new Date(half)] }, ...own }, select: { revisions: { orderBy: { version: 'desc' }, take: 1, select: { state: true,
        lines: { select: { employeeId: true, workDate: true, startMinute: true, endMinute: true } } } } } });
      const sheets = batches.flatMap(batch => batch.revisions), lines = sheets.filter(sheet => sheet.state === 'SUBMITTED').flatMap(sheet => sheet.lines).map(line => ({ ...line, workDate: day(line.workDate) })), seen = new Set(lines.map(line => line.employeeId));
      const employed = await tx.hrEmployment.findMany({ where: { companyId }, select: { currentVersion: true, employee: { select: { id: true, employeeCode: true, employeeName: true } },
        revisions: { orderBy: { version: 'desc' }, take: 1, select: { version: true, employmentForm: true, siteKind: true, startDate: true, endDate: true, projectId: true, project: { select: { projectCode: true, projectName: true } } } } } });
      const people = employed.flatMap(({ employee, currentVersion, revisions: [now] }) => !now || now.version !== currentVersion || now.startDate > last || now.endDate && now.endDate < first
        || !me.hr && !seen.has(employee.id) && !(now.projectId && me.projects.includes(now.projectId)) ? [] : [{ ...employee, employmentForm: now.employmentForm, siteKind: now.siteKind,
          // A worker lent to this site is counted here without naming a Project the reader cannot open.
          place: now.project && (me.hr || me.projects.includes(now.projectId!)) ? now.project.projectCode + ' · ' + now.project.projectName : null }]).sort((a, b) => a.employeeCode < b.employeeCode ? -1 : 1);
      const requests = await tx.hrWorkRequest.findMany({ where: { companyId, employeeId: { in: people.map(p => p.id) }, ...me.hr ? {} : { kind: 'OVERTIME', revisions: { every: { projectId: { in: me.projects } } } }, AND: { revisions: { some: { days: { some: { workDate: { gte: first, lte: last } } } } } } },
        select: { employeeId: true, kind: true, revisions: { select: { version: true, operation: true, leaveType: true, approvalInstance: { select: { approvalState: true } }, days: { select: { workDate: true, leavePortion: true, requestedOvertimeMinutes: true, actualOvertimeEvidence: { select: { actualMinutes: true } } } } } } } });
      const approved = approvedTime(requests.map(({ revisions, ...request }) => ({ ...request, revisions: revisions.map(({ approvalInstance, days, ...revision }) => ({ ...revision, state: approvalInstance.approvalState,
        days: days.map(d => ({ date: day(d.workDate), leavePortion: d.leavePortion, requestedMinutes: d.requestedOvertimeMinutes, actualMinutes: d.actualOvertimeEvidence?.actualMinutes ?? null })) })) })), start, end);
      return { month, start, end, wholeCompany: me.hr, sheetsWaiting: sheets.filter(sheet => sheet.state !== 'SUBMITTED').length, ...monthReport(people, lines, approved, me.hr) };
    });
  }

  async submit(context: Context, raw: unknown) {
    const command = submitInput(raw);
    return this.within(context.auth, async (tx, me) => {
      const { companyId, userId } = me.auth, { requestId, revisionId, employeeId, projectId, kind, expectedVersion } = command;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'hr-request:' + companyId + ':' + employeeId}, 0))`;
      const parent = await tx.hrWorkRequest.findFirst({ where: { id: requestId, companyId }, include: { revisions: { orderBy: { version: 'desc' }, include: { days: { orderBy: { workDate: 'asc' } }, approvalInstance: { include: { workflow: true } } } } } });
      const saved = parent?.revisions.find(r => r.id === revisionId), last = parent?.revisions[0];
      const operation = command.operation === 'RESUBMISSION' ? parent?.revisions.find(r => r.version === expectedVersion)?.operation ?? missing() : command.operation;
      if (last && last.makerUserId !== userId) missing();
      if (saved) {
        const same = matchesCommittedHrRequest({ ...saved, employeeId: parent!.employeeId, kind: parent!.kind, workflowId: '' }, { ...command, makerUserId: userId, version: expectedVersion + 1, operation, workflowId: '',
          resubmittedFromRevisionId: command.operation === 'RESUBMISSION' ? parent!.revisions.find(r => r.version === expectedVersion)!.id : null });
        return same ? { id: requestId, version: saved.version } : conflict('IDEMPOTENCY_KEY_REUSED', 'This request was already sent with different details.');
      }
      const who = (await this.people(tx, companyId, { id: employeeId }))[0] ?? missing(), found = routeFor(kind, who.worker);
      // Overtime a Project Manager raised before a person sent their own stays on that route, so it can still be corrected.
      const code = found === 'HR_OVERTIME_SITE_SELF' && last?.approvalInstance.workflow.workflowCode === 'HR_OVERTIME_SITE' ? 'HR_OVERTIME_SITE' : found;
      if (!code) return refuse('HR_REQUEST_ROUTE_UNDECIDED', 'The approval route for the General Manager\'s own overtime has not been decided.');
      if ((projectId === null) !== (who.revision.siteKind === 'OFFICE') || !this.acts(me, routes[code].maker, projectId, employeeId)) return refuse('HR_REQUEST_MAKER', 'This request must be raised by the person named in the approval route.');
      if (parent && (parent.employeeId !== employeeId || parent.kind !== kind || last!.projectId !== projectId)) conflict('HR_REQUEST_CHANGED', 'The person, type and Project of a request cannot be changed.');
      if ((parent?.currentVersion ?? 0) !== expectedVersion) conflict('HR_REQUEST_STALE', 'This request has changed. Reload and review it.');
      const state = last?.approvalInstance.approvalState, effective = parent?.revisions.find(r => r.approvalInstance.approvalState === 'APPROVED');
      if (parent && (command.operation === 'RESUBMISSION' ? state !== 'RETURNED' : !['APPROVED', 'REJECTED'].includes(state!) || !effective || effective.operation === 'CANCELLATION')) conflict('HR_REQUEST_STEP', 'This request does not take this step.');
      let employmentRevisionId = who.revision.id;
      if (operation === 'CANCELLATION') {
        const facts = (r: { leaveType: string | null; days: readonly { workDate: Date; leavePortion: string | null; requestedOvertimeMinutes: number | null }[] }) => JSON.stringify([r.leaveType, r.days.map(d => [day(d.workDate), d.leavePortion, d.requestedOvertimeMinutes])]);
        if (facts(effective!) !== facts(command)) conflict('HR_REQUEST_CANCEL_FACTS', 'A cancellation covers the whole approved request. Use a correction to change some days.');
        employmentRevisionId = effective!.employmentRevisionId;
      } else {
        const { startDate, endDate } = who.revision;
        if (command.days.some(d => d.workDate < startDate || endDate && d.workDate > endDate || projectId && !who.members.some(m => m.projectId === projectId && (!m.startDate || m.startDate <= d.workDate) && (!m.endDate || m.endDate >= d.workDate)))) {
          conflict('HR_REQUEST_DATES', 'A day is outside this person\'s employment or Project assignment.');
        }
        const others = await tx.hrWorkRequest.findMany({ where: { companyId, employeeId, kind, id: { not: requestId }, revisions: { some: { days: { some: { workDate: { in: command.days.map(d => d.workDate) } } } } } },
          select: { revisions: { select: { version: true, operation: true, approvalInstance: { select: { approvalState: true } }, days: { select: { workDate: true, leavePortion: true, requestedOvertimeMinutes: true } } } } } });
        const taken = clashes(command.days, others.flatMap(o => heldDays(o.revisions.map(r => ({ ...r, state: r.approvalInstance.approvalState })))));
        if (taken.length) conflict('HR_REQUEST_OVERLAP', 'Another request already covers ' + taken.slice(0, 10).join(', ') + '. Change that request instead.');
      }
      await this.workflow(tx, companyId, code);
      if (!parent) await tx.hrWorkRequest.create({ data: { id: requestId, companyId, employeeId, kind } });
      const approval = await this.approvals.start({ companyId, workflowCode: code, entityType, entityId: revisionId }, tx), version = expectedVersion + 1;
      await tx.hrWorkRequestRevision.create({ data: { id: revisionId, companyId, requestId, version, operation, resubmittedFromRevisionId: command.operation === 'RESUBMISSION' ? last!.id : null, employmentRevisionId, projectId, makerUserId: userId,
        approvalInstanceId: approval.id, leaveType: command.leaveType, reason: command.reason } });
      await tx.hrWorkRequestDay.createMany({ data: command.days.map(d => ({ ...d, companyId, revisionId })) });
      await tx.hrWorkRequest.update({ where: { id: requestId }, data: { currentVersion: version } });
      await this.audit.record({ ...context, auth: me.auth, entityType, entityId: revisionId, action: command.operation, newValues: { requestId, version, kind } }, tx);
      return { id: requestId, version };
    });
  }

  async decide(context: Context, requestId: string, raw: unknown) {
    const { version, step, action, reason } = decideInput(raw);
    return this.within(context.auth, async (tx, me) => {
      const { companyId, userId } = me.auth, row = await tx.hrWorkRequestRevision.findFirst({ where: { requestId, version, companyId }, include: { request: true, approvalInstance: { include: { workflow: true, actions: { include: { approvalStep: true } } } } } }) ?? missing();
      const instance = row.approvalInstance, code = instance.workflow.workflowCode, role = isRoute(code) ? routes[code].checkers[step - 1] : undefined;
      if (!role || !this.acts(me, role, row.projectId, row.request.employeeId)) return missing();
      const prior = instance.actions.find(a => a.actionByUserId === userId);
      if (prior) return prior.approvalStep.stepNo === step && prior.action === action && (prior.comment ?? null) === reason ? { id: requestId, version } : conflict('HR_REQUEST_DECIDED', 'You already decided this request. Another person takes the next step.');
      if (row.makerUserId === userId || row.request.employeeId === me.employeeId) return refuse('HR_REQUEST_SELF_APPROVAL', 'Someone else must decide this request.');
      if (row.request.currentVersion !== version || instance.currentStepNo !== step || instance.approvalState !== 'SUBMITTED') conflict('HR_REQUEST_STALE', 'This request has changed. Reload and review it.');
      await this.workflow(tx, companyId, code as RouteCode);
      if (action === 'APPROVE') await this.approvals.approve(instance.id, me.auth, row.makerUserId, reason ?? undefined, undefined, tx);
      else if (action === 'REJECT') await this.approvals.reject(instance.id, me.auth, row.makerUserId, reason!, tx);
      else await this.approvals.returnHrRequest(instance.id, me.auth, row.makerUserId, reason!, tx);
      await this.audit.record({ ...context, auth: me.auth, entityType, entityId: row.id, action, newValues: { requestId, version, step } }, tx);
      return { id: requestId, version };
    });
  }
}
