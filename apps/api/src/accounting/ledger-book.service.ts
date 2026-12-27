import { createHash, randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { person, stepConflict as conflict, stepDenied as denied, stepMissing as missing, withinStep, type StepContext, type StepTx as Tx } from '../finance/finance-step';
import { chequeInvalid as invalid, chequeToday } from '../finance/payment-cheque-contract';
import { accountantWorkbook } from '../finance/accountant-workbook';
import { PrismaService } from '../prisma/prisma.service';
import { JOURNAL_LINE_LIMIT, ledgerStatements, statementSheets, type JournalRow } from './ledger-book-report';
import { bookDigest, closeChecks, nextDay, OPENING_SOURCE, trialBalanceView, type BookContent, type BookInput } from './ledger-book-contract';
import { thbSatang } from './ledger-contract';
import { closeReviewDigest } from './ledger-book-close-review';
import type { Decision } from './ledger-entry-contract';
import { LEDGER_VIEW, LedgerEntryService } from './ledger-entry.service';

type Auth = StepContext['auth'];
export const BOOK_PREPARE = 'accounting.books.prepare', BOOK_APPROVE = 'accounting.books.approve';
const day = (date: Date) => date.toISOString().slice(0, 10);
const periodSelect = { id: true, startDate: true, endDate: true, closedAt: true } as const;
const requestSelect = { id: true, kind: true, periodId: true, content: true, digest: true, reference: true, state: true, reason: true, createdAt: true, decidedAt: true, preparedBy: person, decidedBy: person,
  period: { select: periodSelect } } satisfies Prisma.LedgerBookRequestSelect;
type Request = Prisma.LedgerBookRequestGetPayload<{ select: typeof requestSelect }>;
/** A report that does not add up, or cannot be written exactly, is refused and not sent. */
function figures<T>(make: () => T): T {
  try { return make(); } catch (error) {
    const code = error instanceof Error ? error.message : '';
    if (code === 'LEDGER_REPORT_INCONSISTENT') return conflict(code, 'These figures do not add up, so they are not shown. Report this to the system administrator.');
    if (code === 'LEDGER_REPORT_AMOUNT_TOO_LARGE') return conflict(code, 'An amount has more digits than Excel can hold exactly. Use the CSV file.');
    throw error;
  }
}

/** The chart of accounts, periods, opening balances and month close. Each is prepared by one person and approved by another. */
@Injectable()
export class LedgerBookService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly entries: LedgerEntryService) {}

  async books(auth: Auth) {
    return withinStep(this.prisma, auth, LEDGER_VIEW, (tx, { companyId }) => this.view(tx, companyId));
  }
  private async view(tx: Tx, companyId: string) {
    return {
      accounts: await tx.glAccount.findMany({ where: { companyId }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, accountType: true, isActive: true } }),
      periods: await tx.glPeriod.findMany({ where: { companyId }, orderBy: { startDate: 'asc' }, select: periodSelect }),
      openingRecorded: await tx.glJournal.count({ where: { companyId, sourceType: OPENING_SOURCE } }) > 0,
      requests: await tx.ledgerBookRequest.findMany({ where: { companyId }, orderBy: { createdAt: 'desc' }, take: 100, select: requestSelect }),
    };
  }

  /** Every account with its opening balance, movement and closing balance, and what still stops this period from closing. */
  async period(auth: Auth, periodId: string) {
    return withinStep(this.prisma, auth, LEDGER_VIEW, (tx, { companyId }) => this.review(tx, companyId, periodId));
  }
  private async review(tx: Tx, companyId: string, periodId: string) {
    const period = await tx.glPeriod.findFirst({ where: { id: periodId, companyId }, select: periodSelect }) ?? missing('LEDGER_PERIOD_NOT_FOUND');
    const from = day(period.startDate), to = day(period.endDate);
    // The opening entry is dated on the first day, but it is a balance brought forward, not a movement.
    const sums = await tx.$queryRaw<Array<{ account_id: string; opening: string; debit: string; credit: string }>>`
      SELECT l.account_id::text,
       COALESCE(sum(CASE l.side WHEN 'DEBIT' THEN l.amount_satang ELSE -l.amount_satang END) FILTER(WHERE j.posting_date<${from}::date OR j.source_type=${OPENING_SOURCE}),0)::text AS opening,
       COALESCE(sum(l.amount_satang) FILTER(WHERE l.side='DEBIT' AND j.posting_date>=${from}::date AND j.source_type<>${OPENING_SOURCE}),0)::text AS debit,
       COALESCE(sum(l.amount_satang) FILTER(WHERE l.side='CREDIT' AND j.posting_date>=${from}::date AND j.source_type<>${OPENING_SOURCE}),0)::text AS credit
      FROM public.gl_journal_lines l JOIN public.gl_journals j ON j.id=l.journal_id AND j.company_id=l.company_id
      WHERE j.company_id=${companyId}::uuid AND j.sealed_at IS NOT NULL AND j.posting_date<=${to}::date GROUP BY l.account_id`;
    const found = new Map(sums.map(row => [row.account_id, row]));
    const accounts = await tx.glAccount.findMany({ where: { companyId, OR: [{ isActive: true }, { id: { in: [...found.keys()] } }] }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, accountType: true, isActive: true } });
    const balance = trialBalanceView(accounts.map(({ id, ...row }) => ({ ...row, accountId: id, opening: BigInt(found.get(id)?.opening ?? 0), debit: BigInt(found.get(id)?.debit ?? 0), credit: BigInt(found.get(id)?.credit ?? 0) })));
    const [counts] = await tx.$queryRaw<Array<{ earlier: number; payments: number; invoices: number; drafts: number; opening: number; checked: number; unchecked: number; journal_fingerprint: string; bank_fingerprint: string }>>`
      WITH books AS (SELECT min(start_date) AS first_day FROM public.gl_periods WHERE company_id=${companyId}::uuid)
      SELECT (SELECT count(*)::int FROM public.gl_periods p WHERE p.company_id=${companyId}::uuid AND p.closed_at IS NULL AND p.end_date<${from}::date) AS earlier,
       (SELECT count(*)::int FROM public.payments p WHERE p.company_id=${companyId}::uuid AND p.state='APPROVED' AND p.payment_date BETWEEN ${from}::date AND ${to}::date AND p.subcontractor_id IS NULL
         AND NOT EXISTS(SELECT 1 FROM public.supplier_advances a WHERE a.payment_id=p.id) AND NOT EXISTS(SELECT 1 FROM public.gl_journals j WHERE j.company_id=p.company_id AND j.source_event_key='OPERATIONAL_PAYMENT:'||p.id)) AS payments,
       (SELECT count(*)::int FROM (SELECT 'AP' AS side,id,invoice_date,state FROM public.supplier_invoices WHERE company_id=${companyId}::uuid AND state='APPROVED'
          UNION ALL SELECT 'AR',id,invoice_date,state FROM public.client_invoices WHERE company_id=${companyId}::uuid AND state IN ('APPROVED','ISSUED')) i, books
         WHERE i.invoice_date BETWEEN books.first_day AND ${to}::date AND NOT EXISTS(SELECT 1 FROM public.gl_journals j WHERE j.company_id=${companyId}::uuid AND j.source_event_key='OPERATIONAL_INVOICE:'||i.side||':'||i.id)) AS invoices,
       (SELECT count(*)::int FROM public.gl_journal_drafts d WHERE d.company_id=${companyId}::uuid AND d.period_id=${periodId}::uuid AND NOT EXISTS(SELECT 1 FROM public.gl_journals j WHERE j.draft_revision_id=d.id)
         AND NOT EXISTS(SELECT 1 FROM public.gl_journal_drafts later WHERE later.company_id=d.company_id AND later.source_event_key=d.source_event_key AND later.version>d.version)) AS drafts,
       (SELECT count(*)::int FROM public.gl_journals j WHERE j.company_id=${companyId}::uuid AND j.source_type=${OPENING_SOURCE}) AS opening,
       (SELECT count(*)::int FROM public.bank_reconciliations b WHERE b.company_id=${companyId}::uuid AND b.state='CHECKED' AND b.month BETWEEN date_trunc('month',${from}::date)::date AND ${to}::date) AS checked,
       (SELECT count(*)::int FROM public.bank_reconciliations b WHERE b.company_id=${companyId}::uuid AND b.state<>'CHECKED' AND b.month BETWEEN date_trunc('month',${from}::date)::date AND ${to}::date) AS unchecked,
       (SELECT encode(sha256(convert_to(COALESCE(jsonb_agg(j.id ORDER BY j.id)::text,'[]'),'UTF8')),'hex') FROM public.gl_journals j
         WHERE j.company_id=${companyId}::uuid AND j.sealed_at IS NOT NULL AND j.posting_date<=${to}::date) AS journal_fingerprint,
       (SELECT encode(sha256(convert_to(COALESCE(jsonb_agg(jsonb_build_array(b.id,b.month,b.state,b.version,extract(epoch FROM b.checked_at),extract(epoch FROM b.updated_at)) ORDER BY b.id)::text,'[]'),'UTF8')),'hex')
         FROM public.bank_reconciliations b WHERE b.company_id=${companyId}::uuid AND b.month BETWEEN date_trunc('month',${from}::date)::date AND ${to}::date) AS bank_fingerprint`;
    const c = counts!, movements = await this.entries.outstanding(tx, companyId, period);
    const facts = { periodOver: to < chequeToday(), earlierOpen: c.earlier, movementsWaiting: movements.waiting, movementsHeld: movements.held, paymentsUnposted: c.payments, invoicesUnposted: c.invoices, draftsUnposted: c.drafts,
      balanced: balance.balanced, openingMissing: c.opening === 0, bankMonthsChecked: c.checked, bankMonthsUnchecked: c.unchecked };
    return { period, balance, facts, ...closeChecks(facts), review: closeReviewDigest({ companyId, period, facts, rows: balance.rows, journalFingerprint: c.journal_fingerprint, bankFingerprint: c.bank_fingerprint }) };
  }

  /** Profit and loss and the balance schedules, from the same snapshot as the trial balance. Nothing is stored. */
  async statements(auth: Auth, periodId: string) {
    return withinStep(this.prisma, auth, LEDGER_VIEW, (tx, { companyId }) => this.report(tx, companyId, periodId));
  }
  private async report(tx: Tx, companyId: string, periodId: string) {
    const { period, balance, blocks, notes, review } = await this.review(tx, companyId, periodId);
    const sources = await tx.$queryRaw<Array<{ source_type: string; journals: number; debit: string; credit: string }>>`
      SELECT j.source_type, count(DISTINCT j.id)::int AS journals,
       COALESCE(sum(l.amount_satang) FILTER(WHERE l.side='DEBIT'),0)::text AS debit, COALESCE(sum(l.amount_satang) FILTER(WHERE l.side='CREDIT'),0)::text AS credit
      FROM public.gl_journals j JOIN public.gl_journal_lines l ON l.journal_id=j.id AND l.company_id=j.company_id
      WHERE j.company_id=${companyId}::uuid AND j.sealed_at IS NOT NULL AND j.source_type<>${OPENING_SOURCE}
        AND j.posting_date BETWEEN ${day(period.startDate)}::date AND ${day(period.endDate)}::date GROUP BY j.source_type ORDER BY j.source_type COLLATE "C"`;
    const statements = figures(() => ledgerStatements(balance, sources.map(row => ({ sourceType: row.source_type, journals: row.journals, debit: BigInt(row.debit), credit: BigInt(row.credit) })), period.closedAt !== null));
    return { companyId, currency: 'THB', official: false, period, review, blocks, notes, trialBalance: balance, ...statements };
  }

  /** The same figures with every entry of the period, as one Excel file. Refused if the books moved since they were read. */
  async statementsWorkbook(context: StepContext, periodId: string, review: string) {
    return withinStep(this.prisma, context.auth, LEDGER_VIEW, async (tx, auth) => {
      const { companyId } = auth, report = await this.report(tx, companyId, periodId);
      if (report.review !== review) conflict('LEDGER_REPORT_STALE', 'The books changed after these figures were shown. Reload and check them again.');
      const from = day(report.period.startDate), to = day(report.period.endDate);
      const lines = await tx.$queryRaw<Array<{ date: string; journal_id: string; source_type: string; source_key: string; reverses: string | null; line: number; code: string; name: string; project: string | null; side: string; amount: string }>>`
        SELECT to_char(j.posting_date,'YYYY-MM-DD') AS date, j.id::text AS journal_id, j.source_type, j.source_event_key AS source_key, j.reverses_journal_id::text AS reverses,
         l.line_no AS line, a.code, a.name, p.project_code AS project, l.side, l.amount_satang::text AS amount
        FROM public.gl_journals j JOIN public.gl_journal_lines l ON l.journal_id=j.id AND l.company_id=j.company_id
        JOIN public.gl_accounts a ON a.id=l.account_id AND a.company_id=l.company_id LEFT JOIN public.projects p ON p.id=l.project_id AND p.company_id=l.company_id
        WHERE j.company_id=${companyId}::uuid AND j.sealed_at IS NOT NULL AND j.source_type<>${OPENING_SOURCE} AND j.posting_date BETWEEN ${from}::date AND ${to}::date
        ORDER BY j.posting_date, j.id, l.line_no LIMIT ${JOURNAL_LINE_LIMIT + 1}`;
      if (lines.length > JOURNAL_LINE_LIMIT) conflict('LEDGER_REPORT_TOO_LARGE', 'This period has more than ' + JOURNAL_LINE_LIMIT + ' entry lines, so no partial file is made. Use shorter periods.');
      const journal: JournalRow[] = lines.map(row => ({ date: row.date, journalId: row.journal_id, sourceType: row.source_type, sourceKey: row.source_key, reverses: row.reverses, line: row.line, code: row.code, name: row.name, project: row.project, side: row.side, amount: BigInt(row.amount) }));
      const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { companyName: true } });
      const bytes = figures(() => accountantWorkbook(statementSheets({ ...report, company: company.companyName, from, to, closed: report.period.closedAt !== null, trial: report.trialBalance, journal })));
      await this.audit.record({ ...context, auth, entityType: 'LEDGER_BOOK_STATEMENT', entityId: periodId, action: 'DOWNLOAD', newValues: { review, lines: journal.length, sha256: createHash('sha256').update(bytes).digest('hex') } }, tx);
      return { bytes, fileName: 'ledger-' + from + '-' + to + '.xlsx' };
    });
  }

  async prepare(context: StepContext, input: BookInput) {
    return withinStep(this.prisma, context.auth, [...LEDGER_VIEW, BOOK_PREPARE], async (tx, auth) => {
      const { companyId } = auth, digest = bookDigest(input), prior = await tx.ledgerBookRequest.findFirst({ where: { id: input.id, companyId } });
      if (prior) return prior.preparedByUserId === auth.userId && prior.digest === digest ? this.view(tx, companyId) : conflict('IDEMPOTENCY_KEY_REUSED', 'This request was already sent with different details.');
      if (await tx.ledgerBookRequest.count({ where: { companyId, kind: input.kind, state: 'PREPARED' } })) conflict('LEDGER_BOOK_WAITING', 'A request of this kind already waits for a decision.');
      await this.valid(tx, companyId, input);
      await tx.ledgerBookRequest.create({ data: { id: input.id, companyId, kind: input.kind, periodId: input.periodId, content: input.content, digest, reference: input.reference, preparedByUserId: auth.userId } });
      await this.audit.record({ ...context, auth, entityType: 'LEDGER_BOOK_REQUEST', entityId: input.id, action: 'PREPARE', newValues: { kind: input.kind, reference: input.reference, digest } }, tx);
      return this.view(tx, companyId);
    });
  }
  /** Checked when prepared and again when approved, because the books may have moved on in between. */
  private async valid(tx: Tx, companyId: string, input: BookContent) {
    const active = async (accountIds: string[], isActive: boolean) => await tx.glAccount.count({ where: { companyId, isActive, id: { in: accountIds } } }) === accountIds.length;
    if (input.kind === 'ACCOUNTS') {
      const { add, stop, resume } = input.content, taken = await tx.glAccount.findFirst({ where: { companyId, code: { in: add.map(row => row.code) } }, select: { code: true } });
      if (taken) conflict('LEDGER_ACCOUNT_EXISTS', 'Account ' + taken.code + ' already exists.');
      if (!await active(stop, true) || !await active(resume, false)) conflict('LEDGER_BOOK_STALE', 'An account in this list has changed. Reload and prepare it again.');
    } else if (input.kind === 'PERIODS') {
      const last = await tx.glPeriod.findFirst({ where: { companyId }, orderBy: { endDate: 'desc' }, select: { endDate: true } });
      if (last && input.content.periods[0]!.startDate !== nextDay(day(last.endDate))) conflict('LEDGER_PERIOD_GAP', 'The next period must start on ' + nextDay(day(last.endDate)) + ', the day after the last one.');
    } else if (input.kind === 'OPENING') {
      const first = await tx.glPeriod.findFirst({ where: { companyId }, orderBy: { startDate: 'asc' }, select: { id: true, closedAt: true } });
      if (await tx.glJournal.count({ where: { companyId, sourceType: OPENING_SOURCE } })) conflict('LEDGER_OPENING_EXISTS', 'Opening balances were already recorded.');
      if (first?.id !== input.periodId || first.closedAt) conflict('LEDGER_OPENING_PERIOD', 'Opening balances belong to the first period, while it is open.');
      if (!await active(input.content.lines.map(row => row.accountId), true)) invalid('lines', 'Choose active accounts of this company.');
    } else {
      const now = await this.review(tx, companyId, input.periodId);
      if (now.period.closedAt) conflict('LEDGER_PERIOD_CLOSED', 'This period is already closed.');
      if (now.blocks.length) conflict('LEDGER_CLOSE_BLOCKED', 'This period cannot close yet: ' + now.blocks.join(', ') + '.');
      if (now.review !== input.content.review) conflict('LEDGER_CLOSE_STALE', 'The books changed after this was prepared. Reload and check them again.');
    }
  }

  async decide(context: StepContext, id: string, input: Decision) {
    return withinStep(this.prisma, context.auth, [...LEDGER_VIEW, BOOK_APPROVE], async (tx, auth) => {
      const { companyId } = auth, state = input.accept ? 'APPROVED' : 'RETURNED';
      await tx.$queryRaw`SELECT id FROM ledger_book_requests WHERE id=${id}::uuid AND company_id=${companyId}::uuid FOR UPDATE`;
      const row = await tx.ledgerBookRequest.findFirst({ where: { id, companyId }, select: requestSelect }) ?? missing('LEDGER_BOOK_NOT_FOUND');
      if (row.digest !== input.digest) conflict('LEDGER_BOOK_STALE', 'This is not the request you opened. Reload and check it again.');
      if (row.state === state && row.decidedBy?.id === auth.userId && row.reason === input.reason) return this.view(tx, companyId);
      if (row.state !== 'PREPARED') return conflict('LEDGER_BOOK_DECIDED', 'This request was already decided. Reload the page.');
      if (row.preparedBy.id === auth.userId) denied('LEDGER_SELF_APPROVAL', 'Someone else must decide a request that you prepared.');
      const book = this.content(row);
      if (input.accept) await this.valid(tx, companyId, book);
      await tx.ledgerBookRequest.update({ where: { id }, data: { state, reason: input.reason, decidedByUserId: auth.userId, decidedAt: new Date() } });
      if (input.accept) await this.apply(tx, companyId, auth.userId, id, book);
      await this.audit.record({ ...context, auth, entityType: 'LEDGER_BOOK_REQUEST', entityId: id, action: input.accept ? 'APPROVE' : 'RETURN', newValues: { kind: row.kind, reference: row.reference, digest: row.digest, reason: input.reason } }, tx);
      return this.view(tx, companyId);
    });
  }
  // Written only by prepare() from validated input, and never changed after that.
  private content = (row: Request) => ({ kind: row.kind, periodId: row.periodId, content: row.content }) as unknown as BookContent;
  private async apply(tx: Tx, companyId: string, userId: string, id: string, book: BookContent) {
    if (book.kind === 'ACCOUNTS') {
      const { add, stop, resume } = book.content;
      await tx.glAccount.createMany({ data: add.map(row => ({ ...row, companyId })) });
      await tx.glAccount.updateMany({ where: { companyId, id: { in: stop } }, data: { isActive: false } });
      await tx.glAccount.updateMany({ where: { companyId, id: { in: resume } }, data: { isActive: true } });
    } else if (book.kind === 'PERIODS') {
      for (const row of book.content.periods) await tx.glPeriod.create({ data: { companyId, startDate: new Date(row.startDate), endDate: new Date(row.endDate) } });
    } else if (book.kind === 'OPENING') {
      const period = await tx.glPeriod.findFirstOrThrow({ where: { id: book.periodId, companyId } }), journalId = randomUUID();
      await tx.glRuleRevision.create({ data: { id, companyId, ruleCode: OPENING_SOURCE, version: 1, sourceType: OPENING_SOURCE, evidenceReference: OPENING_SOURCE + ':' + id } });
      await tx.glJournal.create({ data: { id: journalId, companyId, periodId: period.id, ruleRevisionId: id, sourceType: OPENING_SOURCE, sourceEventKey: OPENING_SOURCE + ':' + companyId, postingDate: period.startDate, actorUserId: userId } });
      await tx.glJournalLine.createMany({ data: book.content.lines.map((row, i) => ({ companyId, journalId, lineNo: i + 1, accountId: row.accountId, side: row.side, amountSatang: thbSatang(row.amount) })) });
      await tx.glJournal.update({ where: { id: journalId }, data: { sealedAt: new Date() } });
    } else await tx.glPeriod.update({ where: { id: book.periodId }, data: { closedAt: new Date() } });
  }
}
