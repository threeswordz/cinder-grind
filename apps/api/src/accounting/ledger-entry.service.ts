import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { person, stepConflict as conflict, stepDenied as denied, stepMissing as missing, withinStep, type StepContext, type StepTx as Tx } from '../finance/finance-step';
import { chequeInvalid as invalid } from '../finance/payment-cheque-contract';
import { PayrollBankTransfers } from '../payroll/payroll-bank-transfers';
import { PrismaService } from '../prisma/prisma.service';
import { debtSide, holdReason, LEDGER_SOURCE, movementKey, ruleFor, sheetDigest, SHEET_LIMIT, sourceEventKey, type Decision, type LedgerKind, type Movement, type RuleInput, type SheetInput } from './ledger-entry-contract';

type Auth = StepContext['auth'];
// The ledger covers the whole Company, so a partial Project view cannot prepare it.
export const LEDGER_VIEW = ['accounting.entry.view', 'projects.access_all'], LEDGER_PREPARE = 'accounting.entry.prepare', LEDGER_APPROVE = 'accounting.entry.approve';
const day = (date: Date) => date.toISOString().slice(0, 10);
const account = { select: { id: true, code: true, name: true, isActive: true } } as const;
const ruleSelect = { id: true, kind: true, effectiveFrom: true, reference: true, state: true, reason: true, createdAt: true, decidedAt: true, debitAccount: account, creditAccount: account,
  preparedBy: person, decidedBy: person } satisfies Prisma.LedgerEntryRuleSelect;
const project = { select: { id: true, projectCode: true } } as const;
const sheetSelect = { id: true, periodId: true, state: true, digest: true, reason: true, createdAt: true, decidedAt: true, preparedBy: person, decidedBy: person,
  entries: { orderBy: [{ occurredOn: 'asc' }, { kind: 'asc' }, { id: 'asc' }], select: { id: true, kind: true, sourceId: true, occurredOn: true, amount: true, detail: true, ruleId: true, journalId: true, projectId: true, project,
    rule: { select: { debitAccount: account, creditAccount: account } } } } } satisfies Prisma.LedgerEntryBatchSelect;
type Period = { id: string; startDate: Date; endDate: Date; closedAt: Date | null };

@Injectable()
export class LedgerEntryService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly salaries: PayrollBankTransfers) {}

  async setup(auth: Auth) {
    return withinStep(this.prisma, auth, LEDGER_VIEW, async (tx, { companyId }) => ({
      accounts: await tx.glAccount.findMany({ where: { companyId, isActive: true }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, accountType: true } }),
      periods: await tx.glPeriod.findMany({ where: { companyId }, orderBy: { startDate: 'desc' }, take: 60, select: { id: true, startDate: true, endDate: true, closedAt: true } }),
      rules: await tx.ledgerEntryRule.findMany({ where: { companyId }, orderBy: [{ kind: 'asc' }, { effectiveFrom: 'desc' }, { createdAt: 'desc' }], take: 500, select: ruleSelect }) }));
  }

  async proposeRule(context: StepContext, input: RuleInput) {
    return withinStep(this.prisma, context.auth, [...LEDGER_VIEW, LEDGER_PREPARE], async (tx, auth) => {
      const { companyId } = auth, prior = await tx.ledgerEntryRule.findFirst({ where: { id: input.id, companyId } });
      if (prior) {
        const same = prior.preparedByUserId === auth.userId && prior.kind === input.kind && day(prior.effectiveFrom) === day(input.effectiveFrom) && prior.debitAccountId === input.debitAccountId
          && prior.creditAccountId === input.creditAccountId && prior.reference === input.reference;
        return same ? this.rule(tx, companyId, input.id) : conflict('IDEMPOTENCY_KEY_REUSED', 'This rule was already sent with different details.');
      }
      if (await tx.glAccount.count({ where: { companyId, isActive: true, id: { in: [input.debitAccountId, input.creditAccountId] } } }) !== 2) invalid('debitAccountId', 'Choose active accounts of this company.');
      const debt = debtSide(input.kind);
      if (debt && !await tx.glAccount.count({ where: { companyId, id: input[debt], accountType: 'LIABILITY' } })) invalid(debt, 'Borrowed money is a debt, so choose a liability account here. It is never income.');
      await this.openDates(tx, companyId, input.kind, input.effectiveFrom);
      await tx.ledgerEntryRule.create({ data: { ...input, companyId, preparedByUserId: auth.userId } });
      const row = await this.rule(tx, companyId, input.id);
      await this.audit.record({ ...context, auth, entityType: 'LEDGER_ENTRY_RULE', entityId: row.id, action: 'PREPARE', newValues: this.ruleFacts(row) }, tx);
      return row;
    });
  }
  async decideRule(context: StepContext, id: string, input: Decision) {
    return withinStep(this.prisma, context.auth, [...LEDGER_VIEW, LEDGER_APPROVE], async (tx, auth) => {
      const { companyId } = auth, row = await this.rule(tx, companyId, id), state = input.accept ? 'APPROVED' : 'REJECTED';
      if (row.state === state && row.decidedBy?.id === auth.userId && row.reason === input.reason) return row;
      if (row.state !== 'PREPARED') return conflict('LEDGER_RULE_DECIDED', 'This rule was already decided. Reload the page.');
      if (row.preparedBy.id === auth.userId) denied('LEDGER_SELF_APPROVAL', 'Someone else must decide a rule that you prepared.');
      if (input.accept) {
        if (!row.debitAccount.isActive || !row.creditAccount.isActive) conflict('LEDGER_ACCOUNT_INACTIVE', 'One of these accounts is no longer in use.');
        await this.openDates(tx, companyId, row.kind, row.effectiveFrom);
      }
      await tx.ledgerEntryRule.update({ where: { id }, data: { state, reason: input.reason, decidedByUserId: auth.userId, decidedAt: new Date() } });
      if (input.accept) {
        // The ledger's own rule record carries the same id, so every journal leads back to both people.
        const last = await tx.glRuleRevision.aggregate({ where: { companyId, ruleCode: row.kind }, _max: { version: true } });
        await tx.glRuleRevision.create({ data: { id, companyId, ruleCode: row.kind, version: (last._max.version ?? 0) + 1, sourceType: LEDGER_SOURCE, evidenceReference: LEDGER_SOURCE + ':' + id } });
      }
      await this.audit.record({ ...context, auth, entityType: 'LEDGER_ENTRY_RULE', entityId: id, action: input.accept ? 'APPROVE' : 'REJECT', newValues: { ...this.ruleFacts(row), state, reason: input.reason } }, tx);
      return this.rule(tx, companyId, id);
    });
  }
  /** A rule may not take over a movement that already used an older one, or the ledger would disagree with its own rules. */
  private async openDates(tx: Tx, companyId: string, kind: string, effectiveFrom: Date) {
    if (await tx.ledgerEntryRule.count({ where: { companyId, kind, effectiveFrom, state: 'APPROVED' } })) conflict('LEDGER_RULE_EXISTS', 'An approved rule for this kind already starts on this date.');
    const used = await tx.ledgerEntry.findFirst({ where: { companyId, kind, live: true, occurredOn: { gte: effectiveFrom }, rule: { effectiveFrom: { lt: effectiveFrom } } }, orderBy: { occurredOn: 'desc' }, select: { occurredOn: true } });
    if (used) conflict('LEDGER_RULE_TOO_EARLY', 'Entries up to ' + day(used.occurredOn) + ' already use the older rule. Start this one later.');
  }
  private async rule(tx: Tx, companyId: string, id: string) {
    return await tx.ledgerEntryRule.findFirst({ where: { id, companyId }, select: ruleSelect }) ?? missing('LEDGER_RULE_NOT_FOUND');
  }
  private ruleFacts(row: Prisma.LedgerEntryRuleGetPayload<{ select: typeof ruleSelect }>) {
    return { kind: row.kind, effectiveFrom: day(row.effectiveFrom), debitAccount: row.debitAccount.code, creditAccount: row.creditAccount.code, reference: row.reference };
  }

  /** Every movement of the period: in the ledger, on a sheet, ready, or held with its reason. */
  async period(auth: Auth, periodId: string) {
    return withinStep(this.prisma, auth, LEDGER_VIEW, (tx, live) => this.view(tx, live.companyId, periodId));
  }
  private async view(tx: Tx, companyId: string, periodId: string) {
    const period = await this.find(tx, companyId, periodId), { rows, ready } = await this.state(tx, companyId, period);
    const projects = new Map((await tx.project.findMany({ where: { companyId, id: { in: [...new Set(rows.flatMap(row => row.projectId ?? []))] } }, select: project.select })).map(row => [row.id, row]));
    const sheets = await tx.ledgerEntryBatch.findMany({ where: { companyId, periodId }, orderBy: { createdAt: 'desc' }, take: 50, select: sheetSelect });
    return { period, sheets, sheetLimit: SHEET_LIMIT, digest: ready.length ? sheetDigest(periodId, ready) : null, movements: rows.map(({ projectId, ruleId: _, ...row }) => ({ ...row, project: projectId ? projects.get(projectId) ?? null : null })) };
  }
  private async find(tx: Tx, companyId: string, id: string): Promise<Period> {
    return await tx.glPeriod.findFirst({ where: { id, companyId }, select: { id: true, startDate: true, endDate: true, closedAt: true } }) ?? missing('LEDGER_PERIOD_NOT_FOUND');
  }
  private async movements(tx: Tx, companyId: string, period: Period): Promise<Movement[]> {
    const rows = await tx.$queryRaw<Array<{ kind: LedgerKind; source_id: string; occurred_on: Date; amount: Prisma.Decimal; project_id: string | null; detail: string }>>`
      SELECT kind,source_id,occurred_on,amount,project_id,detail FROM public.ledger_movements(${companyId}::uuid,${day(period.startDate)}::date,${day(period.endDate)}::date)`;
    // Salary amounts are encrypted; Payroll gives only the total of each bank transfer.
    const salaries = (await this.salaries.list(tx, companyId, period.endDate)).filter(row => row.paidOn >= period.startDate);
    return [...rows.map(row => ({ kind: row.kind, sourceId: row.source_id, occurredOn: row.occurred_on, amount: row.amount, projectId: row.project_id, detail: row.detail })),
      ...salaries.map(row => ({ kind: 'SALARY_PAID' as const, sourceId: row.id, occurredOn: row.paidOn, amount: row.amount, projectId: null, detail: 'Salaries ' + day(row.periodStart) + ' to ' + day(row.periodEnd) }))]
      .sort((a, b) => a.occurredOn.getTime() - b.occurredOn.getTime() || (movementKey(a) < movementKey(b) ? -1 : 1));
  }
  private async state(tx: Tx, companyId: string, period: Period) {
    const movements = await this.movements(tx, companyId, period);
    const taken = new Map((await tx.ledgerEntry.findMany({ where: { companyId, live: true, sourceId: { in: movements.map(row => row.sourceId) } }, select: { kind: true, sourceId: true, journalId: true } }))
      .map(row => [row.kind + ':' + row.sourceId, row.journalId ? 'POSTED' as const : 'ON_SHEET' as const]));
    const rules = await tx.ledgerEntryRule.findMany({ where: { companyId, state: 'APPROVED', effectiveFrom: { lte: period.endDate } }, select: ruleSelect });
    const rows = movements.map(row => {
      const rule = ruleFor(rules, row), used = taken.get(movementKey(row)), hold = used ? null : holdReason(period.closedAt !== null, rule);
      return { ...row, ruleId: rule?.id ?? null, debitAccount: rule?.debitAccount ?? null, creditAccount: rule?.creditAccount ?? null, status: used ?? (hold ? 'HELD' as const : 'READY' as const), hold };
    });
    return { rows, ready: rows.flatMap(row => row.status === 'READY' && row.ruleId ? [{ ...row, ruleId: row.ruleId }] : []).slice(0, SHEET_LIMIT) };
  }

  /** For the month close: movements of the period that are not in the ledger yet. */
  async outstanding(tx: Tx, companyId: string, period: Period) {
    const { rows } = await this.state(tx, companyId, period), count = (...statuses: string[]) => rows.filter(row => statuses.includes(row.status)).length;
    return { waiting: count('READY', 'ON_SHEET'), held: count('HELD') };
  }

  /** Puts exactly the movements this person saw as ready on one sheet for someone else to check. */
  async prepare(context: StepContext, periodId: string, input: SheetInput) {
    return withinStep(this.prisma, context.auth, [...LEDGER_VIEW, LEDGER_PREPARE], async (tx, auth) => {
      const { companyId } = auth, prior = await tx.ledgerEntryBatch.findFirst({ where: { id: input.id, companyId } });
      if (prior) return prior.periodId === periodId && prior.preparedByUserId === auth.userId && prior.digest === input.digest ? this.view(tx, companyId, periodId) : conflict('IDEMPOTENCY_KEY_REUSED', 'This sheet was already sent with different details.');
      const period = await this.find(tx, companyId, periodId);
      if (period.closedAt) conflict('LEDGER_PERIOD_CLOSED', 'This period is closed.');
      if (await tx.ledgerEntryBatch.count({ where: { companyId, periodId, state: 'PREPARED' } })) conflict('LEDGER_SHEET_OPEN', 'A sheet for this period already waits for a decision.');
      const { ready } = await this.state(tx, companyId, period);
      if (!ready.length || sheetDigest(periodId, ready) !== input.digest) conflict('LEDGER_SHEET_STALE', 'The movements or rules changed. Reload and check them again.');
      await tx.ledgerEntryBatch.create({ data: { ...input, companyId, periodId, preparedByUserId: auth.userId } });
      await tx.ledgerEntry.createMany({ data: ready.map(row => ({ companyId, batchId: input.id, kind: row.kind, sourceId: row.sourceId, occurredOn: row.occurredOn, amount: row.amount, projectId: row.projectId, detail: row.detail, ruleId: row.ruleId })) });
      await this.audit.record({ ...context, auth, entityType: 'LEDGER_ENTRY_SHEET', entityId: input.id, action: 'PREPARE', newValues: { period: day(period.startDate), entries: ready.length, digest: input.digest } }, tx);
      return this.view(tx, companyId, periodId);
    });
  }

  /** Posting writes one balanced, permanent journal for each entry. Returning the sheet releases every movement. */
  async decide(context: StepContext, id: string, input: Decision) {
    return withinStep(this.prisma, context.auth, [...LEDGER_VIEW, LEDGER_APPROVE], async (tx, auth) => {
      const { companyId } = auth, state = input.accept ? 'POSTED' : 'RETURNED';
      await tx.$queryRaw`SELECT id FROM ledger_entry_batches WHERE id=${id}::uuid AND company_id=${companyId}::uuid FOR UPDATE`;
      const sheet = await tx.ledgerEntryBatch.findFirst({ where: { id, companyId }, select: sheetSelect }) ?? missing('LEDGER_SHEET_NOT_FOUND');
      if (sheet.digest !== input.digest) conflict('LEDGER_SHEET_STALE', 'This is not the sheet you opened. Reload and check it again.');
      if (sheet.state === state && sheet.decidedBy?.id === auth.userId && sheet.reason === input.reason) return this.view(tx, companyId, sheet.periodId);
      if (sheet.state !== 'PREPARED') return conflict('LEDGER_SHEET_DECIDED', 'This sheet was already decided. Reload the page.');
      if (sheet.preparedBy.id === auth.userId) denied('LEDGER_SELF_APPROVAL', 'Someone else must decide a sheet that you prepared.');
      const period = await this.find(tx, companyId, sheet.periodId), journals = sheet.entries.map(entry => ({ entry, journalId: randomUUID() }));
      if (input.accept) await this.unchanged(tx, companyId, period, sheet.entries);
      await tx.ledgerEntryBatch.update({ where: { id }, data: { state, reason: input.reason, decidedByUserId: auth.userId, decidedAt: new Date() } });
      if (input.accept) {
        await tx.glJournal.createMany({ data: journals.map(({ entry, journalId }) => ({ id: journalId, companyId, periodId: sheet.periodId, ruleRevisionId: entry.ruleId, sourceType: LEDGER_SOURCE,
          sourceEventKey: sourceEventKey({ kind: entry.kind as LedgerKind, sourceId: entry.sourceId }), postingDate: entry.occurredOn, actorUserId: auth.userId })) });
        await tx.glJournalLine.createMany({ data: journals.flatMap(({ entry, journalId }) => [entry.rule.debitAccount, entry.rule.creditAccount].map(({ id: accountId }, i) => ({ companyId, journalId, lineNo: i + 1, accountId,
          projectId: entry.projectId, side: i ? 'CREDIT' : 'DEBIT', amountSatang: BigInt(entry.amount.times(100).toFixed(0)) }))) });
        await tx.glJournal.updateMany({ where: { companyId, id: { in: journals.map(row => row.journalId) } }, data: { sealedAt: new Date() } });
        await tx.$executeRaw`UPDATE ledger_entries e SET journal_id=x.journal_id FROM unnest(${journals.map(row => row.entry.id)}::uuid[],${journals.map(row => row.journalId)}::uuid[]) AS x(id,journal_id) WHERE e.id=x.id AND e.batch_id=${id}::uuid`;
      } else await tx.ledgerEntry.updateMany({ where: { companyId, batchId: id }, data: { live: false } });
      await this.audit.record({ ...context, auth, entityType: 'LEDGER_ENTRY_SHEET', entityId: id, action: input.accept ? 'POST' : 'RETURN', newValues: { period: day(period.startDate), entries: sheet.entries.length, digest: sheet.digest, reason: input.reason } }, tx);
      return this.view(tx, companyId, sheet.periodId);
    });
  }
  private async unchanged(tx: Tx, companyId: string, period: Period, entries: Prisma.LedgerEntryBatchGetPayload<{ select: typeof sheetSelect }>['entries']) {
    if (period.closedAt) conflict('LEDGER_PERIOD_CLOSED', 'This period is closed.');
    if (entries.some(row => !row.rule.debitAccount.isActive || !row.rule.creditAccount.isActive)) conflict('LEDGER_ACCOUNT_INACTIVE', 'An account on this sheet is no longer in use. Return the sheet.');
    const now = new Map((await this.movements(tx, companyId, period)).map(row => [movementKey(row), row]));
    const changed = entries.filter(row => { const live = now.get(row.kind + ':' + row.sourceId); return !live || !live.amount.equals(row.amount) || day(live.occurredOn) !== day(row.occurredOn) || live.projectId !== row.projectId; });
    if (changed.length) conflict('LEDGER_SOURCE_CHANGED', 'A movement on this sheet has changed since it was prepared: ' + changed.slice(0, 5).map(row => row.detail).join('; ') + '. Return the sheet.');
  }
}
