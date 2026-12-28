import { Injectable } from '@nestjs/common';

import { AuditService } from '../audit/audit.service';
import { person, stepConflict as conflict, stepMissing as missing, withinStep, type StepContext, type StepTx as Tx } from '../finance/finance-step';
import { chequeInvalid as invalid, chequeToday } from '../finance/payment-cheque-contract';
import { PrismaService } from '../prisma/prisma.service';
import { daysUntil, employmentDates, stageOf, type CloseInput, type DeadlineInput } from './hr-deadline-contract';

const VIEW = 'hr.employment.view', MANAGE = 'hr.employment.manage', day = (date: Date) => date.toISOString().slice(0, 10);

@Injectable()
export class HrDeadlineService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /** The same two locks as the employee file: the right itself, and a grant for that Company. */
  private within<T>(auth: StepContext['auth'], companyId: string, right: string, work: (tx: Tx, auth: StepContext['auth']) => Promise<T>) {
    return withinStep(this.prisma, auth, [VIEW, right], async (tx, live) => {
      if (!await tx.hrCompanyAccess.count({ where: { companyId, userId: live.userId, category: 'employment', isActive: true, company: { isActive: true } } })) missing('HR_NOT_FOUND');
      return work(tx, live);
    });
  }
  async list(auth: StepContext['auth'], companyId: string) {
    return this.within(auth, companyId, VIEW, (tx, live) => this.view(tx, companyId, live.permissions.includes(MANAGE)));
  }
  private async view(tx: Tx, companyId: string, canManage: boolean) {
    const today = chequeToday(), select = { id: true, employeeId: true, kind: true, dueOn: true, detail: true, state: true, outcome: true, closedAt: true, maker: person, closedBy: person } as const;
    const people = (await tx.hrEmployment.findMany({ where: { companyId }, select: { currentVersion: true, employee: { select: { id: true, employeeCode: true, employeeName: true, isActive: true } },
      revisions: { orderBy: { version: 'desc' }, take: 1, select: { version: true, employmentForm: true, startDate: true, endDate: true } } } }))
      .flatMap(({ employee, currentVersion, revisions: [last] }) => last?.version === currentVersion ? [{ ...employee, employmentForm: last.employmentForm, startDate: day(last.startDate), endDate: last.endDate && day(last.endDate) }] : [])
      .sort((a, b) => a.employeeCode < b.employeeCode ? -1 : 1);
    const known = new Map(people.map(row => [row.id, row])), rows = await tx.hrDeadline.findMany({ where: { companyId, state: 'OPEN' }, select });
    const recorded = rows.map(row => ({ id: row.id as string | null, employeeId: row.employeeId, kind: row.kind as string, dueOn: day(row.dueOn), detail: row.detail as string | null }));
    // A date already recorded by hand is not listed a second time from the employment record.
    // Nor is one already marked done; a cancelled note says nothing about the record's own date.
    const done = (await tx.hrDeadline.findMany({ where: { companyId, state: 'DONE' }, select })).map(row => ({ employeeId: row.employeeId, kind: row.kind as string, dueOn: day(row.dueOn) }));
    const derived = people.filter(row => row.isActive).flatMap(row => employmentDates(row, today).filter(date => ![...recorded, ...done].some(r => r.employeeId === row.id && r.kind === date.kind && r.dueOn === date.dueOn)).map(date => ({ id: null, employeeId: row.id, ...date, detail: null })));
    const all = [...recorded, ...derived].map(row => { const who = known.get(row.employeeId); return { ...row, employeeCode: who?.employeeCode ?? '', employeeName: who?.employeeName ?? '', stage: stageOf(today, row.dueOn), days: daysUntil(today, row.dueOn) }; })
      .sort((a, b) => a.days - b.days || (a.employeeCode < b.employeeCode ? -1 : 1));
    const missingEnd = people.filter(row => row.endDate === null && ['PROBATION', 'FIXED_TERM'].includes(row.employmentForm) && !recorded.some(r => r.employeeId === row.id && r.kind === (row.employmentForm === 'PROBATION' ? 'PROBATION' : 'CONTRACT')));
    return { today, canManage, due: all.filter(row => row.stage !== 'LATER'), later: all.filter(row => row.stage === 'LATER' && row.id !== null).slice(0, 200),
      missingEnd: missingEnd.map(({ id, employeeCode, employeeName, employmentForm }) => ({ id, employeeCode, employeeName, employmentForm })),
      people: canManage ? people.filter(row => row.isActive).map(({ id, employeeCode, employeeName }) => ({ id, employeeCode, employeeName })) : [],
      closed: (await tx.hrDeadline.findMany({ where: { companyId, state: { not: 'OPEN' } }, orderBy: { closedAt: 'desc' }, take: 20, select })).map(row => ({ ...row, dueOn: day(row.dueOn), employeeCode: known.get(row.employeeId)?.employeeCode ?? '', employeeName: known.get(row.employeeId)?.employeeName ?? '' })) };
  }

  async record(context: StepContext, companyId: string, input: DeadlineInput) {
    return this.within(context.auth, companyId, MANAGE, async (tx, auth) => {
      const prior = await tx.hrDeadline.findFirst({ where: { id: input.id, companyId } });
      if (prior) return prior.makerUserId === auth.userId && prior.employeeId === input.employeeId && prior.kind === input.kind && day(prior.dueOn) === day(input.dueOn) && prior.detail === input.detail ? this.view(tx, companyId, true)
        : conflict('IDEMPOTENCY_KEY_REUSED', 'This date was already sent with different details.');
      if (!await tx.hrEmployment.count({ where: { companyId, employeeId: input.employeeId } })) invalid('employeeId', 'Choose an employee of this company.');
      const { id: _, ...same } = input;
      if (await tx.hrDeadline.count({ where: { ...same, companyId, state: 'OPEN' } })) conflict('HR_DEADLINE_EXISTS', 'The same date is already recorded for this employee.');
      await tx.hrDeadline.create({ data: { ...input, companyId, makerUserId: auth.userId } });
      await this.log(context, auth, companyId, input.id, 'RECORD', { kind: input.kind, dueOn: day(input.dueOn) }, tx);
      return this.view(tx, companyId, true);
    });
  }
  async close(context: StepContext, companyId: string, id: string, input: CloseInput) {
    return this.within(context.auth, companyId, MANAGE, async (tx, auth) => {
      const row = await tx.hrDeadline.findFirst({ where: { id, companyId } }) ?? missing('HR_DEADLINE_NOT_FOUND');
      if (row.state === input.state && row.closedByUserId === auth.userId && row.outcome === input.outcome) return this.view(tx, companyId, true);
      if (row.state !== 'OPEN') return conflict('HR_DEADLINE_CLOSED', 'This date was already closed. Reload the page.');
      await tx.hrDeadline.update({ where: { id }, data: { ...input, closedByUserId: auth.userId, closedAt: new Date() } });
      await this.log(context, auth, companyId, id, input.state === 'DONE' ? 'COMPLETE' : 'CANCEL', { kind: row.kind, dueOn: day(row.dueOn) }, tx);
      return this.view(tx, companyId, true);
    });
  }
  // The free text can name a private document, so the general audit log keeps only the kind and date.
  private log(context: StepContext, auth: StepContext['auth'], companyId: string, entityId: string, action: string, newValues: { kind: string; dueOn: string }, tx: Tx) {
    return this.audit.record({ ...context, auth: { ...auth, companyId }, entityType: 'HR_DEADLINE', entityId, action, newValues }, tx);
  }
}
