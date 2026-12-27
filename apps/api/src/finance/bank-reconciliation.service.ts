import { createHash } from 'node:crypto';

import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { exactBankCandidates } from '../accounting/bank-exact-candidate-core';
import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import { PayrollBankTransfers } from '../payroll/payroll-bank-transfers';
import { PrismaService } from '../prisma/prisma.service';
import { bankActions, bankCommand, bankProblems, monthEnd, nextMonth, type BankAction, type BankLine, type BankStart, type LatePayment } from './bank-reconciliation-contract';
import { chequeInvalid as invalid, chequeToday } from './payment-cheque-contract';

const day = (date: Date) => date.toISOString().slice(0, 10);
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
// Cash drawn from the bank for the main fund, or surplus main-fund cash paid in.
const cashWhere = { action: 'RECEIVE', fund: { kind: 'MAIN' }, request: { is: { kind: { in: ['TOP_UP', 'RETURN'] } } } } satisfies Prisma.PettyCashEventWhereInput;
const cashSelect = { id: true, note: true, request: { select: { kind: true, settledAmount: true, settledOn: true } } } satisfies Prisma.PettyCashEventSelect;
const other = (id: string, paymentNumber: string, detail: string, date: Date, direction: 'INBOUND' | 'OUTBOUND', amount: Prisma.Decimal): Listed => ({ id, paymentNumber, paymentDate: date, paymentDirection: direction, amount, paymentMethod: null, reference: null, state: 'APPROVED',
  project: { projectCode: '' }, supplier: { supplierName: detail }, customer: null, subcontractor: null });
const cashListed = ({ id, request }: Prisma.PettyCashEventGetPayload<{ select: typeof cashSelect }>) => other(id, 'Petty cash', request!.kind === 'RETURN' ? 'Surplus paid into the bank' : 'Cash for the main fund', request!.settledOn!, request!.kind === 'RETURN' ? 'INBOUND' : 'OUTBOUND', request!.settledAmount!);
// Income outside the contract is matched by its RECEIVE event. The bank shows what arrived, after any tax the payer kept back.
const incomeWhere = { action: 'RECEIVE', income: { state: 'RECEIVED', receivedMethod: { in: ['TRANSFER', 'CHEQUE'] } } } satisfies Prisma.OtherIncomeEventWhereInput;
const incomeSelect = { id: true, version: true, income: { select: { payerName: true, amount: true, withheldAmount: true, state: true, receivedMethod: true, receivedOn: true, receivedReference: true, project: { select: { projectCode: true } },
  events: { where: { action: 'RETURN' }, select: { version: true } } } } } satisfies Prisma.OtherIncomeEventSelect;
const incomeListed = ({ id, version, income: i }: Prisma.OtherIncomeEventGetPayload<{ select: typeof incomeSelect }>): Listed => ({ ...other(id, 'Other income', i.payerName, i.receivedOn ?? new Date(0), 'INBOUND', i.amount.minus(i.withheldAmount ?? 0)), project: i.project,
  paymentMethod: i.receivedMethod === 'CHEQUE' ? 'Cheque' : 'Bank transfer', reference: i.receivedReference, state: i.state === 'RECEIVED' && !i.events.some(e => e.version > version) ? 'APPROVED' : 'FAILED' });
// Borrowed money counts once someone else confirmed the receipt.
const loanSelect = { id: true, amount: true, method: true, receivedOn: true, reference: true, state: true, borrowing: { select: { lenderName: true } } } satisfies Prisma.BorrowingReceiptSelect;
const loanListed = (r: Prisma.BorrowingReceiptGetPayload<{ select: typeof loanSelect }>): Listed => ({ ...other(r.id, 'Borrowing', r.borrowing.lenderName, r.receivedOn, 'INBOUND', r.amount), paymentMethod: r.method === 'CHEQUE' ? 'Cheque' : 'Bank transfer', reference: r.reference, state: r.state === 'CONFIRMED' ? 'APPROVED' : 'FAILED' });
// Salaries appear as one bank transfer without names; individual pay stays in Payroll.
const salaryListed = (row: { id: string; paidOn: Date; periodStart: Date; periodEnd: Date; amount: Prisma.Decimal }) => other(row.id, 'Salaries', day(row.periodStart) + ' to ' + day(row.periodEnd), row.paidOn, 'OUTBOUND', row.amount);
const include = { preparedBy: person, checkedBy: person, lines: { orderBy: { lineNumber: 'asc' }, include: { matches: { orderBy: { paymentId: 'asc' }, select: { payment: { select: paymentSelect } } }, reimbursements: { orderBy: { eventId: 'asc' }, select: { event: { select: transferSelect } } },
    salaries: { orderBy: { paymentId: 'asc' }, select: { amount: true, payment: { select: { id: true, paidOn: true, run: { select: { periodStart: true, periodEnd: true } } } } } }, cash: { orderBy: { eventId: 'asc' }, select: { event: { select: cashSelect } } }, otherIncomes: { orderBy: { eventId: 'asc' }, select: { event: { select: incomeSelect } } }, borrowings: { orderBy: { receiptId: 'asc' }, select: { receipt: { select: loanSelect } } },
    latePayments: { orderBy: { createdAt: 'asc' }, select: { note: true, createdAt: true, linkedBy: person, payment: { select: paymentSelect } } } } },
  events: { orderBy: { version: 'asc' }, select: { id: true, version: true, action: true, state: true, note: true, recordedAt: true, actor: person } } } satisfies Prisma.BankReconciliationInclude;
type Stored = Prisma.BankReconciliationGetPayload<{ include: typeof include }>;
type Row = Omit<Stored, 'lines'> & { lines: (Omit<Stored['lines'][number], 'reimbursements' | 'salaries' | 'cash' | 'otherIncomes' | 'borrowings'>)[] };
const merged = (row: Stored): Row => ({ ...row, lines: row.lines.map(({ reimbursements, salaries, cash, otherIncomes, borrowings, ...line }) => ({ ...line, matches: [...line.matches, ...reimbursements.map(r => ({ payment: listed(r.event) })),
  ...salaries.map(r => ({ payment: salaryListed({ id: r.payment.id, paidOn: r.payment.paidOn, ...r.payment.run, amount: r.amount }) })), ...cash.map(r => ({ payment: cashListed(r.event) })), ...otherIncomes.map(r => ({ payment: incomeListed(r.event) })), ...borrowings.map(r => ({ payment: loanListed(r.receipt) }))] })) });
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict = (name: string, detail: string): never => { throw new ConflictException({ code: name, detail }); };
const missing = (): never => { throw new NotFoundException({ code: 'BANK_RECONCILIATION_NOT_FOUND' }); };

@Injectable()
export class BankReconciliationService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly salaries: PayrollBankTransfers) {}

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
  /** Salary transfers, main-fund cash, other income and borrowed money up to the month end. */
  private async others(tx: Tx, row: Pick<Row, 'companyId' | 'month'>) {
    const cash = await tx.pettyCashEvent.findMany({ where: { ...cashWhere, companyId: row.companyId, request: { is: { ...cashWhere.request.is, settledOn: { lte: monthEnd(row.month) } } } }, select: { ...cashSelect, bankMatch: { select: { reconciliationId: true } } } });
    const salaries = await this.salaries.list(tx, row.companyId, monthEnd(row.month)), matched = new Set((await tx.bankStatementSalary.findMany({ where: { companyId: row.companyId }, select: { paymentId: true } })).map(m => m.paymentId));
    const incomes = await tx.otherIncomeEvent.findMany({ where: { ...incomeWhere, companyId: row.companyId, income: { ...incomeWhere.income, receivedOn: { lte: monthEnd(row.month) } } }, select: { ...incomeSelect, bankMatch: { select: { reconciliationId: true } } } });
    const loans = await tx.borrowingReceipt.findMany({ where: { companyId: row.companyId, state: 'CONFIRMED', method: { not: 'CASH' }, receivedOn: { lte: monthEnd(row.month) } }, select: { ...loanSelect, bankMatch: { select: { reconciliationId: true } } } });
    return { loans: loans.map(r => ({ item: loanListed(r), open: !r.bankMatch })), incomes: incomes.map(i => ({ item: incomeListed(i), open: !i.bankMatch })).filter(x => x.item.state === 'APPROVED'), cash: cash.map(c => ({ item: cashListed(c), open: !c.bankMatch })), salaries: salaries.map(r => ({ item: salaryListed(r), open: !matched.has(r.id) })) };
  }
  /** Everything approved up to the month end that no statement shows yet. */
  private async open(tx: Tx, row: Pick<Row, 'companyId' | 'month'>) {
    const rows = await tx.payment.findMany({ where: { companyId: row.companyId, state: 'APPROVED', currencyCode: 'THB', paymentDate: { lte: monthEnd(row.month) }, bankMatch: { is: null }, bankLatePayment: { is: null } },
      select: paymentSelect, orderBy: [{ paymentDate: 'desc' }, { id: 'asc' }], take: LIMIT + 1 });
    const events = await tx.employeeReimbursementEvent.findMany({ where: { companyId: row.companyId, action: 'PAY', bankMatch: { is: null }, reimbursement: { state: { in: ['PAID', 'RECEIVED'] }, paymentMethod: 'TRANSFER', paidOn: { lte: monthEnd(row.month) } } },
      select: transferSelect, orderBy: [{ recordedAt: 'desc' }, { id: 'asc' }], take: LIMIT + 1 });
    rows.push(...events.map(listed).filter(item => item.state === 'APPROVED'));
    const { cash, salaries, incomes, loans } = await this.others(tx, row);
    rows.push(...[...salaries, ...cash, ...incomes, ...loans].filter(x => x.open).map(x => x.item));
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
    return { ...row, ...problems, payments, latePayments: row.state === 'CHECKED' && auth.permissions.includes(PREPARE) ? await this.late(tx, row) : [], suggestions: draft ? this.suggestions(row, payments) : [],
      outstanding: draft ? payments.map(p => this.brief(p)) : (sent?.snapshot as { outstanding?: unknown[] } | null)?.outstanding ?? [] };
  }
  private brief(payment: Prisma.PaymentGetPayload<{ select: typeof paymentSelect }>) {
    return { id: payment.id, paymentNumber: payment.paymentNumber, date: day(payment.paymentDate), direction: payment.paymentDirection, amount: payment.amount.toFixed(2), method: payment.paymentMethod,
      party: payment.supplier?.supplierName ?? payment.customer?.customerName ?? payment.subcontractor?.subcontractorName ?? null };
  }

  /** Payments dated after a checked month that may explain money already on its statement. */
  private async late(tx: Tx, row: Pick<Row, 'companyId' | 'month' | 'lines'>, id?: string) {
    const lines = row.lines.filter(line => line.explanation);
    return lines.length ? tx.payment.findMany({ where: { ...(id ? { id } : {}), companyId: row.companyId, state: 'APPROVED', currencyCode: 'THB', paymentDate: { gt: monthEnd(row.month) }, bankMatch: { is: null }, bankLatePayment: { is: null },
      OR: lines.map(line => ({ paymentDirection: line.direction, amount: { lte: this.unexplained(line) } })) }, select: paymentSelect, orderBy: [{ paymentDate: 'asc' }, { id: 'asc' }], take: 500 }) : [];
  }
  private unexplained(line: Row['lines'][number]) {
    return line.latePayments.reduce((left, item) => item.payment.state === 'APPROVED' ? left.minus(item.payment.amount) : left, line.amount);
  }
  // Owner decision 26 December 2026: a payment found late is recorded in the later month with a note. The checked month stays as it is.
  async linkLate(context: Context, id: string, input: LatePayment) {
    return this.within(context.auth, [PREPARE], async (tx, auth) => {
      await tx.$queryRaw`SELECT id FROM bank_reconciliations WHERE id=${id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
      const row = await this.row(tx, auth, id), line = row.lines.find(item => item.lineNumber === input.lineNumber);
      if (line?.latePayments.some(item => item.payment.id === input.paymentId && item.note === input.note)) return this.view(tx, auth, id);
      if (row.state !== 'CHECKED' || !line?.explanation) return conflict('BANK_LATE_PAYMENT_INVALID', 'Choose an explained line of a checked month. In an open month, match the payment directly.');
      const [payment] = await this.late(tx, row, input.paymentId);
      if (!payment || payment.paymentDirection !== line.direction || payment.amount.gt(this.unexplained(line))) return conflict('BANK_LATE_PAYMENT_INVALID', 'Choose an approved, unmatched payment dated after this month, in the same direction and not larger than this line.');
      await tx.bankLatePayment.create({ data: { ...input, companyId: auth.companyId, reconciliationId: id, linkedByUserId: auth.userId } });
      await this.audit.record({ ...context, auth, entityType: 'BANK_RECONCILIATION', entityId: id, action: 'LINK_LATE_PAYMENT', newValues: { month: day(row.month).slice(0, 7), lineNumber: line.lineNumber, paymentNumber: payment.paymentNumber, note: input.note } }, tx);
      return this.view(tx, auth, id);
    });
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
    const rest = new Set(ids.filter(id => !found.has(id) && !transfers.has(id))), extra = rest.size ? await this.others(tx, row) : { cash: [], salaries: [], incomes: [], loans: [] };
    const cash = new Map(extra.cash.filter(x => rest.has(x.item.id)).map(x => [x.item.id, x.item])), salaries = new Map(extra.salaries.filter(x => rest.has(x.item.id)).map(x => [x.item.id, x.item])), incomes = new Map(extra.incomes.filter(x => rest.has(x.item.id)).map(x => [x.item.id, x.item])), loans = new Map(extra.loans.filter(x => rest.has(x.item.id)).map(x => [x.item.id, x.item]));
    if (lines.some(line => line.paymentIds.some(id => (transfers.has(id) ? 'OUTBOUND' : (found.get(id) ?? cash.get(id) ?? salaries.get(id) ?? incomes.get(id) ?? loans.get(id))?.paymentDirection) !== line.direction))) {
      invalid('paymentIds', 'Match only approved payments of this company, in the same direction, dated on or before the month end.');
    }
    await tx.bankStatementReimbursement.deleteMany({ where: { reconciliationId: row.id } });
    await tx.bankStatementSalary.deleteMany({ where: { reconciliationId: row.id } });
    await tx.bankStatementIncome.deleteMany({ where: { reconciliationId: row.id } });
    await tx.bankStatementBorrowing.deleteMany({ where: { reconciliationId: row.id } });
    await tx.bankStatementCash.deleteMany({ where: { reconciliationId: row.id } });
    await tx.bankStatementMatch.deleteMany({ where: { reconciliationId: row.id } });
    await tx.bankStatementLine.deleteMany({ where: { reconciliationId: row.id } });
    const own = { companyId: auth.companyId, reconciliationId: row.id };
    await tx.bankStatementLine.createMany({ data: lines.map(({ paymentIds: _, ...line }, i) => ({ ...own, ...line, lineNumber: i + 1 })) });
    await tx.bankStatementMatch.createMany({ data: lines.flatMap((line, i) => line.paymentIds.filter(id => found.has(id)).map(paymentId => ({ ...own, lineNumber: i + 1, paymentId, projectId: found.get(paymentId)!.projectId }))) });
    await tx.bankStatementReimbursement.createMany({ data: lines.flatMap((line, i) => line.paymentIds.filter(id => transfers.has(id)).map(eventId => ({ ...own, lineNumber: i + 1, eventId }))) });
    await tx.bankStatementIncome.createMany({ data: lines.flatMap((line, i) => line.paymentIds.filter(id => incomes.has(id)).map(eventId => ({ ...own, lineNumber: i + 1, eventId }))) });
    await tx.bankStatementBorrowing.createMany({ data: lines.flatMap((line, i) => line.paymentIds.filter(id => loans.has(id)).map(receiptId => ({ ...own, lineNumber: i + 1, receiptId }))) });
    await tx.bankStatementCash.createMany({ data: lines.flatMap((line, i) => line.paymentIds.filter(id => cash.has(id)).map(eventId => ({ ...own, lineNumber: i + 1, eventId }))) });
    await tx.bankStatementSalary.createMany({ data: lines.flatMap((line, i) => line.paymentIds.filter(id => salaries.has(id)).map(paymentId => ({ ...own, lineNumber: i + 1, paymentId, amount: salaries.get(paymentId)!.amount }))) });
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
