import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { withXpAuthorityWrite } from '../authorization/xp-authority-transaction';
import { lostRace, person, stepConflict as conflict, stepDenied as denied, stepMissing as missing, withinStep, type StepContext, type StepTx as Tx } from '../finance/finance-step';
import { chequeInvalid as invalid } from '../finance/payment-cheque-contract';
import { PrismaService } from '../prisma/prisma.service';
import { balanceOf, type answerInput, type checkInput, type startInput, type StepInput, type SummaryLine } from './hr-departure-contract';

type Auth = StepContext['auth'];
const VIEW = 'hr.employment.view', MANAGE = 'hr.employment.manage', ACCESS = 'hr.departure.access', APPROVE = 'hr.departure.approve', CHECK = 'hr.request.view', day = (date: Date) => date.toISOString().slice(0, 10);
const sameLines = (a: readonly SummaryLine[], b: readonly SummaryLine[]) => { const flat = (rows: readonly SummaryLine[]) => JSON.stringify(rows.map(row => [row.detail, row.owedBy, row.amount])); return flat(a) === flat(b); };
/** `withinStep` for confirming access: it shortens sessions, so it needs the Company writer fence, not a shared one. */
const withinSessionStep: typeof withinStep = async (prisma, auth, required, work) => {
  try {
    return await withXpAuthorityWrite(prisma, auth, async ({ tx, auth: live }) => {
      if (!required.every(code => live.permissions.includes(code))) throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
      return work(tx, live);
    });
  } catch (error) {
    if (lostRace(error)) return conflict('FINANCE_STEP_RETRY', 'Another change happened at the same time. Reload and retry the same request.');
    throw error;
  }
};
/** The date in Thailand of a stored moment. */
const localDay = (date: Date) => day(new Date(date.getTime() + 7 * 3_600_000));

@Injectable()
export class HrDepartureService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private within<T>(auth: Auth, companyId: string, rights: readonly string[], work: (tx: Tx, auth: Auth) => Promise<T>, boundary: typeof withinStep = withinStep) {
    return boundary(this.prisma, auth, [VIEW, ...rights], async (tx, live) => {
      if (!await tx.hrCompanyAccess.count({ where: { companyId, userId: live.userId, category: 'employment', isActive: true, company: { isActive: true } } })) missing('HR_NOT_FOUND');
      return work(tx, live);
    });
  }
  private log(context: StepContext, auth: Auth, companyId: string, entityId: string, action: string, newValues: Record<string, unknown>, tx: Tx) {
    return this.audit.record({ ...context, auth: { ...auth, companyId }, entityType: 'HR_DEPARTURE', entityId, action, newValues }, tx);
  }
  private async find(tx: Tx, companyId: string, id: string, userId: string) {
    const row = await tx.hrDeparture.findFirst({ where: { id, companyId }, include: { checks: true } }) ?? missing('HR_DEPARTURE_NOT_FOUND');
    if (await tx.user.count({ where: { id: userId, employeeId: row.employeeId } })) denied('HR_DEPARTURE_OWN', 'Someone else must handle your own departure.');
    return row;
  }

  async list(auth: Auth, companyId: string) { return this.within(auth, companyId, [], (tx, live) => this.view(tx, companyId, live)); }
  private async view(tx: Tx, companyId: string, live: Auth) {
    const has = (right: string) => live.permissions.includes(right), rows = await tx.hrDeparture.findMany({ where: { companyId }, orderBy: { endsAt: 'desc' }, take: 100, include: { maker: person, accessBy: person, summaryBy: person, decidedBy: person,
      employee: { select: { employeeCode: true, employeeName: true, hrEmployment: { select: { revisions: { orderBy: { version: 'desc' }, take: 1, select: { endDate: true } } } }, user: { select: { id: true, isActive: true } } } }, checks: { orderBy: { createdAt: 'asc' }, include: { checker: person } }, history: { orderBy: { departureVersion: 'asc' }, include: { summaryBy: person, decidedBy: person } } } });
    const live_ = rows.filter(row => ['OPEN', 'SENT'].includes(row.state)), employees = live_.map(row => row.employeeId), logins = live_.flatMap(row => row.employee.user ? [row.employee.user.id] : []);
    const [loans, funds, claims] = employees.length ? await Promise.all([
      tx.$queryRaw<{ employeeId: string; code: string; name: string }[]>`SELECT l.borrower_employee_id::text AS "employeeId", e.equipment_code AS code, e.equipment_name AS name FROM equipment_custody_loans l JOIN equipment e ON e.id=l.equipment_id WHERE l.company_id=${companyId}::uuid AND l.returned_on IS NULL AND l.borrower_employee_id=ANY(${employees}::uuid[]) ORDER BY 2`,
      tx.pettyCashFund.findMany({ where: { companyId, custodianUserId: { in: logins } }, select: { custodianUserId: true, kind: true, balance: true, project: { select: { projectCode: true } } } }),
      tx.employeeReimbursement.groupBy({ by: ['claimantUserId'], where: { companyId, claimantUserId: { in: logins }, paidOn: null, closeReason: null }, _count: true }) ]) : [[], [], []];
    const ending = new Set(rows.filter(row => row.state !== 'CANCELLED').map(row => row.employeeId)), staff = has(MANAGE) ? await tx.employee.findMany({ where: { companyId, isActive: true, hrEmployment: { isNot: null } }, orderBy: { employeeCode: 'asc' }, select: { id: true, employeeCode: true, employeeName: true, user: { select: { id: true } } } }) : [];
    const checkers = has(MANAGE) ? await tx.user.findMany({ where: { companyId, isActive: true, userRoles: { some: { role: { isActive: true, rolePermissions: { some: { permission: { permissionCode: CHECK } } } } } } }, orderBy: { displayName: 'asc' }, select: { id: true, displayName: true, employeeId: true } }) : [];
    return { canManage: has(MANAGE), canEndAccess: has(ACCESS), canApprove: has(APPROVE), checkers, staff: staff.filter(row => !ending.has(row.id) && row.user?.id !== live.userId).map(({ user: _, ...row }) => row),
      items: rows.map(({ employee, summary, checks, history, ...row }) => {
        const own = employee.user?.id === live.userId, endDate = employee.hrEmployment?.revisions[0]?.endDate, lines = (summary ?? []) as unknown as SummaryLine[], open = ['OPEN', 'SENT'].includes(row.state);
        return { ...row, employeeCode: employee.employeeCode, employeeName: employee.employeeName, lastDay: localDay(row.endsAt), hasLogin: !!employee.user?.isActive, employmentEnd: endDate ? day(endDate) : null, lines: summary ? lines : null, balance: summary ? balanceOf(lines) : null,
          history: history.map(({ outcome, summary: sent, summaryBy, decidedBy, decidedAt, note }) => ({ outcome, lines: sent as unknown as SummaryLine[], balance: balanceOf(sent as unknown as SummaryLine[]), summaryBy, decidedBy, decidedAt, note })),
          checks: checks.map(({ id, kind, detail, state, note, checkedAt, checker }) => ({ id, kind, detail, state, note, checkedAt, checker })),
          held: open ? { equipment: loans.filter(l => l.employeeId === row.employeeId).map(l => l.code + ' ' + l.name), cash: funds.filter(f => f.custodianUserId === employee.user?.id).map(f => ({ place: f.kind === 'MAIN' ? null : f.project?.projectCode ?? null, balance: f.balance.toFixed(2) })), unpaidClaims: claims.find(c => c.claimantUserId === employee.user?.id)?._count ?? 0 } : null,
          steps: own ? [] : [...row.state === 'OPEN' && has(MANAGE) ? ['CHECK', ...checks.every(c => c.state !== 'OPEN') ? ['SEND'] : []] : [], ...row.state !== 'CANCELLED' && !row.accessAt && has(ACCESS) && row.makerUserId !== live.userId ? ['ACCESS'] : [],
            ...row.state === 'SENT' && has(APPROVE) ? [...row.makerUserId !== live.userId && row.summaryByUserId !== live.userId ? ['APPROVE'] : [], 'RETURN'] : [], ...open && has(row.accessAt ? ACCESS : MANAGE) ? ['CANCEL'] : []] };
      }) };
  }

  async start(context: StepContext, companyId: string, input: ReturnType<typeof startInput>) {
    return this.within(context.auth, companyId, [MANAGE], async (tx, auth) => {
      const prior = await tx.hrDeparture.findFirst({ where: { id: input.id, companyId } });
      if (prior) return prior.makerUserId === auth.userId && prior.employeeId === input.employeeId && prior.endsAt.getTime() === input.endsAt.getTime() && prior.reason === input.reason ? this.view(tx, companyId, auth) : conflict('IDEMPOTENCY_KEY_REUSED', 'This departure was already sent with different details.');
      const who = await tx.employee.findFirst({ where: { id: input.employeeId, companyId, isActive: true, hrEmployment: { isNot: null } }, select: { user: { select: { id: true } } } }) ?? invalid('employeeId', 'Choose an employee of this company.');
      if (who.user?.id === auth.userId) denied('HR_DEPARTURE_OWN', 'Someone else must handle your own departure.');
      if (await tx.hrDeparture.count({ where: { companyId, employeeId: input.employeeId, state: { not: 'CANCELLED' } } })) conflict('HR_DEPARTURE_EXISTS', 'A departure is already recorded for this employee.');
      await tx.hrDeparture.create({ data: { ...input, companyId, makerUserId: auth.userId } });
      await this.log(context, auth, companyId, input.id, 'START', { endsAt: input.endsAt.toISOString() }, tx);
      return this.view(tx, companyId, auth);
    });
  }
  async addCheck(context: StepContext, companyId: string, id: string, input: ReturnType<typeof checkInput>) {
    return this.within(context.auth, companyId, [MANAGE], async (tx, auth) => {
      const row = await this.find(tx, companyId, id, auth.userId), prior = await tx.hrDepartureCheck.findUnique({ where: { id: input.id } });
      if (prior) return prior.departureId === id && prior.kind === input.kind && prior.detail === input.detail && prior.checkerUserId === input.checkerUserId ? this.view(tx, companyId, auth) : conflict('IDEMPOTENCY_KEY_REUSED', 'This check was already sent with different details.');
      if (row.state !== 'OPEN') conflict('HR_DEPARTURE_NOT_OPEN', 'The summary was already sent. It must be returned before checks change.');
      const checker = await tx.user.findFirst({ where: { id: input.checkerUserId, companyId, isActive: true }, select: { employeeId: true } }) ?? invalid('checkerUserId', 'Choose a person of this company.');
      if (checker.employeeId === row.employeeId) invalid('checkerUserId', 'The leaving employee cannot check their own returns.');
      await tx.hrDepartureCheck.create({ data: { ...input, companyId, departureId: id } });
      await this.log(context, auth, companyId, id, 'ADD_CHECK', { kind: input.kind, checkerUserId: input.checkerUserId }, tx);
      return this.view(tx, companyId, auth);
    });
  }
  async removeCheck(context: StepContext, companyId: string, checkId: string, answer: ReturnType<typeof answerInput>) {
    if (answer.state !== 'REMOVED') return invalid('state', 'Only the person responsible can confirm a check.');
    return this.within(context.auth, companyId, [MANAGE], async (tx, auth) => {
      const row = await tx.hrDepartureCheck.findFirst({ where: { id: checkId, companyId } }) ?? missing('HR_DEPARTURE_NOT_FOUND');
      await this.find(tx, companyId, row.departureId, auth.userId);
      if (await this.answer(tx, row, answer)) await this.log(context, auth, companyId, row.departureId, 'REMOVE_CHECK', { kind: row.kind }, tx);
      return this.view(tx, companyId, auth);
    });
  }
  private async answer(tx: Tx, row: { id: string; departureId: string; state: string; note: string | null }, answer: ReturnType<typeof answerInput>) {
    if (row.state === answer.state && row.note === answer.note) return false;
    const parent = await tx.hrDeparture.findUniqueOrThrow({ where: { id: row.departureId }, select: { state: true } });
    if (parent.state !== 'OPEN' || ['CONFIRMED', 'REMOVED'].includes(row.state)) conflict('HR_DEPARTURE_CHECK_CLOSED', 'This check is already closed. Reload the page.');
    await tx.hrDepartureCheck.update({ where: { id: row.id }, data: { ...answer, checkedAt: new Date() } });
    return true;
  }

  /** Any login sees only the checks assigned to it: who is leaving, when, and what to confirm. Never the summary. */
  async mine(auth: Auth) { return withinStep(this.prisma, auth, [CHECK], (tx, live) => this.assigned(tx, live)); }
  private async assigned(tx: Tx, live: Auth) {
    const rows = await tx.hrDepartureCheck.findMany({ where: { companyId: live.companyId, checkerUserId: live.userId, state: { in: ['OPEN', 'PROBLEM'] }, departure: { state: 'OPEN' } }, orderBy: { createdAt: 'asc' }, include: { departure: { select: { endsAt: true, employee: { select: { employeeCode: true, employeeName: true } } } } } });
    return { items: rows.map(({ id, kind, detail, state, note, departure }) => ({ id, kind, detail, state, note, ...departure.employee, lastDay: localDay(departure.endsAt) })) };
  }
  async check(context: StepContext, id: string, answer: ReturnType<typeof answerInput>) {
    if (answer.state === 'REMOVED') return invalid('state', 'Choose confirmed or problem.');
    return withinStep(this.prisma, context.auth, [CHECK], async (tx, auth) => {
      const row = await tx.hrDepartureCheck.findFirst({ where: { id, companyId: auth.companyId, checkerUserId: auth.userId } }) ?? missing('HR_DEPARTURE_NOT_FOUND');
      if (await this.answer(tx, row, answer)) await this.log(context, auth, auth.companyId, row.departureId, 'CHECK_' + answer.state, { kind: row.kind }, tx);
      return this.assigned(tx, auth);
    });
  }

  async step(context: StepContext, companyId: string, id: string, input: StepInput) {
    const right = { ACCESS, SEND: MANAGE, APPROVE, RETURN: APPROVE, CANCEL: VIEW }[input.step];
    return this.within(context.auth, companyId, [right], async (tx, auth) => {
      const row = await this.find(tx, companyId, id, auth.userId), me = auth.userId, open = ['OPEN', 'SENT'].includes(row.state);
      const repeated = row.version === input.version + 1 && { ACCESS: row.accessByUserId === me, SEND: row.state === 'SENT' && row.summaryByUserId === me && sameLines(row.summary as unknown as SummaryLine[], input.lines), APPROVE: row.state === 'APPROVED' && row.decidedByUserId === me,
        RETURN: row.state === 'OPEN' && row.decidedByUserId === me && row.note === input.note, CANCEL: row.state === 'CANCELLED' && row.decidedByUserId === me && row.note === input.note }[input.step];
      if (repeated) return this.view(tx, companyId, auth);
      if (row.version !== input.version || !(open || input.step === 'ACCESS' && row.state === 'APPROVED')) conflict('HR_DEPARTURE_CHANGED', 'This departure changed. Reload the page.');
      const save = (data: Prisma.HrDepartureUncheckedUpdateInput) => tx.hrDeparture.update({ where: { id }, data: { ...data, version: row.version + 1 } });
      if (input.step === 'ACCESS') {
        if (row.accessAt) conflict('HR_DEPARTURE_CHANGED', 'The end of access was already confirmed.');
        if (row.makerUserId === me) denied('HR_DEPARTURE_SECOND_PERSON', 'Someone other than the person who recorded the departure must confirm this.');
        await save({ accessByUserId: me, accessAt: new Date() });
        // The database caps every later session too; this shortens the ones already open.
        await tx.userSession.updateMany({ where: { user: { employeeId: row.employeeId, companyId }, revokedAt: null, expiresAt: { gt: row.endsAt } }, data: { expiresAt: row.endsAt } });
      } else if (input.step === 'SEND') {
        if (row.state !== 'OPEN') conflict('HR_DEPARTURE_CHANGED', 'The summary was already sent.');
        if (row.checks.some(check => check.state === 'OPEN')) conflict('HR_DEPARTURE_UNCHECKED', 'Every check must be answered or removed first.');
        await save({ state: 'SENT', summary: input.lines as unknown as Prisma.InputJsonValue, summaryByUserId: me, note: null, decidedByUserId: null, decidedAt: null });
      } else if (input.step === 'CANCEL') {
        if (!auth.permissions.includes(row.accessAt ? ACCESS : MANAGE)) denied('PERMISSION_DENIED', 'Access was already set to end, so the person who controls access must cancel this.');
        await save({ state: 'CANCELLED', decidedByUserId: me, decidedAt: new Date(), note: input.note });
      } else {
        if (row.state !== 'SENT') conflict('HR_DEPARTURE_CHANGED', 'The summary is not waiting for approval.');
        if (input.step === 'APPROVE' && [row.makerUserId, row.summaryByUserId].includes(me)) denied('HR_DEPARTURE_SECOND_PERSON', 'Someone who did not prepare this must approve it.');
        await save(input.step === 'APPROVE' ? { state: 'APPROVED', decidedByUserId: me, decidedAt: new Date() } : { state: 'OPEN', decidedByUserId: me, decidedAt: new Date(), note: input.note });
      }
      await this.log(context, auth, companyId, id, input.step, { version: row.version + 1 }, tx);
      return this.view(tx, companyId, auth);
    }, input.step === 'ACCESS' ? withinSessionStep : withinStep);
  }
}
