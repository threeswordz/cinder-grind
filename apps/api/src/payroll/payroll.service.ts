import { ConflictException, ForbiddenException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import { stable } from '../hr/hr-input';
import { confirmedPayrollPeriod } from '../hr/hr-payroll-canonical-input';
import { attendanceClockCoverage } from '../hr/hr-payroll-draft-inputs';
import { HrPrivateCrypto, type HrPrivateBinding } from '../hr/hr-private-crypto';
import { PrismaService } from '../prisma/prisma.service';
import { approvedTime, approvedTimeDiffers } from './payroll-approved-time';
import { calculatePay, type PayInput, type PayRates, type PayResult, type PaySetting } from './payroll-calculation';
import { companyChange, correct, figures, type Correction, type Figures } from './payroll-corrections';
import { labourCost, labourCosts, splitCost, type CostShare, type WorkedTime } from './payroll-labour-cost';
import { decisionInput, emptyInput, ratesInput, runActions, runCommand, settingInput, startInput, type RunAction } from './payroll-contract';
import { settlement, timeEvidence, type ClockTime, type Settlement } from './payroll-review';

type Tx = Prisma.TransactionClient;
type Auth = AuthenticatedUserContext;
type Context = { auth: Auth; correlationId?: string };
type Right = 'view' | 'prepare' | 'rates' | 'approve' | 'transfer';
// `left`: this person was not employed in the period, so the line only carries corrections of earlier paid periods.
type Pins = { left?: true; profileId: string | null; settingId: string | null; employmentRevisionId: string; timeEvidence: string; firstHalfLineId: string | null; fundLineIds: string[]; corrections?: { lineId: string; profileId: string | null; settingId: string | null; employmentRevisionId: string }[] };
// The latest approved figures of one earlier period, after any approved correction, with the records that period was approved on.
// `paid` is about this person only: the whole approved amount, and every correction of it, has been transferred to them.
type Past = { lineId: string; periodStart: string; periodEnd: string; paid: boolean; settled: Settlement; left: boolean; pins: Pick<Pins, 'profileId' | 'settingId' | 'employmentRevisionId'>; input: PayInput; figures: Figures };
type Terms = { basis: Person['basis']; from: string; through: string | null };
type LineData = { input: PayInput; result: PayResult; pins: Pins };
type Person = { id: string; employeeCode: string; employeeName: string; jobTitle: string | null; basis: 'MONTHLY' | 'DAILY'; revisionId: string; from: string; through: string | null; left?: true };
const D = Prisma.Decimal, person = { select: { id: true, displayName: true } } as const;
const monthLimit = 'Social security limit for the month';
const conflict = (code: string, detail: string): never => { throw new ConflictException({ code, detail }); };
const missing = (): never => { throw new NotFoundException({ code: 'PAYROLL_NOT_FOUND', detail: 'Payroll record not found.' }); };
const day = (date: Date) => date.toISOString().slice(0, 10), masked = (value: string) => value.length > 4 ? '•'.repeat(value.length - 4) + value.slice(-4) : '••••';
const latest = <T extends { employeeId: string; version: number }>(rows: readonly T[]) => { const map = new Map<string, T>(); for (const row of rows) if ((map.get(row.employeeId)?.version ?? 0) < row.version) map.set(row.employeeId, row); return map; };

/** An approved reversal stops a transfer counting; the recorded payment itself never changes. */
const stands = (payment: { reversals: readonly { state: string }[] }) => payment.reversals.every(row => row.state !== 'APPROVED');

@Injectable()
export class PayrollService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly crypto: HrPrivateCrypto) {}

  // Pay is visible only with both the permission and an explicit payroll grant for that Company.
  private async within<T>(auth: Auth, companyId: string, rights: readonly Right[], work: (tx: Tx, auth: Auth) => Promise<T>) {
    try {
      return await withXpAuthorityRead(this.prisma, auth, async ({ tx, auth: live }) => {
        const granted = await tx.hrCompanyAccess.count({ where: { companyId, userId: live.userId, category: 'payroll', isActive: true, company: { isActive: true } } });
        if (!granted || !['view' as const, ...rights].every(right => live.permissions.includes('hr.payroll.' + right))) return missing();
        return work(tx, live);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2034' || error.code === 'P2002' || error.code === 'P2010' && ['40001', '40P01'].includes(String(error.meta?.code)))) {
        return conflict('PAYROLL_RETRY', 'Another change happened at the same time, or this record already exists. Reload and retry the same request.');
      }
      throw error;
    }
  }
  private write<T extends { id: string; version: number }>(context: Context, companyId: string, rights: readonly Right[], operation: string, requestId: string, body: unknown, work: (tx: Tx, auth: Auth) => Promise<T>) {
    return this.within(context.auth, companyId, rights, async (tx, auth) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'hr-payroll:' + companyId}, 0))`;
      const key = { companyId, actorUserId: auth.userId, requestId }, prior = await tx.hrReplay.findUnique({ where: { companyId_actorUserId_requestId: key } });
      const bytes = Buffer.from(stable({ operation, companyId, actorUserId: auth.userId, body }), 'utf8'), print = this.crypto.fingerprint(bytes, prior?.keyId);
      bytes.fill(0);
      if (prior) return prior.operation === operation && prior.digest === print.digest ? prior.receipt as { id: string; version: number } : conflict('IDEMPOTENCY_KEY_REUSED', 'This request was already used for a different payroll action.');
      const row = await work(tx, auth), receipt = { id: row.id, version: row.version };
      await tx.hrReplay.create({ data: { ...key, operation, keyId: print.keyId, digest: print.digest, receipt } });
      // Amounts never enter the general audit log.
      await this.audit.record({ ...context, auth: { ...auth, companyId }, entityType: 'PAYROLL', entityId: row.id, action: operation, newValues: { version: row.version } }, tx);
      return receipt;
    });
  }
  private seal(value: unknown, binding: HrPrivateBinding) {
    const bytes = Buffer.from(JSON.stringify(value), 'utf8');
    try { return this.crypto.seal(bytes, binding); } finally { bytes.fill(0); }
  }
  private open<T>(ciphertext: string, binding: HrPrivateBinding): T {
    const bytes = this.crypto.open(ciphertext, binding);
    try { return JSON.parse(bytes.toString('utf8')) as T; }
    catch { throw new ServiceUnavailableException({ code: 'HR_PRIVATE_UNAVAILABLE', detail: 'Private HR data is unavailable.' }); }
    finally { bytes.fill(0); }
  }
  private rates(row: { id: string; companyId: string; employeeId: string; version: number; ciphertext: string }) {
    return this.open<PayRates>(row.ciphertext, { companyId: row.companyId, employeeId: row.employeeId, category: 'pay-profile', recordId: row.id, version: row.version });
  }
  private line(row: { id: string; companyId: string; employeeId: string; version: number; ciphertext: string }) {
    return this.open<LineData>(row.ciphertext, { companyId: row.companyId, employeeId: row.employeeId, category: 'payroll-line', recordId: row.id, version: row.version });
  }
  private payment(row: { id: string; companyId: string; employeeId: string; version: number; ciphertext: string }) {
    return this.open<{ amount: string; reference: string }>(row.ciphertext, { companyId: row.companyId, employeeId: row.employeeId, category: 'payroll-payment', recordId: row.id, version: row.version });
  }
  /** `also`: people to include, marked as left, even when they are not employed in these days. */
  private async people(tx: Tx, companyId: string, start: Date, end: Date, also: ReadonlySet<string> = new Set()): Promise<Person[]> {
    const rows = await tx.hrEmployment.findMany({ where: { companyId }, include: { employee: { select: { id: true, employeeCode: true, employeeName: true, jobTitle: true } }, revisions: { orderBy: { version: 'desc' }, take: 1 } } });
    const during = (r: { startDate: Date; endDate: Date | null }) => r.startDate <= end && (!r.endDate || r.endDate >= start);
    return rows.flatMap(row => row.revisions.filter(r => during(r) || also.has(row.employeeId)).map(r => ({ ...row.employee, ...(during(r) ? {} : { left: true as const }), basis: r.payBasis as Person['basis'], revisionId: r.id, from: day(r.startDate), through: r.endDate && day(r.endDate) })))
      .sort((a, b) => a.employeeCode.localeCompare(b.employeeCode));
  }

  async companies(auth: Auth) {
    return withXpAuthorityRead(this.prisma, auth, async ({ tx, auth: live }) => live.permissions.includes('hr.payroll.view') ? tx.company.findMany({ where: { isActive: true, hrCompanyAccess: { some: { userId: live.userId, category: 'payroll', isActive: true } } },
      select: { id: true, companyCode: true, companyName: true }, orderBy: { companyCode: 'asc' } }) : missing());
  }
  async overview(auth: Auth, companyId: string) {
    return this.within(auth, companyId, [], async (tx, live) => {
      const profiles = await tx.hrPayProfile.findMany({ where: { companyId }, include: { maker: person, approvedBy: person, acknowledgedBy: person }, orderBy: { version: 'desc' } });
      const mine = (await tx.user.findUnique({ where: { id: live.userId }, select: { employeeId: true } }))?.employeeId;
      // Rates are needed by everyone employed now or later, everyone in a period still open, and anyone with rates waiting.
      const open = await tx.hrPayrollRun.findFirst({ where: { companyId, state: { in: ['DRAFT', 'REVIEWED'] } }, orderBy: { periodStart: 'asc' } }), today = new Date(day(new Date(Date.now() + 7 * 3_600_000)));
      const people = await this.people(tx, companyId, open && open.periodStart < today ? open.periodStart : today, new Date('9999-12-31'), new Set(profiles.filter(row => ['SUBMITTED', 'APPROVED'].includes(row.state)).map(row => row.employeeId)));
      return { runs: await tx.hrPayrollRun.findMany({ where: { companyId }, orderBy: { periodStart: 'desc' }, take: 60 }),
        settings: await tx.hrPayrollSetting.findMany({ where: { companyId }, orderBy: { version: 'desc' }, take: 20, include: { maker: person, approvedBy: person } }),
        employees: people.map(p => ({ ...p, own: p.id === mine, profiles: profiles.filter(row => row.employeeId === p.id).slice(0, 5).map(({ ciphertext, ...row }) => ({ ...row, rates: this.rates({ ...row, ciphertext }) })) })) };
    });
  }

  async addRates(context: Context, companyId: string, employeeId: string, raw: unknown) {
    const input = ratesInput(raw);
    return this.write(context, companyId, ['prepare'], 'PAY_RATES', input.requestId, { employeeId, input }, async (tx, auth) => {
      const employment = await tx.hrEmployment.findFirst({ where: { companyId, employeeId }, include: { revisions: { orderBy: { version: 'desc' }, take: 1 } } }), revision = employment?.revisions[0] ?? missing();
      const prior = await tx.hrPayProfile.findFirst({ where: { companyId, employeeId }, orderBy: { version: 'desc' } });
      if ((prior?.version ?? 0) !== input.expectedVersion || prior && ['SUBMITTED', 'APPROVED'].includes(prior.state)) conflict('PAY_RATES_STALE', 'These rates changed, or an earlier version is still waiting for a decision.');
      if (![1, 16].includes(input.effectiveFrom.getUTCDate()) && day(input.effectiveFrom) !== day(revision.startDate)) conflict('PAY_RATES_DATE', 'Rates start on the 1st, the 16th or the first working day.');
      const id = randomUUID(), version = input.expectedVersion + 1;
      return tx.hrPayProfile.create({ data: { id, companyId, employeeId, version, effectiveFrom: input.effectiveFrom, makerUserId: auth.userId, ciphertext: this.seal(input.rates, { companyId, employeeId, category: 'pay-profile', recordId: id, version }) } });
    });
  }
  private async concerns(tx: Tx, userId: string | null, employeeId: string) {
    return userId !== null && await tx.user.count({ where: { id: userId, employeeId } }) > 0;
  }
  // Koh records, Ben approves, Nancy acknowledges before use (HR source 10.1). Owner decision D6: the
  // two decisions are two people, and neither is the person whose pay it is.
  async decideRates(context: Context, companyId: string, id: string, raw: unknown) {
    const input = decisionInput(raw), acknowledge = input.decision === 'ACKNOWLEDGE';
    return this.write(context, companyId, [], 'PAY_RATES_DECISION', input.requestId, { id, input }, async (tx, auth) => {
      const row = await tx.hrPayProfile.findFirst({ where: { id, companyId } }) ?? missing(), waiting = row.state === 'APPROVED';
      if (!auth.permissions.includes(waiting ? 'hr.payroll.approve' : 'hr.payroll.rates')) missing();
      if (!['SUBMITTED', 'APPROVED'].includes(row.state) || input.decision !== 'REJECT' && acknowledge !== waiting) conflict('PAY_RATES_STALE', 'These rates do not take this step. Reload and review them.');
      if (row.makerUserId === auth.userId) throw new ForbiddenException({ code: 'PAY_RATES_SELF_APPROVAL', detail: 'Someone else must approve these rates.' });
      if (await this.concerns(tx, auth.userId, row.employeeId)) throw new ForbiddenException({ code: 'PAY_RATES_OWN_PAY', detail: 'Someone else must decide your own pay rates.' });
      if (acknowledge && row.approvedByUserId === auth.userId) throw new ForbiddenException({ code: 'PAY_RATES_SAME_PERSON', detail: 'Someone other than the approver must acknowledge these rates.' });
      if (acknowledge && await this.concerns(tx, row.approvedByUserId, row.employeeId)) conflict('PAY_RATES_OWN_PAY', 'The person whose pay this is approved these rates. Reject them and record them again.');
      return tx.hrPayProfile.update({ where: { id }, data: input.decision === 'REJECT' ? { state: 'REJECTED', closeReason: input.reason } : acknowledge ? { state: 'ACKNOWLEDGED', acknowledgedByUserId: auth.userId } : { state: 'APPROVED', approvedByUserId: auth.userId } });
    });
  }
  async addSetting(context: Context, companyId: string, raw: unknown) {
    const input = settingInput(raw);
    return this.write(context, companyId, ['prepare'], 'PAYROLL_SETTING', input.requestId, input, async (tx, auth) => {
      const prior = await tx.hrPayrollSetting.findFirst({ where: { companyId }, orderBy: { version: 'desc' } });
      if ((prior?.version ?? 0) !== input.expectedVersion || prior?.state === 'SUBMITTED') conflict('PAYROLL_SETTING_STALE', 'The settings changed, or an earlier version is still waiting for approval.');
      return tx.hrPayrollSetting.create({ data: { companyId, version: input.expectedVersion + 1, effectiveFrom: input.effectiveFrom, accountantReference: input.accountantReference, values: input.values as unknown as Prisma.InputJsonObject, makerUserId: auth.userId } });
    });
  }
  async decideSetting(context: Context, companyId: string, id: string, raw: unknown) {
    const input = decisionInput(raw);
    return this.write(context, companyId, ['approve'], 'PAYROLL_SETTING_DECISION', input.requestId, { id, input }, async (tx, auth) => {
      const row = await tx.hrPayrollSetting.findFirst({ where: { id, companyId } }) ?? missing();
      if (row.state !== 'SUBMITTED' || input.decision === 'ACKNOWLEDGE') conflict('PAYROLL_SETTING_STALE', 'These settings do not take this step.');
      if (row.makerUserId === auth.userId) throw new ForbiddenException({ code: 'PAYROLL_SETTING_SELF_APPROVAL', detail: 'Someone else must approve these settings.' });
      return tx.hrPayrollSetting.update({ where: { id }, data: input.decision === 'REJECT' ? { state: 'REJECTED', closeReason: input.reason } : { state: 'APPROVED', approvedByUserId: auth.userId } });
    });
  }

  async start(context: Context, companyId: string, raw: unknown) {
    const input = startInput(raw), period = confirmedPayrollPeriod(day(input.periodStart));
    return this.write(context, companyId, ['prepare'], 'PAYROLL_START', input.requestId, input, async (tx, auth) => {
      if (await this.laterApproved(tx, companyId, input.periodStart)) conflict('PAYROLL_LATER_APPROVED', 'A later period is already approved. Pay any difference as a correction in the next period.');
      // An empty payroll can never be approved, and it would hold back every later period.
      if (!(await this.people(tx, companyId, input.periodStart, new Date(period.end))).length && !await tx.hrPayrollRun.count({ where: { companyId, periodStart: { lt: input.periodStart }, state: { in: ['APPROVED', 'PAID'] } } }))
        conflict('PAYROLL_NO_PEOPLE', 'Nobody is employed in this period. Check the month.');
      const row = await tx.hrPayrollRun.create({ data: { companyId, periodStart: input.periodStart, periodEnd: new Date(period.end), payDate: new Date(period.scheduledPayDate) } });
      await tx.hrPayrollEvent.create({ data: { companyId, runId: row.id, version: 1, actorUserId: auth.userId, action: 'START', state: 'DRAFT' } });
      return row;
    });
  }
  // Later periods build on earlier ones, so an earlier period is locked once a later one is approved.
  private laterApproved(tx: Tx, companyId: string, start: Date) {
    return tx.hrPayrollRun.count({ where: { companyId, periodStart: { gt: start }, state: { in: ['APPROVED', 'PAID'] } } });
  }
  private async run(tx: Tx, companyId: string, id: string) {
    return await tx.hrPayrollRun.findFirst({ where: { id, companyId }, include: { lines: true, events: { orderBy: { version: 'asc' }, include: { actor: person } },
      payments: { orderBy: [{ version: 'asc' }], include: { reversals: { orderBy: { runVersion: 'asc' }, include: { requestedBy: person, decidedBy: person } } } } } }) ?? missing();
  }
  /** Everything one calculation depends on, read once for the whole Company. */
  private async sources(tx: Tx, run: { id: string; companyId: string; periodStart: Date; periodEnd: Date; lines: readonly { employeeId: string }[] }) {
    const { companyId } = run;
    const profiles = await tx.hrPayProfile.findMany({ where: { companyId, state: 'ACKNOWLEDGED', effectiveFrom: { lte: run.periodEnd } }, orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }] });
    const settings = await tx.hrPayrollSetting.findMany({ where: { companyId, state: 'APPROVED', effectiveFrom: { lte: run.periodStart } }, orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }] });
    const earlier = await tx.hrPayrollRun.findMany({ where: { companyId, state: { in: ['APPROVED', 'PAID'] }, periodStart: { lt: run.periodStart } }, include: { lines: true, payments: { include: { reversals: { select: { state: true } } } } }, orderBy: { periodStart: 'asc' } });
    const past = new Map<string, Map<string, Past>>();
    for (const [at, old] of earlier.entries()) for (const row of latest(old.lines).values()) {
      const { result, pins, input: { corrections = [], ...input } } = this.line(row), periods = past.get(row.employeeId) ?? new Map<string, Past>();
      const settled = settlement(result.net, old.payments.filter(p => p.employeeId === row.employeeId && stands(p)).map(p => this.payment(p).amount));
      // While nobody was paid and no later period is approved, the period itself is returned and corrected, not adjusted here.
      const paid = settled.state === 'PAID' && (old.payments.length > 0 || at < earlier.length - 1);
      periods.set(day(old.periodStart), { lineId: row.id, periodStart: day(old.periodStart), periodEnd: day(old.periodEnd), paid, settled, left: pins.left === true, pins, input, figures: figures(result) });
      // The corrected figures replace the original once approved; they count as paid only when the payroll that carried them is paid to this person.
      // A later correction starts from the records the last one used.
      for (const [i, item] of (result.corrections ?? []).entries()) { const was = periods.get(item.periodStart)!; periods.set(item.periodStart, { ...was, paid: was.paid && paid, pins: pins.corrections?.[i] ?? was.pins, input: corrections.find(c => c.periodStart === item.periodStart)?.input ?? was.input, figures: item.after }); }
      past.set(row.employeeId, periods);
    }
    const everyone = await this.people(tx, companyId, run.periodStart, run.periodEnd, new Set([...past.keys(), ...run.lines.map(row => row.employeeId)]));
    // The exact employment revisions the earlier periods were approved on, not today's employment.
    const employment = new Map((await tx.hrEmploymentRevision.findMany({ where: { companyId, id: { in: [...new Set([...past.values()].flatMap(rows => [...rows.values()].map(row => row.pins.employmentRevisionId)))] } }, select: { id: true, payBasis: true, startDate: true, endDate: true } }))
      .map((row): [string, Terms] => [row.id, { basis: row.payBasis as Person['basis'], from: day(row.startDate), through: row.endDate && day(row.endDate) }]));
    const first = new Date(Date.UTC(run.periodStart.getUTCFullYear(), run.periodStart.getUTCMonth(), 1)), firstRun = run.periodStart > first ? await tx.hrPayrollRun.findFirst({ where: { companyId, periodStart: first, state: { not: 'CANCELLED' } } }) : null;
    // Submitted attendance only; it is a starting figure that HR confirms.
    const batches = await tx.hrAttendanceBatch.findMany({ where: { companyId, periodStart: run.periodStart }, include: { revisions: { orderBy: { version: 'desc' }, take: 1, include: { lines: true } } } });
    const times = new Map<string, Map<string, ClockTime[]>>();
    for (const batch of batches) for (const row of batch.revisions.filter(r => r.state === 'SUBMITTED').flatMap(r => r.lines)) {
      const days = times.get(row.employeeId) ?? new Map<string, ClockTime[]>(), date = day(row.workDate);
      days.set(date, [...days.get(date) ?? [], { date, projectId: batch.projectId, startMinute: row.startMinute, endMinute: row.endMinute }]);
      times.set(row.employeeId, days);
    }
    const attendance = (id: string) => times.has(id) ? [...times.get(id)!.values()].reduce((sum, rows) => sum + Math.min(480, attendanceClockCoverage(rows).coveredMinutes), 0) : null;
    const requests = await tx.hrWorkRequest.findMany({ where: { companyId, revisions: { some: { days: { some: { workDate: { gte: run.periodStart, lte: run.periodEnd } } } } } }, select: { employeeId: true, kind: true, revisions: { select: { version: true, operation: true, leaveType: true,
      approvalInstance: { select: { approvalState: true } }, days: { select: { workDate: true, leavePortion: true, requestedOvertimeMinutes: true, actualOvertimeEvidence: { select: { actualMinutes: true } } } } } } } });
    const approved = approvedTime(requests.map(row => ({ ...row, revisions: row.revisions.map(r => ({ ...r, state: r.approvalInstance.approvalState, days: r.days.map(d => ({ date: day(d.workDate), leavePortion: d.leavePortion, requestedMinutes: d.requestedOvertimeMinutes,
      actualMinutes: d.actualOvertimeEvidence?.actualMinutes ?? null })) })) })), day(run.periodStart), day(run.periodEnd));
    const approvedFor = (id: string) => approved.get(id) ?? [];
    return { people: everyone.filter(p => !p.left), left: everyone.filter(p => p.left), profiles, settings, employment, past, first, firstRun, attendance, approved: approvedFor, evidence: (id: string) => timeEvidence([...times.get(id)?.values() ?? []].flat(), approvedFor(id)) };
  }
  /** The rates and settings that apply to a period by the ordinary rule, from everything approved up to now. */
  private applicable(sources: Awaited<ReturnType<PayrollService['sources']>>, employeeId: string, start: string, employedFrom: string) {
    return { profile: sources.profiles.find(row => row.employeeId === employeeId && (day(row.effectiveFrom) <= start || day(row.effectiveFrom) === employedFrom)), setting: sources.settings.find(row => day(row.effectiveFrom) <= start) };
  }
  private calculate(run: { periodStart: Date; periodEnd: Date }, sources: Awaited<ReturnType<PayrollService['sources']>>, who: Person, given: PayInput): LineData | null {
    const start = day(run.periodStart), none = { employee: '0', company: '0' };
    const { profile, setting } = this.applicable(sources, who.id, start, who.from);
    if (!profile && !who.left) return null;
    // Nothing is earned in a period someone was not employed in; only corrections of earlier paid periods remain.
    const input: PayInput = who.left ? { ...emptyInput, tax: '0.00', ...(given.corrections ? { corrections: given.corrections } : {}) } : given;
    const past = sources.past.get(who.id) ?? new Map<string, Past>(), now = new Map([...past].map(([start, row]) => [start, row.figures])), old = [...past.values()];
    const sso = (start: string) => { const row = now.get(start); return row ? { employee: row.sso, company: row.company.sso } : null; };
    const corrections: Correction[] = [], used: NonNullable<Pins['corrections']> = [];
    // HR source 15.2: the social security limit covers the work month, so a corrected first half can change what its second half should have taken.
    const fixes: (NonNullable<PayInput['corrections']>[number] & { automatic?: true })[] = [...input.corrections ?? []];
    for (const item of input.corrections ?? []) {
      const other = item.periodStart.slice(0, 8) + '16', row = past.get(other);
      if (item.periodStart.endsWith('-01') && row && !row.left && !fixes.some(fix => fix.periodStart === other)) fixes.push({ periodStart: other, note: monthLimit, input: row.input, automatic: true });
    }
    let waiting = false;
    // Oldest first: a corrected first half changes what is left of that month's social security limit.
    for (const item of fixes.sort((a, b) => a.periodStart.localeCompare(b.periodStart))) {
      const was = past.get(item.periodStart);
      if (!was?.paid && !item.automatic || !was || was.left) return conflict('PAYROLL_CORRECTION_INVALID', 'Only an earlier period that was fully transferred to this person can be corrected here. Transfer what is still unpaid first.');
      // Only the entered figures are corrected. Employment, rates and settings stay the ones that period was approved on,
      // unless HR asks for the rates and settings approved since (HR source section 11.2). Employment always stays.
      const { employmentRevisionId } = was.pins, then = sources.employment.get(employmentRevisionId), newer = item.latestRates && then ? this.applicable(sources, who.id, was.periodStart, then.from) : null;
      // A rate has no meaning of its own: 900 is a daily wage or a monthly salary depending on the employment.
      if (newer && then!.basis !== who.basis) return conflict('PAYROLL_CORRECTION_BASIS', 'This person was paid ' + (then!.basis === 'DAILY' ? 'daily' : 'monthly') + ' in that period and is not now, so the new rates cannot be used for it. Correct it with an adjustment instead.');
      const profileId = newer ? newer.profile?.id ?? null : was.pins.profileId, settingId = newer ? newer.setting?.id ?? null : was.pins.settingId, rates = sources.profiles.find(row => row.id === profileId && row.employeeId === who.id), values = sources.settings.find(row => row.id === settingId)?.values ?? null;
      if (!then || !rates || (settingId !== null && !values)) return conflict('PAYROLL_CORRECTION_SOURCE_MISSING', 'The records this period was approved on are not available, so it cannot be corrected here.');
      const result = calculatePay({ period: { start: was.periodStart, end: was.periodEnd }, basis: then.basis, employedFrom: then.from, employedThrough: then.through, rates: this.rates(rates),
        setting: values as PaySetting | null, input: item.input, firstHalfSso: sso(item.periodStart.slice(0, 8) + '01'), fundBefore: none });
      const after = figures(result), change = correct(item.periodStart, item.note, was.lineId, was.figures, after, result.problems);
      // The second half is only touched when the limit really changes it, and only once it has been transferred.
      if (item.automatic && !change.changes.length && companyChange(change).sso === '0.00') continue;
      if (item.automatic && !was.paid) { waiting = true; continue; }
      now.set(item.periodStart, after);
      corrections.push({ ...change, ...(item.latestRates ? { latestRates: true as const } : {}), ...(item.automatic ? { automatic: true as const } : {}) });
      used.push({ lineId: was.lineId, profileId, settingId, employmentRevisionId });
    }
    // An unfinished first half blocks the monthly social security limit; no first half at all needs a stated figure.
    const first = day(sources.first), half = sources.firstRun ? past.get(first) : undefined, blocked = sources.firstRun && !['APPROVED', 'PAID'].includes(sources.firstRun.state), sum = (pick: (row: Figures) => string) => old.reduce((total, row) => total.plus(pick(row.figures)), new D(0)).toFixed(2);
    const unpaid = { baseRate: '0', position: '0', housingFood: '0', telephone: '0', vehicleCare: '0' }, opening = profile ? this.rates(profile) : { ...unpaid, fundOpeningEmployee: null, fundOpeningCompany: null };
    const result = calculatePay({ period: { start: day(run.periodStart), end: day(run.periodEnd) }, basis: who.left ? 'MONTHLY' : who.basis, employedFrom: who.from, employedThrough: who.through, rates: who.left ? { ...opening, ...unpaid } : opening,
      setting: (setting?.values ?? null) as PaySetting | null, input: blocked ? { ...input, priorSso: null } : input, firstHalfSso: half ? sso(first) : who.left ? none : null, fundBefore: { employee: sum(r => r.fundEmployee), company: sum(r => r.company.fund) }, corrections });
    const checked = waiting ? { ...result, problems: [...result.problems, 'SECOND_HALF_NOT_TRANSFERRED'] } : result;
    return { input, result: who.left ? { ...checked, warnings: [] } : checked, pins: { ...(who.left ? { left: true as const } : {}), profileId: profile?.id ?? null, settingId: setting?.id ?? null, employmentRevisionId: who.revisionId, timeEvidence: sources.evidence(who.id), firstHalfLineId: half?.lineId ?? null, fundLineIds: old.map(row => row.lineId), ...(used.length ? { corrections: used } : {}) } };
  }
  private async view(tx: Tx, companyId: string, id: string) {
    const run = await this.run(tx, companyId, id), sources = await this.sources(tx, run), lines = latest(run.lines), people = new Map([...sources.people, ...sources.left].map(p => [p.id, p]));
    const names = new Map((await tx.employee.findMany({ where: { companyId, id: { in: [...lines.keys()] } }, select: { id: true, employeeCode: true, employeeName: true, jobTitle: true } })).map(e => [e.id, e]));
    // A payroll waiting for approval is checked against the current records too, so the approver sees what changed after the review.
    const unapproved = ['DRAFT', 'REVIEWED'].includes(run.state), cancelled = run.state === 'CANCELLED', ids = new Set([...unapproved ? sources.people.map(p => p.id) : [], ...lines.keys()]);
    const describe = (employeeId: string) => {
      const row = lines.get(employeeId), who = people.get(employeeId), data = row && this.line(row), fresh = unapproved && who ? this.calculate(run, sources, who, data?.input ?? emptyInput) : null;
      const attendanceMinutes = sources.attendance(employeeId), approved = sources.approved(employeeId), paid = run.payments.filter(p => p.employeeId === employeeId).map(p => ({ id: p.id, paidOn: day(p.paidOn), ...this.payment(p), reversal: this.reversalOf(p) }));
      const problems = !unapproved ? [] : !who ? ['NOT_EMPLOYED'] : !fresh ? ['RATES_NOT_APPROVED'] : !data ? ['NOT_PREPARED'] : [...JSON.stringify([data.result, data.pins]) === JSON.stringify([fresh.result, fresh.pins]) ? [] : ['OUT_OF_DATE'], ...data.result.problems,
        ...who.left ? [] : data.input.workedMinutes !== null && data.input.workedMinutes !== attendanceMinutes && !data.input.timeNote ? ['TIME_NOTE_MISSING'] : [], ...!who.left && !data.input.timeNote && approvedTimeDiffers(approved, data.input) ? ['APPROVED_TIME_DIFFERS'] : []];
      const settled = settlement(cancelled ? '0' : data?.result.net ?? '0', paid.filter(p => p.reversal?.state !== 'APPROVED').map(p => p.amount));
      return { ...(who ?? names.get(employeeId)!), left: unapproved && who ? who.left === true : data?.pins.left === true, employeeId, lineId: row?.id ?? null, lineVersion: row?.version ?? 0, input: data?.input ?? null, result: data?.result ?? null, attendanceMinutes, approvedTime: approved, problems, payments: paid, paidTotal: settled.paid, outstanding: settled.outstanding, paymentState: unapproved || cancelled ? null : settled.state,
        correctable: run.state === 'DRAFT' ? [...sources.past.get(employeeId)?.values() ?? []].filter(p => p.paid && !p.left).slice(-24).reverse().map(p => {
          const then = sources.employment.get(p.pins.employmentRevisionId), now = then && this.applicable(sources, employeeId, p.periodStart, then.from);
          // Rates or settings approved later also cover this period, so it may have been paid too little or too much.
          return { periodStart: p.periodStart, periodEnd: p.periodEnd, daily: then?.basis === 'DAILY', input: p.input, net: p.figures.net, newRates: then !== undefined && then.basis === who?.basis && ((now?.profile?.id ?? null) !== p.pins.profileId || (now?.setting?.id ?? null) !== p.pins.settingId) };
        }) : [],
        // Earlier periods this person has not been fully paid for yet; they cannot be corrected until they are.
        unpaidPeriods: run.state === 'DRAFT' ? [...sources.past.get(employeeId)?.values() ?? []].filter(p => p.settled.state !== 'PAID').map(p => ({ periodStart: p.periodStart, periodEnd: p.periodEnd, paid: p.settled.paid, outstanding: p.settled.outstanding })) : [] };
    };
    const employees = [...ids].map(describe).sort((a, b) => a.employeeCode.localeCompare(b.employeeCode));
    // People who have left and can still be paid a correction with this payroll.
    const left = run.state === 'DRAFT' ? sources.left.filter(p => !lines.has(p.id)).map(p => ({ ...describe(p.id), problems: [] as string[] })).filter(p => p.correctable.length) : [];
    const { lines: _, payments: __, ...head } = run;
    return { ...head, employees, left, totalNet: employees.reduce((sum, e) => sum.plus(e.result?.net ?? 0), new D(0)).toFixed(2), totalOutstanding: employees.reduce((sum, e) => sum.plus(e.outstanding), new D(0)).toFixed(2) };
  }
  async detail(auth: Auth, companyId: string, id: string) {
    return this.within(auth, companyId, [], tx => this.view(tx, companyId, id));
  }
  async command(context: Context, companyId: string, id: string, action: RunAction, raw: unknown) {
    const rule = runActions[action], period = await this.within(context.auth, companyId, [rule.permission], async tx => {
      const run = await tx.hrPayrollRun.findFirst({ where: { id, companyId }, select: { periodStart: true, periodEnd: true } }) ?? missing();
      return { start: day(run.periodStart), end: day(run.periodEnd) };
    }), input = runCommand(action, raw, period);
    return this.write(context, companyId, [rule.permission], 'PAYROLL_' + action, input.requestId, { id, input }, async (tx, auth) => {
      const run = await this.run(tx, companyId, id), version = run.version + 1;
      if (run.version !== input.expectedVersion || !(rule.from as readonly string[]).includes(run.state)) conflict('PAYROLL_STALE', 'This payroll has changed or does not take this step. Reload and review it.');
      let state: string = rule.to, lineIds: string[] | null = null;
      // Reversal steps keep the payroll where it is until one is approved.
      if (action === 'REVERSE' || action === 'REVERSAL_REJECT') state = run.state;
      if (action === 'CANCEL' && run.events.some(e => e.action === 'APPROVE')) conflict('PAYROLL_CANCEL_APPROVED', 'This payroll was approved once, so it cannot be cancelled. Correct it and approve it again.');
      if (action === 'REVERSE') await this.requestReversal(tx, auth, run, version, input.reversal!);
      if (action === 'REVERSAL_APPROVE' || action === 'REVERSAL_REJECT') await this.decideReversal(tx, auth, run, version, action === 'REVERSAL_APPROVE', input.decision!);
      if (action === 'SAVE') await this.save(tx, run, version, input.lines);
      if (action === 'REVIEW') {
        const seen = await this.view(tx, companyId, id), stuck = seen.employees.filter(e => e.problems.length);
        if (period.end > day(new Date(Date.now() + 7 * 3_600_000))) conflict('PAYROLL_PERIOD_OPEN', 'This pay period has not ended yet.');
        if (!seen.employees.length || stuck.length) conflict('PAYROLL_NOT_READY', 'Finish these people first: ' + stuck.slice(0, 20).map(e => e.employeeCode).join(', ') + '.');
        lineIds = seen.employees.map(e => e.lineId!).sort();
      }
      if (action === 'APPROVE') {
        if (await tx.hrPayrollRun.count({ where: { companyId, periodStart: { lt: run.periodStart }, state: { in: ['DRAFT', 'REVIEWED'] } } })) conflict('PAYROLL_EARLIER_OPEN', 'An earlier period is not approved yet. Approve it first.');
        const prepared = run.events.some(e => e.actorUserId === auth.userId && ['START', 'SAVE', 'REVIEW'].includes(e.action));
        if (prepared && !input.substitution) throw new ForbiddenException({ code: 'PAYROLL_SELF_APPROVAL', detail: 'You prepared this payroll. Record the reason and dates you are standing in for HR.' });
        if (!prepared && input.substitution) conflict('PAYROLL_SUBSTITUTION_UNUSED', 'A substitution applies only when the approver also prepared this payroll.');
        // The approval covers what was reviewed. Attendance, approved requests, employment, rates and settings are read again in this transaction.
        const changed = (await this.view(tx, companyId, id)).employees.filter(e => e.problems.length);
        if (changed.length) conflict('PAYROLL_REVIEW_STALE', 'Records changed after this payroll was reviewed: ' + changed.slice(0, 20).map(e => e.employeeCode).join(', ') + '. Return it so it can be calculated and reviewed again.');
      }
      if (action === 'RETURN' && run.state === 'APPROVED' && await this.laterApproved(tx, companyId, run.periodStart)) conflict('PAYROLL_LATER_APPROVED', 'A later period is already approved. Pay any difference as a correction in the next period.');
      if (action === 'RETURN' && run.payments.length) conflict('PAYROLL_ALREADY_PAID', 'Salaries were already transferred. Correct the difference in the next period.');
      if (action === 'PAY') {
        const seen = await this.view(tx, companyId, id), people = new Map(seen.employees.map(e => [e.employeeId, e]));
        let left = new D(seen.totalOutstanding);
        // One date and bank reference in this recording is one bank transfer.
        const transfers = new Map<string, string>();
        for (const pay of input.payments) {
          const who = people.get(pay.employeeId);
          if (!who || new D(pay.amount).gt(who.outstanding)) conflict('PAYROLL_PAYMENT_EXCEEDS', 'A transfer cannot be more than the approved amount still unpaid.');
          if (day(pay.paidOn) > day(new Date(Date.now() + 7 * 3_600_000))) conflict('PAYROLL_PAYMENT_DATE', 'A transfer date cannot be in the future.');
          if (day(pay.paidOn) < period.end) conflict('PAYROLL_PAYMENT_DATE', 'A transfer cannot be dated before the pay period ends. Wages are not paid in advance.');
          const row = randomUUID(), at = who!.payments.length + 1, binding = { companyId, employeeId: pay.employeeId, category: 'payroll-payment' as const, recordId: row, version: at };
          const transfer = JSON.stringify([day(pay.paidOn), pay.reference]), transferId = transfers.get(transfer) ?? randomUUID();
          transfers.set(transfer, transferId);
          await tx.hrPayrollPayment.create({ data: { id: row, transferId, companyId, runId: id, employeeId: pay.employeeId, version: at, runVersion: version, paidOn: pay.paidOn, ciphertext: this.seal({ amount: pay.amount, reference: pay.reference }, binding) } });
          left = left.minus(pay.amount);
        }
        if (left.isZero()) state = 'PAID';
      }
      const next = await tx.hrPayrollRun.update({ where: { id }, data: { state, version } });
      await tx.hrPayrollEvent.create({ data: { companyId, runId: id, version, actorUserId: auth.userId, action, state, note: input.reason ?? input.substitution?.reason ?? null, ...(lineIds ? { lineIds } : {}),
        ...(input.substitution ? { substituteFrom: input.substitution.from, substituteThrough: input.substitution.through } : {}) } });
      return next;
    });
  }
  private reversalOf(p: Awaited<ReturnType<PayrollService['run']>>['payments'][number]) {
    const row = p.reversals.at(-1);
    if (!row) return null;
    const binding = { companyId: p.companyId, employeeId: p.employeeId, category: 'payroll-payment' as const, recordId: row.id, version: 1 };
    const asked = this.open<{ reason: string; evidenceReference: string }>(row.ciphertext, binding);
    return { id: row.id, state: row.state, evidenceDate: day(row.evidenceDate), ...asked, requestedBy: row.requestedBy, requestedAt: row.requestedAt, decidedBy: row.decidedBy, decidedAt: row.decidedAt,
      note: row.decisionCiphertext ? this.open<{ note: string }>(row.decisionCiphertext, { ...binding, version: 2 }).note : null };
  }
  // A transfer already on an accounting sheet stays: no rule for undoing it has been approved.
  private async outsideLedger(tx: Tx, companyId: string, transferId: string) {
    if (await tx.ledgerEntry.count({ where: { companyId, kind: 'SALARY_PAID', sourceId: transferId, live: true } }))
      conflict('PAYROLL_REVERSAL_IN_LEDGER', 'This transfer is already on an accounting sheet. Return the sheet first; a posted transfer needs the accountant.');
  }
  private async requestReversal(tx: Tx, auth: Auth, run: Awaited<ReturnType<PayrollService['run']>>, runVersion: number, asked: NonNullable<ReturnType<typeof runCommand>['reversal']>) {
    const payment = run.payments.find(p => p.id === asked.paymentId) ?? missing();
    if (await this.concerns(tx, auth.userId, payment.employeeId)) throw new ForbiddenException({ code: 'PAYROLL_REVERSAL_OWN_PAY', detail: 'Someone else must reverse a transfer of your own pay.' });
    if (payment.reversals.some(row => row.state !== 'REJECTED')) conflict('PAYROLL_REVERSAL_EXISTS', 'This transfer already has a reversal waiting or approved.');
    if (asked.evidenceDate < payment.paidOn || day(asked.evidenceDate) > day(new Date(Date.now() + 7 * 3_600_000))) conflict('PAYROLL_REVERSAL_DATE', 'The evidence cannot be dated before the transfer or in the future.');
    await this.outsideLedger(tx, run.companyId, payment.transferId);
    const id = randomUUID(), binding = { companyId: run.companyId, employeeId: payment.employeeId, category: 'payroll-payment' as const, recordId: id, version: 1 };
    await tx.hrPayrollPaymentReversal.create({ data: { id, companyId: run.companyId, runId: run.id, paymentId: payment.id, evidenceDate: asked.evidenceDate, requestedByUserId: auth.userId, runVersion,
      ciphertext: this.seal({ reason: asked.reason, evidenceReference: asked.evidenceReference }, binding) } });
  }
  private async decideReversal(tx: Tx, auth: Auth, run: Awaited<ReturnType<PayrollService['run']>>, runVersion: number, approve: boolean, given: NonNullable<ReturnType<typeof runCommand>['decision']>) {
    const payment = run.payments.find(p => p.reversals.some(row => row.id === given.reversalId)) ?? missing(), row = payment.reversals.find(r => r.id === given.reversalId)!;
    if (row.state !== 'REQUESTED') conflict('PAYROLL_STALE', 'This reversal has already been decided. Reload and review it.');
    if (await this.concerns(tx, auth.userId, payment.employeeId)) throw new ForbiddenException({ code: 'PAYROLL_REVERSAL_OWN_PAY', detail: 'Someone else must decide a reversal of your own pay.' });
    if (row.requestedByUserId === auth.userId || run.events.some(e => e.version === payment.runVersion && e.actorUserId === auth.userId))
      throw new ForbiddenException({ code: 'PAYROLL_REVERSAL_SELF_APPROVAL', detail: 'Someone who neither asked for this reversal nor recorded the transfer must decide it.' });
    if (approve) await this.outsideLedger(tx, run.companyId, payment.transferId);
    await tx.hrPayrollPaymentReversal.update({ where: { id: row.id }, data: { state: approve ? 'APPROVED' : 'REJECTED', decidedByUserId: auth.userId, decidedRunVersion: runVersion, decidedAt: new Date(),
      ...(given.note === null ? {} : { decisionCiphertext: this.seal({ note: given.note }, { companyId: run.companyId, employeeId: payment.employeeId, category: 'payroll-payment', recordId: row.id, version: 2 }) }) } });
  }
  private async save(tx: Tx, run: Awaited<ReturnType<PayrollService['run']>>, runVersion: number, given: readonly { employeeId: string; input: PayInput }[]) {
    const sources = await this.sources(tx, run), old = latest(run.lines), data: Prisma.HrPayrollLineCreateManyInput[] = [];
    for (const row of given) {
      const who = [...sources.people, ...sources.left].find(p => p.id === row.employeeId), v = row.input;
      if (!who || who.left && !old.has(who.id) && !v.corrections?.length) conflict('PAYROLL_EMPLOYEE_INVALID', 'A person is not employed in this period.');
      if (who?.left && (v.workedMinutes !== null || v.time.length || v.adjustments.length || v.priorSso || Number(v.tax ?? 0) !== 0)) conflict('PAYROLL_LEFT_CORRECTIONS_ONLY', 'This person was not employed in this period. Only earlier paid periods can be corrected.');
    }
    // Someone with a line who is no longer employed in the period is recalculated too, so the payroll can still be finished.
    for (const who of [...sources.people, ...sources.left.filter(p => old.has(p.id) || given.some(row => row.employeeId === p.id))]) {
      const change = given.find(row => row.employeeId === who.id), prior = old.get(who.id), before = prior && this.line(prior);
      if (given.length && !change) continue;
      // The zero tax of a corrections-only line says nothing about someone who is employed after all.
      const kept = before?.pins.left && !who.left ? { ...emptyInput, workedMinutes: who.basis === 'DAILY' ? sources.attendance(who.id) : null, ...(before.input.corrections ? { corrections: before.input.corrections } : {}) } : before?.input;
      const next = this.calculate(run, sources, who, change?.input ?? kept ?? { ...emptyInput, workedMinutes: who.basis === 'DAILY' ? sources.attendance(who.id) : null });
      if (!next) { if (change) conflict('PAY_RATES_NOT_APPROVED', 'Approve this person\'s pay rates first.'); continue; }
      if (before && JSON.stringify(before) === JSON.stringify(next)) continue;
      const id = randomUUID(), version = (prior?.version ?? 0) + 1;
      data.push({ id, companyId: run.companyId, runId: run.id, employeeId: who.id, version, runVersion, ciphertext: this.seal(next, { companyId: run.companyId, employeeId: who.id, category: 'payroll-line', recordId: id, version }) });
    }
    await tx.hrPayrollLine.createMany({ data });
  }

  private async privateValues(tx: Tx, companyId: string, category: 'bank' | 'identity') {
    const rows = await tx.hrPrivateRevision.findMany({ where: { companyId, category }, orderBy: { version: 'desc' } });
    return (employeeId: string) => { const row = rows.find(r => r.employeeId === employeeId); return row ? this.open<{ values: Record<string, string> }>(row.ciphertext, { companyId, employeeId, category, recordId: row.id, version: row.version }).values : {}; };
  }
  /** Porn's list: approved, still unpaid amounts with the current bank details. */
  async transferList(context: Context, companyId: string, id: string) {
    return this.within(context.auth, companyId, ['transfer'], async (tx, auth) => {
      const run = await this.view(tx, companyId, id), bank = await this.privateValues(tx, companyId, 'bank');
      if (!['APPROVED', 'PAID'].includes(run.state)) conflict('PAYROLL_NOT_APPROVED', 'The transfer list is available after approval.');
      await this.audit.record({ ...context, auth: { ...auth, companyId }, entityType: 'PAYROLL', entityId: id, action: 'TRANSFER_LIST_VIEW', newValues: { version: run.version } }, tx);
      return { payDate: day(run.payDate), total: run.totalOutstanding, rows: run.employees.filter(e => !new D(e.outstanding).isZero()).map(e => { const b = bank(e.employeeId); return { employeeCode: e.employeeCode, employeeName: e.employeeName, bankName: b.bankName ?? null,
        accountNumber: b.accountNumber ?? null, accountHolder: b.accountHolder ?? null, amount: e.outstanding }; }) };
    });
  }
  /** Approved amounts per person for the accountant, and labour cost by actual hours per Project. */
  async summary(context: Context, companyId: string, id: string) {
    return this.within(context.auth, companyId, [], async (tx, auth) => {
      const run = await this.view(tx, companyId, id);
      if (!['APPROVED', 'PAID'].includes(run.state)) conflict('PAYROLL_NOT_APPROVED', 'The summary is available after approval.');
      const periods = new Set([day(run.periodStart), ...run.employees.flatMap(e => e.result?.corrections?.map(c => c.periodStart) ?? [])]);
      const batches = await tx.hrAttendanceBatch.findMany({ where: { companyId, periodStart: { in: [...periods].map(start => new Date(start)) } }, select: { projectId: true, periodStart: true, revisions: { orderBy: { version: 'desc' }, take: 1, select: { state: true, lines: { select: { employeeId: true, startMinute: true, endMinute: true,
        allocation: { select: { targetProjectId: true } } } } } } } });
      const worked = new Map<string, WorkedTime[]>();
      for (const batch of batches) for (const line of batch.revisions.filter(r => r.state === 'SUBMITTED').flatMap(r => r.lines)) {
        const key = day(batch.periodStart) + line.employeeId;
        worked.set(key, [...worked.get(key) ?? [], { projectId: line.allocation?.targetProjectId ?? batch.projectId, minutes: line.endMinute - line.startMinute }]);
      }
      const rows = run.employees.flatMap(e => e.result && !(e.left && !e.result.lines.length) ? [{ employeeId: e.employeeId, employeeCode: e.employeeCode, employeeName: e.employeeName, lines: e.result.lines, net: e.result.net, company: e.result.company, time: { late: e.result.lateMinutes, absent: e.result.absentMinutes, unpaidLeave: e.result.unpaidLeaveMinutes, paidLeave: e.result.paidLeaveMinutes, overtime: e.result.overtime }, fund: e.result.fund, fundEmployee: e.result.fundEmployee, cost: labourCost(e.result), shares: this.shares(e.employeeId, day(run.periodStart), e.result, worked) }] : []);
      const ids = [...new Set(rows.flatMap(r => r.shares).flatMap(s => s.projectId ? [s.projectId] : []))];
      const projects = new Map((await tx.project.findMany({ where: { id: { in: ids } }, select: { id: true, companyId: true, projectCode: true, projectName: true, company: { select: { companyCode: true } } } })).map(p => [p.id, p]));
      const totals = new Map<string, { projectId: string | null; label: string; otherCompany: string | null; minutes: number; amount: Prisma.Decimal }>();
      for (const share of rows.flatMap(r => r.shares)) {
        const project = share.projectId ? projects.get(share.projectId)! : null, label = project ? project.projectCode + ' · ' + project.projectName : share.minutes ? 'Office' : 'No time recorded', old = totals.get(share.projectId ?? label);
        totals.set(share.projectId ?? label, { projectId: share.projectId, label, otherCompany: project && project.companyId !== companyId ? project.company.companyCode : null, minutes: (old?.minutes ?? 0) + share.minutes, amount: (old?.amount ?? new D(0)).plus(share.amount) });
      }
      await this.audit.record({ ...context, auth: { ...auth, companyId }, entityType: 'PAYROLL', entityId: id, action: 'SUMMARY_VIEW', newValues: { version: run.version } }, tx);
      return { periodStart: day(run.periodStart), periodEnd: day(run.periodEnd), payDate: day(run.payDate), rows, total: rows.reduce((sum, r) => sum.plus(r.cost), new D(0)).toFixed(2),
        projects: [...totals.values()].map(t => ({ ...t, amount: t.amount.toFixed(2) })).sort((a, b) => a.label.localeCompare(b.label)) };
    });
  }
  /** Cost follows the hours of its own period; a correction follows the hours of the period it corrects. */
  private shares(employeeId: string, periodStart: string, result: PayResult, worked: ReadonlyMap<string, WorkedTime[]>): CostShare[] {
    return labourCosts(result).flatMap(({ periodStart: start, cost }) => splitCost(cost, worked.get((start ?? periodStart) + employeeId) ?? []) ?? [{ projectId: null, minutes: 0, amount: cost }])
      .filter(share => share.minutes > 0 || Number(share.amount) !== 0 || !result.corrections);
  }
  async payslips(context: Context, companyId: string, id: string) {
    return this.within(context.auth, companyId, [], async (tx, auth) => {
      const run = await this.view(tx, companyId, id), bank = await this.privateValues(tx, companyId, 'bank'), identity = await this.privateValues(tx, companyId, 'identity');
      if (!['APPROVED', 'PAID'].includes(run.state)) conflict('PAYROLL_NOT_APPROVED', 'Payslips are available after approval.');
      const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { companyName: true } }), date = day(run.payDate);
      await this.audit.record({ ...context, auth: { ...auth, companyId }, entityType: 'PAYROLL', entityId: id, action: 'PAYSLIP_VIEW', newValues: { version: run.version } }, tx);
      return { companyName: company.companyName, periodStart: day(run.periodStart), periodEnd: day(run.periodEnd), payDate: date, slips: run.employees.filter(e => !e.left || e.result!.lines.length).map(e => { const b = bank(e.employeeId), n = identity(e.employeeId).identityNumber;
        return { fileName: 'Slip-' + date.slice(2).replace(/-/g, '') + '-' + e.employeeCode + '-' + e.employeeName, employeeCode: e.employeeCode, employeeName: e.employeeName, jobTitle: e.jobTitle, bankName: b.bankName ?? null,
          accountNumber: b.accountNumber ? masked(b.accountNumber) : null, identityNumber: n ? masked(n) : null, adjustments: e.input!.adjustments, result: e.result! }; }) };
    });
  }
}
