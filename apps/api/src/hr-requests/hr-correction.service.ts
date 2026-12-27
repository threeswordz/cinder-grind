import { Injectable, UnprocessableEntityException } from '@nestjs/common';

import { AuditService } from '../audit/audit.service';
import { person, stepConflict as conflict, stepDenied as denied, stepMissing as missing, withinStep, type StepContext, type StepTx as Tx } from '../finance/finance-step';
import { PrismaService } from '../prisma/prisma.service';
import { askRights, type askInput, type closeInput } from './hr-correction-contract';

type Auth = StepContext['auth'];
const day = (date: Date) => date.toISOString().slice(0, 10), OPEN_LIMIT = 20;
const noNumbers = (): never => { throw new UnprocessableEntityException({ code: 'HR_CORRECTION_NUMBER', detail: 'Do not write bank or identity numbers here. Say what is wrong and give HR the document.' }); };

/** An employee asks; HR corrects the real record in its own screen and answers here. Asking changes no record. */
@Injectable()
export class HrCorrectionService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private within<T>(auth: Auth, work: (tx: Tx, auth: Auth, me: { employeeId: string; asks: boolean; hr: boolean }) => Promise<T>) {
    return withinStep(this.prisma, auth, ['hr.request.view'], async (tx, live) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: live.userId }, select: { employeeId: true } }), employeeId = user.employeeId ?? missing('HR_NOT_FOUND');
      const hr = live.permissions.includes('hr.request.hr') && await tx.hrCompanyAccess.count({ where: { companyId: live.companyId, userId: live.userId, category: 'employment', isActive: true } }) > 0;
      return work(tx, live, { employeeId, asks: askRights.some(right => live.permissions.includes(right)), hr });
    });
  }

  /** Only the newest version of each time sheet counts. A sheet that is not submitted yet can still change. */
  async attendance(auth: Auth, month: string) {
    return this.within(auth, async (tx, live, me) => {
      if (!me.asks) denied('PERMISSION_DENIED', 'You cannot open your own attendance here.');
      const start = new Date(month + '-01T00:00:00.000Z'), end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
      const lines = await tx.hrAttendanceLine.findMany({ where: { companyId: live.companyId, employeeId: me.employeeId, workDate: { gte: start, lt: end } }, orderBy: [{ workDate: 'asc' }, { startMinute: 'asc' }, { id: 'asc' }],
        select: { workDate: true, startMinute: true, endMinute: true, workType: true, revision: { select: { version: true, state: true, batch: { select: { currentVersion: true, project: { select: { projectCode: true, projectName: true } } } } } } } });
      const rows = lines.filter(line => line.revision.version === line.revision.batch.currentVersion).map(line => ({ workDate: day(line.workDate), startMinute: line.startMinute, endMinute: line.endMinute, workType: line.workType, project: line.revision.batch.project, submitted: line.revision.state === 'SUBMITTED' }));
      return { month, rows, minutes: rows.reduce((sum, row) => sum + row.endMinute - row.startMinute, 0), days: new Set(rows.map(row => row.workDate)).size };
    });
  }

  async list(auth: Auth) { return this.within(auth, (tx, live, me) => this.view(tx, live, me)); }
  private async view(tx: Tx, live: Auth, me: { employeeId: string; asks: boolean; hr: boolean }) {
    const where = { companyId: live.companyId, ...me.hr ? {} : { employeeId: me.employeeId } }, include = { closedBy: person, employee: { select: { employeeCode: true, employeeName: true } } } as const;
    const open = await tx.hrCorrectionRequest.findMany({ where: { ...where, state: 'OPEN' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 500, include }), closed = await tx.hrCorrectionRequest.findMany({ where: { ...where, state: { not: 'OPEN' } }, orderBy: [{ closedAt: 'desc' }, { id: 'asc' }], take: 100, include });
    return { canAsk: me.asks, items: [...open, ...closed].map(row => { const own = row.employeeId === me.employeeId;
      return { id: row.id, subject: row.subject, workDate: row.workDate && day(row.workDate), detail: row.detail, state: row.state, note: row.note, createdAt: row.createdAt, closedAt: row.closedAt, closedBy: row.closedBy?.displayName ?? null, ...row.employee, own, canCancel: row.state === 'OPEN' && row.makerUserId === live.userId, canAnswer: row.state === 'OPEN' && me.hr && !own }; }) };
  }

  async ask(context: StepContext, { holdsNumber, ...input }: ReturnType<typeof askInput>) {
    if (holdsNumber) noNumbers();
    return this.within(context.auth, async (tx, live, me) => {
      if (!me.asks) denied('PERMISSION_DENIED', 'You cannot send correction requests.');
      const prior = await tx.hrCorrectionRequest.findUnique({ where: { id: input.id } });
      if (prior) return prior.makerUserId === live.userId && prior.subject === input.subject && prior.workDate?.getTime() === input.workDate?.getTime() && prior.detail === input.detail ? this.view(tx, live, me) : conflict('IDEMPOTENCY_KEY_REUSED', 'This request was already sent with different details.');
      if (await tx.hrCorrectionRequest.count({ where: { companyId: live.companyId, employeeId: me.employeeId, state: 'OPEN' } }) >= OPEN_LIMIT) conflict('HR_CORRECTION_TOO_MANY', 'HR still has to answer 20 of your requests.');
      await tx.hrCorrectionRequest.create({ data: { ...input, companyId: live.companyId, employeeId: me.employeeId, makerUserId: live.userId } });
      await this.log(context, live, input.id, 'ASK', input.subject, tx);
      return this.view(tx, live, me);
    });
  }

  async close(context: StepContext, id: string, { state, note, holdsNumber }: ReturnType<typeof closeInput>) {
    if (holdsNumber) noNumbers();
    return this.within(context.auth, async (tx, live, me) => {
      await tx.$queryRaw`SELECT id FROM hr_correction_requests WHERE id=${id}::uuid AND company_id=${live.companyId}::uuid FOR UPDATE`;
      const row = await tx.hrCorrectionRequest.findFirst({ where: { id, companyId: live.companyId, ...me.hr ? {} : { employeeId: me.employeeId } } }) ?? missing('HR_CORRECTION_NOT_FOUND');
      if (state === 'CANCELLED' ? row.makerUserId !== live.userId : !me.hr) denied('PERMISSION_DENIED', state === 'CANCELLED' ? 'Only the person who asked can cancel.' : 'Only HR answers this request.');
      if (state !== 'CANCELLED' && row.employeeId === me.employeeId) denied('HR_CORRECTION_OWN', 'Someone else must answer your own request.');
      if (row.state !== 'OPEN') return row.state === state && row.closedByUserId === live.userId && row.note === note ? this.view(tx, live, me) : conflict('HR_CORRECTION_CLOSED', 'This request was already closed. Reload and review it.');
      await tx.hrCorrectionRequest.update({ where: { id }, data: { state, note, closedByUserId: live.userId, closedAt: new Date() } });
      await this.log(context, live, id, state, row.subject, tx);
      return this.view(tx, live, me);
    });
  }
  // What was asked and answered can be personal, so the general log holds only the subject.
  private log(context: StepContext, auth: Auth, entityId: string, action: string, subject: string, tx: Tx) {
    return this.audit.record({ ...context, auth, entityType: 'HR_CORRECTION_REQUEST', entityId, action, newValues: { subject } }, tx);
  }
}
