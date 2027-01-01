import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { DocumentStorage } from '../documents/document-storage';
import { DocumentsService } from '../documents/documents.service';
import { PrismaService } from '../prisma/prisma.service';
import { accountantWorkbook, paperName, paperParts, zipFile, type AccountantColumn, type AccountantSheet } from './accountant-workbook';
import { currentPapers, type KeptPaper } from './finance-evidence-access';
import { person, stepConflict as conflict, stepDigest, stepMissing, withinStep, type StepContext, type StepTx as Tx } from './finance-step';
import { chequeToday } from './payment-cheque-contract';
import { ReceiptEvidenceService } from './receipt-evidence.service';
import { seesColleagueClaims } from './reimbursement.service';
import { approvedInvoicePaymentWhere } from './supplier-payment-evidence';
import { taxKinds, type TaxKind } from './tax-record-contract';
import { TaxRecordService } from './tax-record.service';

type Auth = AuthenticatedUserContext;
type Paper = { documentId: string; name: string; sources: string[]; size: number; checksum: string | null; storageKey: string };
type Gap = { key: string; count: number };
type Source = { type: string; folder: string; id: string; projectId: string; number: string };
/** A paper that a tax record of this month was made from, whatever month its invoice or payment is in. */
type TaxPaper = KeptPaper & { projectId: string; number: string };
type Omitted = 'petty-cash' | 'reimbursements' | 'other-income' | 'borrowing';
/** The file covers the whole Company, so a person limited to some projects cannot make it. */
export const ACCOUNTANT_FILE_RIGHTS = ['finance.supplier_invoice.view', 'finance.client_invoice.view', 'finance.payment.view', 'finance.bank_reconciliation.view', 'documents.document.view', 'projects.access_all'] as const;
const ENTITY = 'ACCOUNTANT_FILE', ROWS = 20_000, PART_BYTES = 50 * 1024 * 1024, PART_FILES = 500;
const day = (value: Date) => value.toISOString().slice(0, 10), thaiDay = (value: Date) => day(new Date(value.getTime() + 7 * 3_600_000));
const zero = new Prisma.Decimal(0), sum = <T>(rows: readonly T[], pick: (row: T) => Prisma.Decimal) => rows.reduce((total, row) => total.plus(pick(row)), zero);
const list = (values: ReadonlyArray<string | null | undefined>) => [...new Set(values.filter(Boolean))].join(', ') || null;
const text = (th: string, en: string): AccountantColumn => ({ th, en, kind: 'text' }), money = (th: string, en: string): AccountantColumn => ({ th, en, kind: 'money' }), date = (th: string, en: string): AccountantColumn => ({ th, en, kind: 'date' });
const project = text('โครงการ', 'Project'), taxId = text('เลขผู้เสียภาษี', 'Tax ID'), amount = money('จำนวนเงิน', 'Amount');
const names = { projectCode: true } as const, party = { registrationNumber: true } as const;

@Injectable()
export class AccountantFileService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly documents: DocumentsService, private readonly storage: DocumentStorage, private readonly tax: TaxRecordService, private readonly receipts: ReceiptEvidenceService) {}

  async read(auth: Auth, month: string) {
    return this.within(auth, async (tx, live) => {
      const file = await this.build(tx, live, month), history = await this.history(tx, live.companyId, month), sent = history.find(row => row.action === 'DOWNLOAD_WORKBOOK');
      const people = await tx.user.findMany({ where: { companyId: live.companyId, id: { in: history.map(row => row.actorUserId ?? '').filter(Boolean) } }, ...person });
      return { month, company: file.company, currency: file.currency, digest: file.digest, monthEnded: chequeToday() >= file.end, changed: Boolean(sent && sent.digest !== file.digest), sheets: file.sheets, gaps: file.gaps, omitted: file.omitted,
        papers: { count: file.papers.length, bytes: file.papers.reduce((total, paper) => total + paper.size, 0), parts: file.parts.map(part => part.length) },
        history: history.slice(0, 20).map(row => ({ id: row.id, action: row.action, part: row.part, at: row.at, by: people.find(who => who.id === row.actorUserId)?.displayName ?? '—' })) };
    });
  }

  async workbook(context: StepContext, month: string, digest: string): Promise<Buffer> {
    return this.within(context.auth, async (tx, auth) => {
      const file = await this.same(tx, auth, month, digest), bytes = accountantWorkbook([this.summary(file, month), ...file.sheets, this.index(file.parts)]);
      await this.record(tx, context, auth, 'DOWNLOAD_WORKBOOK', month, digest, { sheets: Object.fromEntries(file.sheets.map(sheet => [sheet.key, sheet.rows.length])), sha256: createHash('sha256').update(bytes).digest('hex') });
      return bytes;
    });
  }

  /** Files are read outside the transaction. The month is then checked again before anything is handed over. */
  async papers(context: StepContext, month: string, part: number, digest: string): Promise<Buffer> {
    const chosen = await this.within(context.auth, async (tx, auth) => (await this.same(tx, auth, month, digest)).parts[part - 1] ?? stepMissing('ACCOUNTANT_FILE_PART_NOT_FOUND')), entries = [];
    for (const paper of chosen) {
      const bytes = await this.storage.read(paper.storageKey).catch(() => null);
      if (!bytes || bytes.length !== paper.size || paper.checksum && createHash('sha256').update(bytes).digest('hex') !== paper.checksum) return conflict('ACCOUNTANT_FILE_PAPER_DAMAGED', 'A stored paper is missing or has changed, so nothing was sent: ' + paper.name);
      entries.push({ name: paper.name, bytes });
    }
    const zip = zipFile(entries, false);
    return this.within(context.auth, async (tx, auth) => {
      await this.same(tx, auth, month, digest);
      await this.record(tx, context, auth, 'DOWNLOAD_PAPERS', month, digest, { part, files: chosen.length, documentIds: chosen.map(paper => paper.documentId), sha256: createHash('sha256').update(zip).digest('hex') });
      return zip;
    });
  }

  private within<T>(auth: Auth, work: (tx: Tx, auth: Auth) => Promise<T>) { return withinStep(this.prisma, auth, ACCOUNTANT_FILE_RIGHTS, work); }
  private async same(tx: Tx, auth: Auth, month: string, digest: string) {
    const file = await this.build(tx, auth, month);
    return file.digest === digest ? file : conflict('ACCOUNTANT_FILE_CHANGED', 'Something in this month has changed. Reload, review it and download every part again.');
  }
  private record(tx: Tx, context: StepContext, auth: Auth, action: string, month: string, digest: string, values: Record<string, unknown>) {
    return this.audit.record({ ...context, auth, entityType: ENTITY, entityId: auth.companyId, action, newValues: { month, digest, ...values } }, tx);
  }
  private async history(tx: Tx, companyId: string, month: string) {
    const rows = await tx.auditLog.findMany({ where: { companyId, entityType: ENTITY, entityId: companyId, newValues: { path: ['month'], equals: month } }, orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }], take: 200, select: { id: true, action: true, actorUserId: true, occurredAt: true, newValues: true } });
    return rows.map(row => { const values = row.newValues as { digest?: string; part?: number }; return { id: row.id, action: row.action, actorUserId: row.actorUserId, at: row.occurredAt, digest: values.digest ?? null, part: values.part ?? null }; });
  }

  private async build(tx: Tx, auth: Auth, month: string) {
    const companyId = auth.companyId, start = new Date(month + '-01T00:00:00.000Z'), next = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1)), inMonth = { gte: start, lt: next }, end = day(new Date(next.getTime() - 86_400_000));
    const has = (code: string) => auth.permissions.includes(code), cashSeen = has('finance.petty_cash.view') && (has('finance.petty_cash.view_central') || has('finance.petty_cash.approve')), claimsSeen = has('finance.reimbursement.view') && seesColleagueClaims(auth), incomeSeen = has('finance.other_income.view'), loansSeen = has('finance.borrowing.view');
    // Settled means paid by an approved payment dated by the end of the month.
    const settled = { where: { payment: { ...approvedInvoicePaymentWhere.payment, paymentDate: { lt: next } } }, select: { allocatedAmount: true } }, invoiceOrder = [{ invoiceDate: 'asc' as const }, { id: 'asc' as const }];
    const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { companyName: true, baseCurrencyCode: true } });
    const bills = await tx.supplierInvoice.findMany({ where: { companyId, state: 'APPROVED', invoiceDate: { lt: next } }, orderBy: invoiceOrder, include: { project: { select: names }, supplier: { select: { ...party, supplierName: true } }, paymentAllocations: settled,
      items: { select: { purchaseOrderLine: { select: { purchaseOrder: { select: { poNumber: true } } } } } } } });
    const sales = await tx.clientInvoice.findMany({ where: { companyId, state: { in: ['APPROVED', 'ISSUED'] }, invoiceDate: { lt: next } }, orderBy: invoiceOrder, include: { project: { select: names }, customer: { select: { ...party, customerName: true } }, receiptAllocations: settled } });
    const payments = await tx.payment.findMany({ where: { companyId, ...approvedInvoicePaymentWhere.payment, paymentDate: inMonth }, orderBy: [{ paymentDate: 'asc' }, { id: 'asc' }], include: { project: { select: names }, supplier: { select: { ...party, supplierName: true } }, customer: { select: { ...party, customerName: true } }, subcontractor: { select: { ...party, subcontractorName: true } },
      supplierAllocations: { select: { supplierInvoice: { select: { supplierInvoiceNumber: true } } } }, clientAllocations: { select: { clientInvoice: { select: { clientInvoiceNumber: true } } } }, subcontractAllocations: { select: { subcontractCertification: { select: { certificationNumber: true } } } }, supplierAdvance: { select: { reason: true } } } });
    const banks = await tx.bankReconciliation.findMany({ where: { companyId, month: start }, orderBy: [{ bankName: 'asc' }, { accountNumber: 'asc' }], include: { lines: { orderBy: { lineNumber: 'asc' }, include: { matches: { select: { payment: { select: { paymentNumber: true } } } }, latePayments: { select: { payment: { select: { paymentNumber: true } } } }, _count: { select: { reimbursements: true, salaries: true, cash: true, otherIncomes: true, borrowings: true } } } } } });
    const cash = cashSeen ? await tx.pettyCashEvent.findMany({ where: { companyId, cashDelta: { not: 0 }, OR: [{ request: { is: { settledOn: inMonth } } }, { recordedAt: { gte: new Date(start.getTime() - 7 * 3_600_000), lt: new Date(next.getTime() - 7 * 3_600_000) } }] }, orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
      include: { fund: { select: { kind: true, project: { select: names }, custodian: person } }, request: { select: { kind: true, settledOn: true, description: true, recipientName: true, receiptMissingReason: true, project: { select: names } } } } }) : [];
    const claims = claimsSeen ? await tx.employeeReimbursement.findMany({ where: { companyId, state: { in: ['PAID', 'RECEIVED'] }, paidOn: inMonth }, orderBy: [{ paidOn: 'asc' }, { id: 'asc' }], include: { project: { select: names }, claimant: person } }) : [];
    const incomes = incomeSeen ? await tx.otherIncome.findMany({ where: { companyId, state: 'RECEIVED', receivedOn: inMonth }, orderBy: [{ receivedOn: 'asc' }, { id: 'asc' }], include: { project: { select: names }, events: { orderBy: { version: 'asc' }, select: { action: true, evidence: true } } } }) : [];
    const loans = loansSeen ? await tx.borrowingReceipt.findMany({ where: { companyId, state: 'CONFIRMED', receivedOn: inMonth }, orderBy: [{ receivedOn: 'asc' }, { id: 'asc' }], include: { borrowing: true } }) : [];
    if ([bills, sales, payments, cash, claims, incomes, loans].some(rows => rows.length > ROWS)) conflict('ACCOUNTANT_FILE_TOO_LARGE', 'This month has more records than one file can hold.');
    if ([...bills, ...sales, ...payments].some(row => row.currencyCode !== company.baseCurrencyCode)) conflict('ACCOUNTANT_FILE_CURRENCY', 'Some records use another currency, so the totals cannot be added up.');

    const newBills = bills.filter(row => row.invoiceDate >= start), newSales = sales.filter(row => row.invoiceDate >= start), paid = payments.filter(row => row.paymentDirection === 'OUTBOUND'), received = payments.filter(row => row.paymentDirection === 'INBOUND');
    const who = (row: typeof payments[number]) => row.supplier?.supplierName ?? row.subcontractor?.subcontractorName ?? row.customer?.customerName ?? null, whoTax = (row: typeof payments[number]) => (row.supplier ?? row.subcontractor ?? row.customer)?.registrationNumber ?? null;
    const paymentRow = (row: typeof payments[number]) => [day(row.paymentDate), row.paymentNumber, who(row), whoTax(row), row.project.projectCode, row.paymentMethod, row.reference,
      list([...row.supplierAllocations.map(item => item.supplierInvoice.supplierInvoiceNumber), ...row.clientAllocations.map(item => item.clientInvoice.clientInvoiceNumber), ...row.subcontractAllocations.map(item => item.subcontractCertification.certificationNumber), row.supplierAdvance ? 'Advance: ' + row.supplierAdvance.reason : null]), row.amount.toFixed(2)];
    const open = <T extends { totalAmount: Prisma.Decimal }>(rows: readonly T[], used: (row: T) => Prisma.Decimal) => rows.flatMap(row => { const done = used(row), left = row.totalAmount.minus(done); return left.isZero() ? [] : [{ row, done, left }]; });
    const paymentColumns = [date('วันที่', 'Date'), text('เลขที่', 'Number'), text('คู่ค้า', 'Name'), taxId, project, text('วิธีชำระ', 'Method'), text('อ้างอิง', 'Reference'), text('ชำระรายการ', 'Paid for'), amount];
    const balanceColumns = [date('วันที่', 'Date'), date('ครบกำหนด', 'Due'), text('เลขที่', 'Number'), text('คู่ค้า', 'Name'), project, money('ยอดใบแจ้งหนี้', 'Invoice amount'), money('ชำระแล้ว', 'Settled'), money('คงเหลือ', 'Outstanding')];
    const sheets: AccountantSheet[] = [
      { key: 'purchases', th: 'ซื้อ', en: 'Purchases', columns: [date('วันที่', 'Date'), text('เลขที่', 'Number'), text('เลขที่ของผู้ขาย', 'Supplier reference'), text('ผู้ขาย', 'Supplier'), taxId, project, text('ใบสั่งซื้อ', 'Purchase orders'), amount],
        rows: newBills.map(row => [day(row.invoiceDate), row.supplierInvoiceNumber, row.supplierReference, row.supplier.supplierName, row.supplier.registrationNumber, row.project.projectCode, list(row.items.map(item => item.purchaseOrderLine?.purchaseOrder.poNumber)), row.totalAmount.toFixed(2)]) },
      { key: 'sales', th: 'ขาย', en: 'Sales', columns: [date('วันที่', 'Date'), text('เลขที่', 'Number'), text('ลูกค้า', 'Customer'), taxId, project, amount], rows: newSales.map(row => [day(row.invoiceDate), row.clientInvoiceNumber, row.customer.customerName, row.customer.registrationNumber, row.project.projectCode, row.totalAmount.toFixed(2)]) },
      { key: 'payments', th: 'จ่ายเงิน', en: 'Payments', columns: paymentColumns, rows: paid.map(paymentRow) }, { key: 'receipts', th: 'รับเงิน', en: 'Receipts', columns: paymentColumns, rows: received.map(paymentRow) },
      { key: 'payables', th: 'เจ้าหนี้คงเหลือ', en: 'Payables', columns: balanceColumns, rows: open(bills, row => sum(row.paymentAllocations, item => item.allocatedAmount)).map(({ row, done, left }) => [day(row.invoiceDate), row.dueDate && day(row.dueDate), row.supplierInvoiceNumber, row.supplier.supplierName, row.project.projectCode, row.totalAmount.toFixed(2), done.toFixed(2), left.toFixed(2)]) },
      { key: 'receivables', th: 'ลูกหนี้คงเหลือ', en: 'Receivables', columns: balanceColumns, rows: open(sales, row => sum(row.receiptAllocations, item => item.allocatedAmount)).map(({ row, done, left }) => [day(row.invoiceDate), row.dueDate && day(row.dueDate), row.clientInvoiceNumber, row.customer.customerName, row.project.projectCode, row.totalAmount.toFixed(2), done.toFixed(2), left.toFixed(2)]) },
    ];
    const taxNames: Record<TaxKind, [string, string]> = { 'input-vat': ['ภาษีซื้อ', 'Purchase VAT'], 'output-vat': ['ภาษีขาย', 'Sales VAT'], 'wht-paid': ['หัก ณ ที่จ่าย', 'Tax withheld'], 'wht-received': ['ถูกหักภาษี', 'Tax withheld from us'] }, gaps: Gap[] = [], kinds = Object.keys(taxKinds) as TaxKind[], taxPapers: TaxPaper[] = [];
    for (const section of await this.tax.sections(tx, auth, kinds, month)) {
      const vat = taxKinds[section.kind].vat, [th, en] = taxNames[section.kind];
      // One line per kind of income, as the withholding return needs it.
      sheets.push({ key: section.kind, th, en, columns: [date('วันที่เอกสาร', 'Document date'), text('เลขที่เอกสาร', 'Document number'), text('คู่ค้า', 'Name'), taxId, text('ที่อยู่', 'Address'), ...(vat ? [] : [text('แบบ', 'Return'), text('ประเภทเงินได้', 'Kind of income')]), text('รายการในระบบ', 'ERP record'), project, money('มูลค่าก่อนภาษี', 'Amount before tax'), money('ภาษี', 'Tax'), ...(vat ? [money('ไม่มีภาษี', 'Amount without VAT')] : [])],
        rows: section.rows.filter(row => !row.cancelled).flatMap(row => { const first = [row.details.documentDate, row.details.documentNumber, row.party, row.partyTaxId, row.partyAddress], source = [row.number, row.projectCode];
          return vat ? [[...first, ...source, row.details.base, row.details.tax, row.details.untaxed]] : row.details.lines.map(line => [...first, row.details.form, line.incomeType, ...source, line.base, line.tax]); }) });
      const used = section.rows.filter(row => !row.cancelled), chosen = await this.tax.chosenPapers(tx, companyId, section.kind, used.map(row => row.id));
      taxPapers.push(...chosen.map(({ sourceId, documentId, checksum }) => { const row = used.find(item => item.id === sourceId)!; return { documentId, checksum, entityType: taxKinds[section.kind].attachedTo, entityId: sourceId, projectId: row.projectId, number: row.number }; }));
      gaps.push({ key: 'undecided-' + section.kind, count: section.missingCount }, { key: 'repeated-' + section.kind, count: section.rows.filter(row => row.repeated && !row.cancelled).length });
    }
    sheets.push({ key: 'bank', th: 'ธนาคาร', en: 'Bank statements', columns: [text('ธนาคาร', 'Bank'), text('เลขที่บัญชี', 'Account'), text('สถานะ', 'Status'), date('วันที่', 'Date'), money('เข้า', 'In'), money('ออก', 'Out'), text('อ้างอิง', 'Reference'), text('รายละเอียด', 'Description'), text('จับคู่กับ', 'Matched to')],
      rows: banks.flatMap(bank => bank.lines.map(line => [bank.bankName, bank.accountNumber, bank.state, day(line.occurredOn), line.direction === 'INBOUND' ? line.amount.toFixed(2) : null, line.direction === 'OUTBOUND' ? line.amount.toFixed(2) : null, line.reference, line.description,
        list([...line.matches.map(item => item.payment.paymentNumber), ...line.latePayments.map(item => item.payment.paymentNumber), line._count.salaries ? 'Salary' : null, line._count.reimbursements ? 'Reimbursement' : null, line._count.cash ? 'Petty cash' : null, line._count.otherIncomes ? 'Other income' : null, line._count.borrowings ? 'Borrowing' : null, line.explanation])])) });
    if (cashSeen) sheets.push({ key: 'petty-cash', th: 'เงินสดย่อย', en: 'Petty cash', columns: [date('วันที่', 'Date'), text('กองทุน', 'Fund'), text('ผู้ถือเงิน', 'Holder'), project, text('รายการ', 'Movement'), text('รายละเอียด', 'Description'), text('ผู้รับเงิน', 'Paid to'), text('เหตุผลที่ไม่มีใบเสร็จ', 'Why no receipt'), money('เข้าออก', 'In or out')],
      rows: cash.map(row => ({ row, on: day(row.request?.settledOn ?? new Date(thaiDay(row.recordedAt))) })).filter(({ on }) => on >= day(start) && on <= end).map(({ row, on }) => [on, row.fund.project?.projectCode ?? row.fund.kind, row.fund.custodian.displayName, row.request?.project?.projectCode ?? null, row.request?.kind ?? row.action, row.request?.description ?? row.note, row.request?.recipientName ?? null, row.request?.receiptMissingReason ?? null, row.cashDelta.toFixed(2)]) });
    if (claimsSeen) sheets.push({ key: 'reimbursements', th: 'เบิกคืนพนักงาน', en: 'Reimbursements', columns: [date('วันที่จ่าย', 'Paid on'), text('ผู้เบิก', 'Paid to'), project, text('รายละเอียด', 'Description'), date('วันที่ซื้อ', 'Spent on'), text('วิธีชำระ', 'Method'), text('อ้างอิง', 'Reference'), amount],
      rows: claims.map(row => [day(row.paidOn!), row.claimant.displayName, row.project.projectCode, row.description, day(row.spentOn), row.paymentMethod, row.paymentReference, row.amount.toFixed(2)]) });
    if (incomeSeen) sheets.push({ key: 'other-income', th: 'รายได้อื่น', en: 'Other income', columns: [date('วันที่รับ', 'Received on'), text('ประเภท', 'Kind'), text('ผู้จ่ายเงิน', 'Payer'), taxId, text('ที่อยู่', 'Address'), project, text('รายละเอียด', 'Description'), text('วิธีรับ', 'Method'), text('อ้างอิง', 'Reference'), money('ยอดตามข้อตกลง', 'Agreed amount'), money('ภาษีที่ถูกหัก', 'Tax withheld from us'), money('เงินที่ได้รับ', 'Money received')],
      rows: incomes.map(row => [day(row.receivedOn!), incomeNames[row.kind]!, row.payerName, row.payerTaxId, row.payerAddress, row.project.projectCode, row.description, row.receivedMethod, row.receivedReference, row.amount.toFixed(2), row.withheldAmount!.toFixed(2), row.amount.minus(row.withheldAmount!).toFixed(2)]) });
    if (loansSeen) sheets.push({ key: 'borrowing', th: 'เงินกู้ยืม', en: 'Borrowing', columns: [date('วันที่รับ', 'Received on'), text('ผู้ให้กู้', 'Lender'), text('ประเภทผู้ให้กู้', 'Kind of lender'), taxId, text('ที่อยู่', 'Address'), text('เลขที่สัญญา', 'Agreement'), date('วันที่ทำสัญญา', 'Agreed on'), text('เงื่อนไขดอกเบี้ยตามสัญญา', 'Interest terms in the agreement'), text('วิธีรับ', 'Method'), text('อ้างอิง', 'Reference'), money('เงินต้นตามสัญญา', 'Principal in the agreement'), money('เงินต้นที่ได้รับ', 'Principal received')],
      rows: loans.map(row => [day(row.receivedOn), row.borrowing.lenderName, lenderNames[row.borrowing.lenderKind]!, row.borrowing.lenderTaxId, row.borrowing.lenderAddress, row.borrowing.agreementReference, day(row.borrowing.agreedOn), row.borrowing.interestTerms ?? 'ไม่มีดอกเบี้ย / Interest-free', row.method, row.reference, row.borrowing.principal.toFixed(2), row.amount.toFixed(2)]) });
    // Only papers kept since the last receipt count: a returned payment's certificate proves nothing about the next one.
    const uncertified = incomes.filter(row => !row.withheldAmount!.isZero() && !row.events.slice(row.events.map(event => event.action).lastIndexOf('RECEIVE')).some(event => (event.evidence as Array<{ kind: string }>).some(paper => paper.kind === 'WHT_CERTIFICATE'))).length;

    const waiting = { companyId, state: { in: ['DRAFT', 'SUBMITTED'] } }, sources = [...newBills.map(row => ({ type: 'SUPPLIER_INVOICE', folder: '1-purchases', id: row.id, projectId: row.projectId, number: row.supplierInvoiceNumber })), ...newSales.map(row => ({ type: 'CLIENT_INVOICE', folder: '2-sales', id: row.id, projectId: row.projectId, number: row.clientInvoiceNumber })),
      ...paid.map(row => ({ type: 'PAYMENT', folder: '3-payments', id: row.id, projectId: row.projectId, number: row.paymentNumber })), ...received.map(row => ({ type: 'PAYMENT', folder: '4-receipts', id: row.id, projectId: row.projectId, number: row.paymentNumber }))];
    const current = await currentPapers(tx, companyId, taxPapers);
    const { papers, bare, hidden } = await this.collect(tx, auth, sources, taxPapers.filter(current));
    gaps.unshift({ key: 'waiting-purchases', count: await tx.supplierInvoice.count({ where: { ...waiting, invoiceDate: inMonth } }) }, { key: 'waiting-sales', count: await tx.clientInvoice.count({ where: { ...waiting, invoiceDate: inMonth } }) }, { key: 'waiting-payments', count: await tx.payment.count({ where: { ...waiting, paymentDate: inMonth } }) });
    gaps.push({ key: 'receipt-evidence', count: (await this.receipts.incomplete(tx, companyId, { paymentDate: inMonth })).length }, { key: 'other-income-certificate', count: uncertified }, { key: 'bank-missing', count: banks.length ? 0 : 1 }, { key: 'bank-unchecked', count: banks.filter(bank => bank.state !== 'CHECKED').length }, { key: 'no-paper', count: bare }, { key: 'hidden-paper', count: hidden }, { key: 'tax-paper', count: new Set(taxPapers.filter(paper => !current(paper)).map(paper => paper.entityId)).size });
    const omitted: Omitted[] = ([['petty-cash', cashSeen], ['reimbursements', claimsSeen], ['other-income', incomeSeen], ['borrowing', loansSeen]] as const).flatMap(([key, seen]) => seen ? [] : [key]), known = gaps.filter(gap => gap.count > 0);
    return { company: company.companyName, currency: company.baseCurrencyCode, end, sheets, gaps: known, omitted, papers, parts: paperParts(papers, PART_BYTES, PART_FILES), digest: stepDigest([month, company, sheets, known, omitted, papers.map(paper => [paper.name, paper.documentId, paper.checksum, paper.size])]) };
  }

  /** Only papers attached to these records, and only those this person may open. A shared paper is sent once. */
  private async collect(tx: Tx, auth: Auth, month: readonly Source[], taxPapers: readonly TaxPaper[]) {
    // A tax record can report a paper from another month's invoice or payment. Only the chosen paper comes with it.
    const listed = new Set(month.map(row => row.type + row.id)), extra = taxPapers.filter(paper => !listed.has(paper.entityType + paper.entityId));
    const sources: Source[] = [...month, ...new Map(extra.map(paper => [paper.entityType + paper.entityId, { type: paper.entityType, folder: '5-tax', id: paper.entityId, projectId: paper.projectId, number: paper.number }])).values()];
    const wanted = new Set(extra.map(paper => paper.entityType + paper.entityId + paper.documentId));
    const found = sources.length ? await tx.documentLink.findMany({ where: { document: { companyId: auth.companyId, isActive: true }, entityType: { in: ['SUPPLIER_INVOICE', 'CLIENT_INVOICE', 'PAYMENT'] }, OR: [{ entityId: { in: month.map(row => row.id) } }, { documentId: { in: extra.map(paper => paper.documentId) } }] }, orderBy: [{ linkedAt: 'asc' }, { id: 'asc' }],
      select: { entityType: true, entityId: true, document: { select: { id: true, fileName: true, fileSizeBytes: true, checksum: true, storageKey: true, links: { select: { entityType: true, entityId: true } } } } } }) : [];
    const links = found.filter(link => listed.has(link.entityType + link.entityId) || wanted.has(link.entityType + link.entityId + link.document.id));
    const papers = new Map<string, Paper>(), allowed = new Map<string, boolean>(), files = new Map(links.map(link => [link.entityType + link.entityId, [] as typeof links]));
    for (const link of links) files.get(link.entityType + link.entityId)!.push(link);
    for (const projectId of new Set(sources.map(row => row.projectId))) {
      const documents = [...new Map(sources.filter(row => row.projectId === projectId).flatMap(row => files.get(row.type + row.id) ?? []).map(link => [link.document.id, link.document])).values()], seen = new Set((await this.documents.filterSourceDocuments(auth, projectId, documents, tx)).map(row => row.id));
      for (const document of documents) allowed.set(document.id, (allowed.get(document.id) ?? true) && seen.has(document.id));
    }
    let bare = 0;
    for (const source of sources) {
      const own = files.get(source.type + source.id) ?? [];
      if (!own.length) bare++;
      own.filter(link => allowed.get(link.document.id)).forEach(({ document }, i) => {
        const kept = papers.get(document.id);
        if (kept) kept.sources.push(source.number);
        else papers.set(document.id, { documentId: document.id, name: paperName(source.folder, source.number, i + 1, document.fileName), sources: [source.number], size: document.fileSizeBytes, checksum: document.checksum, storageKey: document.storageKey });
      });
    }
    // Two suppliers can use the same invoice number, so equal names get the record id as well.
    const used = new Set<string>();
    for (const paper of papers.values()) { if (used.has(paper.name.toLowerCase())) paper.name = paper.name.replace(/( - )(?=[^/]*$)/, ' ' + paper.documentId.slice(0, 8) + '$1'); used.add(paper.name.toLowerCase()); }
    return { papers: [...papers.values()], bare, hidden: [...allowed.values()].filter(ok => !ok).length };
  }

  private summary(file: Awaited<ReturnType<AccountantFileService['build']>>, month: string): AccountantSheet {
    const total = (sheet: AccountantSheet) => { const last = sheet.columns.reduce((found, column, i) => column.kind === 'money' ? i : found, -1); return ['bank', 'petty-cash'].includes(sheet.key) || last < 0 ? null : sum(sheet.rows, row => new Prisma.Decimal(row[taxTotal(sheet, last)] ?? 0)).toFixed(2); };
    // For VAT, the tax column matters, not the amount without VAT that follows it.
    const taxTotal = (sheet: AccountantSheet, last: number) => sheet.key.endsWith('-vat') ? last - 1 : last;
    return { key: 'summary', th: 'สรุป', en: 'Summary', columns: [text('รายการ', 'Item'), text('จำนวน', 'Count'), money('ยอดรวม', 'Total')], rows: [['บริษัท / Company: ' + file.company, null, null], ['เดือน / Month: ' + month, null, null], ['สกุลเงิน / Currency: ' + file.currency, null, null],
      ['เจ้าหนี้และลูกหนี้คงเหลือ ณ ' + file.end + ' / Payables and receivables at ' + file.end, null, null], ...file.sheets.map(sheet => [sheet.th + ' / ' + sheet.en, String(sheet.rows.length), total(sheet)]), ['เอกสารแนบ / Papers', String(file.papers.length), null],
      ...file.gaps.map(gap => ['ต้องตรวจสอบ / To check: ' + gapText[gap.key], String(gap.count), null]), ...file.omitted.map(key => ['ไม่รวม / Not included: ' + omittedText[key], null, null])] };
  }
  private index(parts: readonly Paper[][]): AccountantSheet {
    return { key: 'papers', th: 'เอกสารแนบ', en: 'Papers', columns: [text('ชุดที่', 'Part'), text('ไฟล์', 'File'), text('ของรายการ', 'Belongs to'), text('รหัสตรวจสอบ', 'SHA-256')], rows: parts.flatMap((part, i) => part.map(paper => [String(i + 1), paper.name, list(paper.sources), paper.checksum])) };
  }
}

const lenderNames: Record<string, string> = { DIRECTOR: 'กรรมการ / Director', LENDER: 'บริษัทเงินทุน / Finance company', PERSON: 'บุคคลธรรมดา / Individual' };
const incomeNames: Record<string, string> = { SCRAP: 'ขายเศษวัสดุ / Scrap or surplus', RENTAL: 'ให้เช่า / Rental', ASSET: 'ขายทรัพย์สินเก่า / Old asset', SERVICE: 'บริการอื่น / Other service' };
const omittedText: Record<Omitted, string> = { 'petty-cash': 'เงินสดย่อย / petty cash', reimbursements: 'เบิกคืนพนักงาน / reimbursements', 'other-income': 'รายได้อื่น / other income', borrowing: 'เงินกู้ยืมของบริษัท / company borrowing' };
const perTax = (prefix: string, say: (th: string, en: string) => string) => Object.fromEntries(([['input-vat', 'ภาษีซื้อ', 'purchase VAT'], ['output-vat', 'ภาษีขาย', 'sales VAT'], ['wht-paid', 'ภาษีที่เราหัก', 'tax withheld'], ['wht-received', 'ภาษีที่ถูกหัก', 'tax withheld from us']] as const).map(([kind, th, en]) => [prefix + kind, say(th, en)]));
/** Written into the workbook, so the accountant sees what is still open. */
export const gapText: Record<string, string> = {
  'waiting-purchases': 'ใบแจ้งหนี้ซื้อที่ยังไม่อนุมัติ / purchase invoices not approved yet', 'waiting-sales': 'ใบแจ้งหนี้ขายที่ยังไม่อนุมัติ / sales invoices not approved yet', 'waiting-payments': 'รายการรับจ่ายที่ยังไม่อนุมัติ / payments or receipts not approved yet',
  ...perTax('undecided-', (th, en) => th + ': ยังไม่ได้ระบุ / no ' + en + ' decision yet'), ...perTax('repeated-', (th, en) => th + ': เลขที่ซ้ำ / repeated ' + en + ' number'),
  'receipt-evidence': 'รายการรับเงินที่หลักฐานยังไม่ครบ / customer receipts with papers missing',
  'other-income-certificate': 'รายได้อื่นที่ถูกหักภาษีแต่ยังไม่มีหนังสือรับรอง / other income with tax withheld and no certificate',
  'bank-missing': 'ไม่มีรายการเดินบัญชีของเดือนนี้ / no bank statement for this month', 'bank-unchecked': 'รายการเดินบัญชีที่ยังไม่ได้ตรวจ / bank statements not checked yet', 'no-paper': 'รายการที่ไม่มีเอกสารแนบ / records with no paper attached', 'hidden-paper': 'เอกสารที่ผู้จัดทำไม่มีสิทธิ์เปิด / papers the maker may not open',
  'tax-paper': 'รายการภาษีที่เอกสารซึ่งเลือกไว้หายหรือเปลี่ยนไป / tax records whose chosen paper is missing, archived or changed',
};
