import { createHash } from 'node:crypto';

import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { exactBankCandidates } from '../accounting/bank-exact-candidate-core';
import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import { PrismaService } from '../prisma/prisma.service';
import { bankActions, bankCommand, bankProblems, monthEnd, nextMonth, type BankAction, type BankLine, type BankStart } from './bank-reconciliation-contract';
import { chequeInvalid as invalid, chequeToday } from './payment-cheque-contract';

type Tx = Prisma.TransactionClient;
type Auth = AuthenticatedUserContext;
type Context = { auth: Auth; correlationId?: string };
const PREPARE = 'finance.bank_reconciliation.prepare', LIMIT = 2000;
const person = { select: { id: true, displayName: true } } as const;
const paymentSelect = { id: true, paymentNumber: true, paymentDate: true, paymentDirection: true, amount: true, paymentMethod: true, reference: true, state: true,
  project: { select: { projectCode: true } }, supplier: { select: { supplierName: true } }, customer: { select: { customerName: true } },
  subcontractor: { select: { subcontractorName: true } } } satisfies Prisma.PaymentSelect;
type Listed = Prisma.PaymentGetPayload<{ select: typeof paymentSelect }>;
// A reimbursement transfer is matched by its PAY event, so a failed and repeated transfer stays distinct.
const transferSelect = { id: true, version: true, reimbursement: { select: { amount: true, state: true, paymentMethod: true, paidOn: true, paymentReference: true, claimant: { select: { displayName: true } }, project: { select: { projectCode: true } },
  events: { where: { action: { in: ['PAY', 'FAIL'] } }, select: { version: true, action: true } } } } } satisfies Prisma.EmployeeReimbursementEventSelect;
const listed = ({ id, version, reimbursement: r }: Prisma.EmployeeReimbursementEventGetPayload<{ select: typeof transferSelect }>): Listed => ({ id, paymentNumber: 'Reimbursement', paymentDate: r.paidOn ?? new Date(0), paymentDirection: 'OUTBOUND', amount: r.amount,
  paymentMethod: 'Bank transfer', reference: r.paymentReference, project: r.project, supplier: { supplierName: r.claimant.displayName }, customer: null, subcontractor: null,
  state: ['PAID', 'RECEIVED'].includes(r.state) && r.paymentMethod === 'TRANSFER' && !r.events.some(e => e.action === 'FAIL' && e.version > version) ? 'APPROVED' : 'FAILED' });
const include = { preparedBy: person, checkedBy: person, lines: { orderBy: { lineNumber: 'asc' }, include: { matches: { orderBy: { paymentId: 'asc' }, select: { payment: { select: paymentSelect } } }, reimbursements: { orderBy: { eventId: 'asc' }, select: { event: { select: transferSelect } } } } },
  events: { orderBy: { version: 'asc' }, select: { id: true, version: true, action: true, state: true, note: true, recordedAt: true, actor: person } } } satisfies Prisma.BankReconciliationInclude;
type Stored = Prisma.BankReconciliationGetPayload<{ include: typeof include }>;
type Row = Omit<Stored, 'lines'> & { lines: (Omit<Stored['lines'][number], 'reimbursements'>)[] };
const merged = (row: Stored): Row => ({ ...row, lines: row.lines.map(({ reimbursements, ...line }) => ({ ...line, matches: [...line.matches, ...reimbursements.map(r => ({ payment: listed(r.event) }))] })) });
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict = (name: string, detail: string): never => { throw new ConflictException({ code: name, detail }); };
const missing = (): never => { throw new NotFoundException({ code: 'BANK_RECONCILIATION_NOT_FOUND' }); };
const day = (date: Date) => date.toISOString().slice(0, 10);

@Injectable()
export class BankReconciliationService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  // A bank account serves every Project, so a partial Project view cannot reconcile it.
  private async within<T>(auth: Auth, required: readonly string[], work: (tx: Tx, auth: Auth) => Promise<T>) {
    try {
      return await withXpAuthorityRead(this.prisma, auth, async ({ tx, auth: live }) => {
        if (!['finance.bank_reconciliation.view', 'finance.payment.view', 'projects.access_all', ...required].every(code => live.permissions.includes(code))) {
          throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
        }
        return work(tx, live);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2034' || error.code === 'P2010' && ['40001', '40P01'].includes(String(error.meta?.code)))) {
        return conflict('BANK_RECONCILIATION_RETRY', 'Another change happened at the same time. Reload and retry the same request.');
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return conflict('BANK_RECONCILIATION_DUPLICATE', 'This account already has a record for this month, or a payment is already matched on another statement.');
      }
      throw error;
    }
  }
  private async replayed(tx: Tx, auth: Auth, requestKey: string, bodyDigest: string) {
    const event = await tx.bankReconciliationEvent.findUnique({ where: { companyId_actorUserId_requestKey: { companyId: auth.companyId, actorUserId: auth.userId, requestKey } } });
    if (event && event.bodyDigest !== bodyDigest) return conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different action.');
    return event;
  }
  private async row(tx: Tx, auth: Auth, id: string): Promise<Row> {
    return merged(await tx.bankReconciliation.findFirst({ where: { id, companyId: auth.companyId }, include }) ?? missing());
  }
  /** Approved payments and reimbursement transfers up to the month end that no statement shows yet. */
  private async open(tx: Tx, row: Pick<Row, 'companyId' | 'month'>) {
    const rows = await tx.payment.findMany({ where: { companyId: row.companyId, state: 'APPROVED', currencyCode: 'THB', paymentDate: { lte: monthEnd(row.month) }, bankMatch: { is: null } },
      select: paymentSelect, orderBy: [{ paymentDate: 'desc' }, { id: 'asc' }], take: LIMIT + 1 });
    const events = await tx.employeeReimbursementEvent.findMany({ where: { companyId: row.companyId, action: 'PAY', bankMatch: { is: null }, reimbursement: { state: { in: ['PAID', 'RECEIVED'] }, paymentMethod: 'TRANSFER', paidOn: { lte: monthEnd(row.month) } } },
      select: transferSelect, orderBy: [{ recordedAt: 'desc' }, { id: 'asc' }], take: LIMIT + 1 });
    rows.push(...events.map(listed).filter(item => item.state === 'APPROVED'));
    return rows.length > LIMIT ? conflict('BANK_RECONCILIATION_TOO_MANY', 'More than 2,000 payments are waiting to be matched.') : rows;
  }
  // The only payment and the only line with this amount and direction. A person still accepts it.
  private suggestions(row: Row, open: Awaited<ReturnType<BankReconciliationService['open']>>) {
    const tuple = (direction: string, amount: Prisma.Decimal) => ({ date: '', direction, satang: amount.times(100).toFixed(0), reference: '' });
    return exactBankCandidates(row.lines.flatMap(line => line.explanation || line.matches.length ? [] : [{ index: line.lineNumber, row: tuple(line.direction, line.amount) }]),
      open.map((payment, index) => ({ index, row: tuple(payment.paymentDirection, payment.amount) }))).matches.map(match => ({ lineNumber: match.bankRow, paymentId: open[match.paymentRow]!.id }));
  }
  private async view(tx: Tx, auth: Auth, id: string) {
    const row = await this.row(tx, auth, id), problems = bankProblems(row), draft = row.state === 'DRAFT', payments = draft ? await this.open(tx, row) : [];
    const sent = draft ? null : await tx.bankReconciliationEvent.findFirst({ where: { reconciliationId: id, action: 'SUBMIT' }, orderBy: { version: 'desc' }, select: { snapshot: true } });
    return { ...row, ...problems, payments, suggestions: draft ? this.suggestions(row, payments) : [],
      outstanding: draft ? payments.map(p => this.brief(p)) : (sent?.snapshot as { outstanding?: unknown[] } | null)?.outstanding ?? [] };
  }
  private brief(payment: Prisma.PaymentGetPayload<{ select: typeof paymentSelect }>) {
    return { id: payment.id, paymentNumber: payment.paymentNumber, date: day(payment.paymentDate), direction: payment.paymentDirection, amount: payment.amount.toFixed(2), method: payment.paymentMethod,
      party: payment.supplier?.supplierName ?? payment.customer?.customerName ?? payment.subcontractor?.subcontractorName ?? null };
  }

  async list(auth: Auth) {
    return this.within(auth, [], async tx => {
      const rows = await tx.bankReconciliation.findMany({ where: { companyId: auth.companyId, state: { not: 'CANCELLED' } }, orderBy: [{ month: 'desc' }, { bankName: 'asc' }, { accountNumber: 'asc' }], take: 240,
        select: { id: true, bankName: true, accountNumber: true, month: true, openingBalance: true, closingBalance: true, state: true, version: true, preparedBy: person, checkedBy: person, checkedAt: true } });
      // Each known account is due again on the 1st, one month after its latest record.
      const today = chequeToday(), latest = new Map<string, (typeof rows)[number]>();
      for (const row of rows) if (!latest.has(row.bankName + '|' + row.accountNumber)) latest.set(row.bankName + '|' + row.accountNumber, row);
      return { reconciliations: rows, due: [...latest.values()].filter(row => day(nextMonth(row.month, 2)) <= today).map(row => ({ bankName: row.bankName, accountNumber: row.accountNumber,
        month: day(nextMonth(row.month)).slice(0, 7), dueOn: day(nextMonth(row.month, 2)), openingBalance: row.closingBalance })) };
    });
  }
  async detail(auth: Auth, id: string) {
    return this.within(auth, [], (tx, live) => this.view(tx, live, id));
  }
  async start(context: Context, input: BankStart) {
    const bodyDigest = digest(['START', input]);
    return this.within(context.auth, [PREPARE], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return this.view(tx, auth, prior.reconciliationId);
      if (day(input.month) > chequeToday()) invalid('month', 'This month has not started.');
      const { requestKey, ...facts } = input, row = await tx.bankReconciliation.create({ data: { ...facts, companyId: auth.companyId, preparedByUserId: auth.userId }, include });
      await this.record(tx, { ...context, auth }, row, 'START', requestKey, bodyDigest, null, {});
      return this.view(tx, auth, row.id);
    });
  }
  async command(context: Context, id: string, action: BankAction, raw: Record<string, unknown>) {
    const rule = bankActions[action];
    return this.within(context.auth, [rule.permission], async (tx, auth) => {
      await tx.$queryRaw`SELECT id FROM bank_reconciliations WHERE id=${id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
      const current = await this.row(tx, auth, id), input = bankCommand(action, raw, { from: day(current.month), to: day(monthEnd(current.month)) }), bodyDigest = digest([action, id, input]);
      if (await this.replayed(tx, auth, input.requestKey, bodyDigest)) return this.view(tx, auth, id);
      if (current.version !== input.expectedVersion || current.state !== rule.from) return conflict('BANK_RECONCILIATION_STALE', 'This record has changed or does not take this step. Reload and review it.');
      const data: Prisma.BankReconciliationUncheckedUpdateInput = { state: rule.to, version: { increment: 1 } };
      let snapshot: Prisma.InputJsonObject = {};
      if (input.statement) {
        const { lines, ...balances } = input.statement;
        await this.replace(tx, auth, current, lines);
        Object.assign(data, balances, { preparedByUserId: auth.userId });
        snapshot = this.snapshot({ ...current, ...balances }, lines);
      }
      if (action === 'CANCEL') await this.replace(tx, auth, current, []);
      if (action === 'SUBMIT') {
        await this.ready(tx, current);
        data.preparedByUserId = auth.userId;
        snapshot = { ...this.snapshot(current, current.lines.map(line => ({ ...line, paymentIds: line.matches.map(m => m.payment.id) }))), outstanding: (await this.open(tx, current)).map(p => this.brief(p)) };
      }
      if (rule.from === 'SUBMITTED' && await tx.bankReconciliationEvent.count({ where: { reconciliationId: id, actorUserId: auth.userId, action: { in: ['START', 'SAVE', 'SUBMIT'] } } })) {
        throw new ForbiddenException({ code: 'BANK_RECONCILIATION_SELF_CHECK', detail: 'Someone who did not prepare this month must check it.' });
      }
      if (action === 'CHECK') {
        this.resolved(current);
        Object.assign(data, { checkedByUserId: auth.userId, checkedAt: new Date() });
      }
      const next = await tx.bankReconciliation.update({ where: { id }, data, include });
      await this.record(tx, { ...context, auth }, next, action, input.requestKey, bodyDigest, input.reason, snapshot);
      return this.view(tx, auth, id);
    });
  }

  private async replace(tx: Tx, auth: Auth, row: Row, lines: readonly BankLine[]) {
    const ids = lines.flatMap(line => line.paymentIds), found = new Map((await tx.payment.findMany({ where: { id: { in: ids }, companyId: auth.companyId, state: 'APPROVED', currencyCode: 'THB',
      paymentDate: { lte: monthEnd(row.month) } }, select: { id: true, projectId: true, paymentDirection: true } })).map(p => [p.id, p]));
    const transfers = new Set((await tx.employeeReimbursementEvent.findMany({ where: { id: { in: ids.filter(id => !found.has(id)) }, companyId: auth.companyId, action: 'PAY', reimbursement: { paidOn: { lte: monthEnd(row.month) } } }, select: transferSelect })).map(listed).filter(item => item.state === 'APPROVED').map(item => item.id));
    if (lines.some(line => line.paymentIds.some(id => (transfers.has(id) ? 'OUTBOUND' : found.get(id)?.paymentDirection) !== line.direction))) {
      invalid('paymentIds', 'Match only approved payments of this company, in the same direction, dated on or before the month end.');
    }
    await tx.bankStatementReimbursement.deleteMany({ where: { reconciliationId: row.id } });
    await tx.bankStatementMatch.deleteMany({ where: { reconciliationId: row.id } });
    await tx.bankStatementLine.deleteMany({ where: { reconciliationId: row.id } });
    const own = { companyId: auth.companyId, reconciliationId: row.id };
    await tx.bankStatementLine.createMany({ data: lines.map(({ paymentIds: _, ...line }, i) => ({ ...own, ...line, lineNumber: i + 1 })) });
    await tx.bankStatementMatch.createMany({ data: lines.flatMap((line, i) => line.paymentIds.filter(id => !transfers.has(id)).map(paymentId => ({ ...own, lineNumber: i + 1, paymentId, projectId: found.get(paymentId)!.projectId }))) });
    await tx.bankStatementReimbursement.createMany({ data: lines.flatMap((line, i) => line.paymentIds.filter(id => transfers.has(id)).map(eventId => ({ ...own, lineNumber: i + 1, eventId }))) });
  }
  private resolved(row: Row) {
    const { difference, unresolvedLines } = bankProblems(row);
    if (!difference.isZero()) conflict('BANK_RECONCILIATION_UNBALANCED', 'The statement does not add up. Difference: THB ' + difference.toFixed(2) + '.');
    if (unresolvedLines.length) conflict('BANK_RECONCILIATION_UNRESOLVED', 'Match or explain these lines first: ' + unresolvedLines.slice(0, 20).join(', ') + '.');
  }
  private async ready(tx: Tx, row: Row) {
    if (day(monthEnd(row.month)) >= chequeToday()) conflict('BANK_RECONCILIATION_MONTH_OPEN', 'This month has not ended yet.');
    this.resolved(row);
    const prior = await tx.bankReconciliation.findFirst({ where: { companyId: row.companyId, bankName: row.bankName, accountNumber: row.accountNumber, month: nextMonth(row.month, -1), state: { not: 'CANCELLED' } } });
    if (prior && (prior.state !== 'CHECKED' || !prior.closingBalance.equals(row.openingBalance))) {
      conflict('BANK_RECONCILIATION_PRIOR_MONTH', prior.state !== 'CHECKED' ? 'The month before must be checked first.' : 'The opening balance must equal last month\'s checked closing balance.');
    }
  }
  private snapshot(row: Pick<Row, 'openingBalance' | 'closingBalance'>, lines: ReadonlyArray<Pick<BankLine, 'occurredOn' | 'amount' | 'reference' | 'description' | 'explanation' | 'paymentIds'> & { direction: string }>) {
    return { openingBalance: row.openingBalance.toFixed(2), closingBalance: row.closingBalance.toFixed(2), lines: lines.map(line => ({ date: day(line.occurredOn), direction: line.direction,
      amount: line.amount.toFixed(2), reference: line.reference, description: line.description, explanation: line.explanation, paymentIds: [...line.paymentIds] })) };
  }
  private async record(tx: Tx, context: Context, row: Row, action: string, requestKey: string, bodyDigest: string, note: string | null, snapshot: Prisma.InputJsonObject) {
    await tx.bankReconciliationEvent.create({ data: { companyId: row.companyId, reconciliationId: row.id, version: row.version, actorUserId: context.auth.userId, requestKey, bodyDigest, action, state: row.state, note, snapshot } });
    await this.audit.record({ ...context, entityType: 'BANK_RECONCILIATION', entityId: row.id, action, newValues: { month: day(row.month).slice(0, 7), state: row.state, version: row.version,
      openingBalance: row.openingBalance.toFixed(2), closingBalance: row.closingBalance.toFixed(2), lines: row.lines.length, note } }, tx);
  }
}
