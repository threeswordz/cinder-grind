import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { stepConflict as conflict, stepDigest, withinStep, type StepContext, type StepTx as Tx, type StoredEvidence } from '../finance/finance-step';
import { chequeToday } from '../finance/payment-cheque-contract';
import { replayTaxRecord, taxKinds, type TaxKind } from '../finance/tax-record-contract';
import { TaxRecordService } from '../finance/tax-record.service';
import { accountantWorkbook } from '../finance/accountant-workbook';
import { PrismaService } from '../prisma/prisma.service';
import { OPENING_SOURCE } from './ledger-book-contract';
import { LEDGER_VIEW } from './ledger-entry.service';
import { INVOICE_POSTING_SOURCE, reconcileInvoiceClose } from './operational-invoice-close';
import { certificateSection, incomeSection, vatAccounts, vatSection, type Posted, type Recorded, type Source, type Treatment } from './tax-ledger-reconciliation';
import { reconciliationSheets } from './tax-ledger-reconciliation-export';

type Auth = StepContext['auth'];
/** The ledger is company-wide, so every record that is compared with it must be readable too. */
export const TAX_LEDGER_RIGHTS = [...LEDGER_VIEW, 'finance.supplier_invoice.view', 'finance.client_invoice.view', 'finance.payment.view', 'finance.other_income.view'] as const;
const LIMIT = 1000, LINE_LIMIT = 2000;
const day = (value: Date) => value.toISOString().slice(0, 10);
const satang = (value: Prisma.Decimal | string | null) => value === null ? 0n : BigInt((typeof value === 'string' ? value : value.toFixed(2)).replace('.', ''));
/** A part of the month is never reported as if it were the whole month. */
const whole = <T>(rows: T[], limit = LIMIT) => rows.length > limit ? conflict('TAX_LEDGER_TOO_LARGE', 'This month has more records than can be compared at once, so nothing is shown rather than a part.') : rows;
const unprovable = () => conflict('TAX_LEDGER_EVIDENCE_INVALID', 'A posted invoice entry does not match its approval receipt, so nothing is compared. Ask the system administrator to check the ledger.');

@Injectable()
export class TaxLedgerReconciliationService {
  constructor(private readonly prisma: PrismaService, private readonly tax: TaxRecordService, private readonly audit: AuditService) {}

  async month(auth: Auth, month: string) {
    return withinStep(this.prisma, auth, TAX_LEDGER_RIGHTS, (tx, live) => this.report(tx, live, month));
  }

  /** Excel for the accountant, only while the figures are still the ones that were shown. */
  async workbook(context: StepContext, month: string, digest: string) {
    return withinStep(this.prisma, context.auth, TAX_LEDGER_RIGHTS, async (tx, auth) => {
      const report = await this.report(tx, auth, month);
      if (report.digest !== digest) conflict('TAX_LEDGER_STALE', 'The records or the ledger changed after these figures were shown. Reload and check them again.');
      const company = await tx.company.findUniqueOrThrow({ where: { id: auth.companyId }, select: { companyName: true } });
      const bytes = accountantWorkbook(reconciliationSheets(report, company.companyName));
      await this.audit.record({ ...context, auth, entityType: 'TAX_LEDGER_RECONCILIATION', entityId: auth.companyId, action: 'DOWNLOAD', newValues: { month, digest, sha256: createHash('sha256').update(bytes).digest('hex') } }, tx);
      return bytes;
    });
  }

  private async report(tx: Tx, auth: Auth, month: string) {
    const companyId = auth.companyId, start = new Date(month + '-01T00:00:00.000Z'), dates = { gte: start, lt: new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)) };
    // The register rows and totals are the ones the monthly tax report shows.
    const sections = await this.tax.sections(tx, auth, ['input-vat', 'output-vat', 'wht-paid', 'wht-received'], month);
    const listed = (kind: TaxKind) => { const section = sections.find(item => item.kind === kind)!; return [...section.rows, ...section.missing].map(row => row.id); };
    const repeated = new Set(sections.flatMap(section => section.rows.filter(row => row.repeated).map(row => row.id)));
    const invoiceJournals = async (where: Prisma.GlJournalWhereInput) => whole(await tx.glJournal.findMany({ where: { ...where, companyId, sourceType: INVOICE_POSTING_SOURCE, sealedAt: { not: null } }, include: { lines: { orderBy: { lineNo: 'asc' }, take: 4 } }, orderBy: { id: 'asc' }, take: LIMIT + 1 }));
    const postedHere = await invoiceJournals({ postingDate: dates }), postedIds = (side: 'AP' | 'AR') => postedHere.flatMap(journal => journal.sourceEventKey.startsWith('OPERATIONAL_INVOICE:' + side + ':') ? [journal.sourceEventKey.slice(-36)] : []);

    const party = (row: { supplierName?: string; customerName?: string }) => row.supplierName ?? row.customerName!, project = { select: { projectCode: true } } as const;
    const apIds = [...listed('input-vat'), ...postedIds('AP')], arIds = [...listed('output-vat'), ...postedIds('AR')];
    const ap = whole(await tx.supplierInvoice.findMany({ where: { companyId, OR: [{ id: { in: apIds } }, { state: 'APPROVED', invoiceDate: dates }] }, include: { project, supplier: { select: { supplierName: true } } }, take: LIMIT + 1 }));
    const ar = whole(await tx.clientInvoice.findMany({ where: { companyId, OR: [{ id: { in: arIds } }, { state: { in: ['APPROVED', 'ISSUED'] }, invoiceDate: dates }] }, include: { project, customer: { select: { customerName: true } } }, take: LIMIT + 1 }));
    const invoices: Array<{ treatment: Treatment; kind: 'input-vat' | 'output-vat'; source: Source; key: string }> = [
      ...ap.map(row => ({ treatment: 'VAT_INPUT' as const, kind: 'input-vat' as const, key: 'OPERATIONAL_INVOICE:AP:' + row.id, source: { id: row.id, number: row.supplierInvoiceNumber, party: party(row.supplier), projectCode: row.project.projectCode, date: day(row.invoiceDate), amount: satang(row.totalAmount), approved: row.state === 'APPROVED' } })),
      ...ar.map(row => ({ treatment: 'VAT_OUTPUT' as const, kind: 'output-vat' as const, key: 'OPERATIONAL_INVOICE:AR:' + row.id, source: { id: row.id, number: row.clientInvoiceNumber, party: party(row.customer), projectCode: row.project.projectCode, date: day(row.invoiceDate), amount: satang(row.totalAmount), approved: ['APPROVED', 'ISSUED'].includes(row.state) } }))];

    const payments = whole(await tx.payment.findMany({ where: { companyId, OR: [{ id: { in: [...listed('wht-paid'), ...listed('wht-received')] } }, { state: 'APPROVED', paymentDate: dates, OR: [{ supplierId: { not: null } }, { subcontractorId: { not: null } }, { customerId: { not: null } }] }] },
      include: { project, supplier: { select: { supplierName: true } }, subcontractor: { select: { subcontractorName: true } }, customer: { select: { customerName: true } } }, take: LIMIT + 1 }));
    const records = await this.records(tx, companyId, [...invoices.map(item => ({ kind: item.kind as TaxKind, id: item.source.id })), ...payments.map(row => ({ kind: (row.paymentDirection === 'OUTBOUND' ? 'wht-paid' : 'wht-received') as TaxKind, id: row.id }))]);
    const postings = await this.postings(tx, companyId, [...postedHere, ...await invoiceJournals({ sourceEventKey: { in: invoices.map(item => item.key) } })]);

    const vat = (['VAT_INPUT', 'VAT_OUTPUT'] as const).map(treatment => vatSection(treatment, month, invoices.filter(item => item.treatment === treatment).map(item => ({ source: item.source, record: records.get(item.source.id) ?? null, posted: postings.get(item.source.id) ?? null, repeated: repeated.has(item.source.id) }))));
    // The register total used here must be the total the tax report gives the accountant.
    for (const [i, kind] of (['input-vat', 'output-vat'] as const).entries()) if (vat[i]!.bridge.register !== sections.find(item => item.kind === kind)!.totals.tax) unprovable();

    const ids = payments.map(row => row.id);
    const paid = new Set([...(await tx.glJournal.findMany({ where: { companyId, sealedAt: { not: null }, sourceEventKey: { in: ids.map(id => 'OPERATIONAL_PAYMENT:' + id) } }, select: { sourceEventKey: true } })).map(row => row.sourceEventKey.slice(-36)),
      ...(await tx.ledgerEntry.findMany({ where: { companyId, live: true, journalId: { not: null }, kind: { in: ['SUBCONTRACTOR_PAID', 'DEPOSIT_PAID'] }, sourceId: { in: ids } }, select: { sourceId: true } })).map(row => row.sourceId)]);
    const certificates = (direction: 'OUTBOUND' | 'INBOUND') => certificateSection(month, payments.filter(row => row.paymentDirection === direction).flatMap(row => {
      const name = row.supplier?.supplierName ?? row.subcontractor?.subcontractorName ?? row.customer?.customerName;
      return name ? [{ source: { id: row.id, number: row.paymentNumber, party: name, projectCode: row.project.projectCode, date: day(row.paymentDate), amount: satang(row.amount), approved: row.state === 'APPROVED' }, record: records.get(row.id) ?? null, posted: paid.has(row.id), repeated: repeated.has(row.id) }] : [];
    }));

    const lines = await this.accounts(tx, companyId, dates, postings);
    // The VAT taken from approval receipts must be the VAT standing on invoice lines in the accounts.
    const onLines = (pick: 'invoiceDebit' | 'invoiceCredit') => lines.reduce((total, account) => total + satang(account[pick]), 0n);
    if (onLines('invoiceDebit') !== satang(vat[0]!.bridge.ledger) || onLines('invoiceCredit') !== satang(vat[1]!.bridge.ledger)) unprovable();
    const body = { companyId, month, currency: 'THB' as const, official: false as const, monthEnded: chequeToday() >= day(dates.lt), vat, accounts: lines, withholding: { paid: certificates('OUTBOUND'), received: certificates('INBOUND') },
      otherIncome: await this.income(tx, companyId, dates), limitations: ['NOT_A_FILING', 'WITHHOLDING_NOT_IN_LEDGER', 'PAPER_TEXT_NOT_READ'] };
    const issues = [...body.vat.flatMap(section => section.rows), ...body.withholding.paid.rows, ...body.withholding.received.rows, ...body.otherIncome.rows].filter(row => row.issues.length).length;
    return { ...body, issues, digest: stepDigest(body) };
  }

  /** The current tax record of each document, and whether its attached papers are still the ones saved with it. */
  private async records(tx: Tx, companyId: string, wanted: ReadonlyArray<{ kind: TaxKind; id: string }>) {
    const events = await tx.auditLog.findMany({ where: { companyId, entityType: { in: Object.values(taxKinds).map(rule => rule.entity) }, entityId: { in: wanted.map(item => item.id) } }, select: { id: true, entityType: true, entityId: true, action: true, actorUserId: true, occurredAt: true, newValues: true } });
    const current = wanted.flatMap(({ kind, id }) => {
      const record = replayTaxRecord(kind, events.filter(event => event.entityId === id && event.entityType === taxKinds[kind].entity));
      return record.state === 'RECORDED' && record.details ? [{ id, kind, details: record.details, papers: record.chain.steps.at(-1)!.evidence as unknown as StoredEvidence[] }] : [];
    });
    const sound = await this.papers(tx, companyId, current.flatMap(row => row.papers));
    return new Map<string, Recorded>(current.map(({ id, kind, details, papers }) => [id, details.applies
      ? { applies: true, reportMonth: details.reportMonth, documentNumber: details.documentNumber, documentDate: details.documentDate, base: satang(details.base), tax: satang(details.tax), untaxed: satang(details.untaxed), papersSound: papers.every(paper => sound(paper, taxKinds[kind].attachedTo, id)) }
      : { applies: false, reportMonth: null, documentNumber: null, documentDate: null, base: 0n, tax: 0n, untaxed: 0n, papersSound: true }]));
  }
  private async papers(tx: Tx, companyId: string, saved: readonly StoredEvidence[]) {
    const files = new Map((await tx.document.findMany({ where: { companyId, id: { in: saved.map(paper => paper.documentId) }, isActive: true }, select: { id: true, checksum: true, links: { select: { entityType: true, entityId: true } } } })).map(file => [file.id, file]));
    return (paper: StoredEvidence, entityType: string, entityId: string) => { const file = files.get(paper.documentId); return !!file && file.checksum === paper.checksum && file.links.some(link => link.entityType === entityType && link.entityId === entityId); };
  }

  /** What each invoice was posted as, accepted only when the entry matches its protected approval receipt. */
  private async postings(tx: Tx, companyId: string, found: Array<Prisma.GlJournalGetPayload<{ include: { lines: true } }>>) {
    const journals = [...new Map(found.map(journal => [journal.id, journal])).values()];
    const audits = await tx.auditLog.findMany({ where: { companyId, entityType: 'GL_OPERATIONAL_INVOICE', entityId: { in: journals.map(journal => journal.id) } }, select: { id: true, companyId: true, entityType: true, entityId: true, action: true, actorUserId: true, newValues: true, occurredAt: true } });
    const rules = await tx.glRuleRevision.findMany({ where: { companyId, id: { in: journals.map(journal => journal.ruleRevisionId) } }, select: { id: true, companyId: true, sourceType: true, evidenceReference: true, syntheticMapping: true } });
    const periods = await tx.glPeriod.findMany({ where: { companyId, id: { in: journals.map(journal => journal.periodId) } }, select: { id: true, startDate: true, endDate: true } });
    const result = new Map<string, Posted>();
    for (const period of periods) {
      const group = journals.filter(journal => journal.periodId === period.id);
      let members: ReturnType<typeof reconcileInvoiceClose>;
      try {
        members = reconcileInvoiceClose({ companyId, periodId: period.id, from: day(period.startDate), through: day(period.endDate) }, group, audits.filter(audit => group.some(journal => journal.id === audit.entityId)), rules.filter(rule => group.some(journal => journal.ruleRevisionId === rule.id)));
      } catch { return unprovable(); }
      for (const member of members) {
        const receipt = audits.find(audit => audit.entityId === member.journalId)!.newValues as { vatAllocation?: { documentReference: string } };
        result.set(member.invoiceId, { journalId: member.journalId, postingDate: day(group.find(journal => journal.id === member.journalId)!.postingDate),
          vat: member.vat ? { base: satang(member.vat.base), tax: satang(member.vat.amount), documentReference: receipt.vatAllocation!.documentReference, documentDate: member.vat.documentDate } : null });
      }
    }
    return result;
  }

  private async accounts(tx: Tx, companyId: string, dates: { gte: Date; lt: Date }, postings: ReadonlyMap<string, Posted>) {
    // Every account that any approved invoice has ever put VAT on.
    const used = await tx.$queryRaw<Array<{ id: string }>>`SELECT DISTINCT new_values->'vatAllocation'->>'taxAccountId' AS id FROM audit_logs
      WHERE company_id=${companyId}::uuid AND entity_type='GL_OPERATIONAL_INVOICE' AND action='VALIDATE_AND_POST' AND new_values->>'taxDisposition'='DECLARED_VAT_SEPARATE_LINES'`;
    const ids = used.map(row => row.id);
    const accounts = await tx.glAccount.findMany({ where: { companyId, id: { in: ids } }, select: { id: true, code: true, name: true } });
    const lines = whole(await tx.glJournalLine.findMany({ where: { companyId, accountId: { in: ids }, journal: { sealedAt: { not: null }, postingDate: dates, sourceType: { not: OPENING_SOURCE } } }, include: { journal: { select: { postingDate: true, sourceType: true } } }, take: LINE_LIMIT + 1 }), LINE_LIMIT);
    const vatJournals = new Set([...postings.values()].flatMap(posted => posted?.vat ? [posted.journalId] : []));
    return vatAccounts(accounts, lines.map(line => ({ accountId: line.accountId, journalId: line.journalId, date: day(line.journal.postingDate), sourceType: line.journal.sourceType, side: line.side as 'DEBIT' | 'CREDIT', amount: line.amountSatang,
      fromInvoiceVat: line.lineNo === 3 && vatJournals.has(line.journalId) })));
  }

  /** Other income whose payer kept tax back, against the ledger entries of that tax and of its return. */
  private async income(tx: Tx, companyId: string, dates: { gte: Date; lt: Date }) {
    const taxEntry = { companyId, journalId: { not: null }, kind: { startsWith: 'INCOME_' }, OR: [{ kind: { endsWith: '_TAX' } }, { kind: { endsWith: '_TAX_BACK' } }] } satisfies Prisma.LedgerEntryWhereInput;
    const movedHere = await tx.ledgerEntry.findMany({ where: { ...taxEntry, occurredOn: dates }, select: { sourceId: true } });
    const rows = whole(await tx.otherIncome.findMany({ where: { companyId, OR: [{ state: 'RECEIVED', receivedOn: dates, withheldAmount: { gt: 0 } }, { events: { some: { id: { in: movedHere.map(row => row.sourceId) } } } }] },
      include: { project: { select: { projectCode: true } }, events: { orderBy: { version: 'asc' }, select: { id: true, action: true, evidence: true } } }, take: LIMIT + 1 }));
    const entries = await tx.ledgerEntry.findMany({ where: { ...taxEntry, sourceId: { in: rows.flatMap(row => row.events.map(event => event.id)) } }, select: { sourceId: true, kind: true, amount: true } });
    const current = rows.map(row => ({ row, papers: row.state === 'RECEIVED' ? row.events.slice(row.events.map(event => event.action).lastIndexOf('RECEIVE')).flatMap(event => event.evidence as unknown as StoredEvidence[]) : [] }));
    const sound = await this.papers(tx, companyId, current.flatMap(item => item.papers));
    return incomeSection(current.map(({ row, papers }) => ({
      source: { id: row.id, number: row.receivedReference ?? row.description.slice(0, 60), party: row.payerName, projectCode: row.project.projectCode, date: day(row.receivedOn ?? row.agreedOn), amount: satang(row.amount), approved: true },
      withheld: row.state === 'RECEIVED' ? satang(row.withheldAmount) : 0n,
      postedNet: entries.filter(entry => row.events.some(event => event.id === entry.sourceId)).reduce((sum, entry) => sum + (entry.kind.endsWith('_BACK') ? -satang(entry.amount) : satang(entry.amount)), 0n),
      certificate: papers.some(paper => paper.kind === 'WHT_CERTIFICATE'), papersSound: papers.every(paper => sound(paper, 'PROJECT', row.projectId)),
    })));
  }
}
export type TaxLedgerReport = Awaited<ReturnType<TaxLedgerReconciliationService['month']>>;
