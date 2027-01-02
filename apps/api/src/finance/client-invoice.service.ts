import { createHash } from 'node:crypto';
import {clientInvoiceReviewPin,clientInvoiceReviewReplayPayload} from './client-invoice-review-pin';

import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { NumberSequenceService } from '../administration/number-sequence.service';
import { ApprovalService } from '../approval/approval.service';
import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { invoiceExportReconciled, approvedAllocationScopeMatches } from './invoice-export-integrity';
import { withHeldXpBudgetSubmission } from '../procurement/xp-budget-held-submission';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import { renderAccountsReceivableCsv } from './accounts-receivable-csv';
import { verifiedBillingConfirmationIds } from './client-billing-selected-confirmation';
import { receivableBasis, type ReceivableInvoice } from './client-billing-receivable-contract';
import { clientReceiptEvidence } from './supplier-payment-evidence';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';

type Db = Prisma.TransactionClient | PrismaService;
const AR_EXPORT_ROW_LIMIT = 10_000;
type AuditContext = { auth: AuthenticatedUserContext; correlationId?: string };

export type ClientInvoiceLineInput = { description: string; amount: Prisma.Decimal };
export type ClientInvoiceDraftUpdate = { invoiceDate?: Date; dueDate?: Date | null };
export type ClientInvoiceLineUpdate = Partial<ClientInvoiceLineInput>;
export type ClientInvoiceDraftInput = {
  customerId: string;
  invoiceDate: Date;
  dueDate?: Date | null;
  createKey: string;
  lines: ClientInvoiceLineInput[];
};

@Injectable()
export class ClientInvoiceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly approvals: ApprovalService,
    private readonly audit: AuditService,
    private readonly numbers: NumberSequenceService,
  ) {}

  async projects(auth: AuthenticatedUserContext) {
    const scope = await this.access.scopeWhere(auth);
    return this.prisma.project.findMany({
      where: { AND: [scope, { isActive: true }] },
      select: { id: true, projectCode: true, projectName: true, isActive: true },
      orderBy: [{ projectName: 'asc' }, { projectCode: 'asc' }],
    });
  }

  async balanceProjects(auth: AuthenticatedUserContext) {
    const scope = await this.access.scopeWhere(auth);
    return this.prisma.project.findMany({
      where: scope,
      select: { id: true, projectCode: true, projectName: true, isActive: true },
      orderBy: [{ projectName: 'asc' }, { projectCode: 'asc' }],
    });
  }

  workflowOptions(auth: AuthenticatedUserContext) {
    return this.prisma.approvalWorkflow.findMany({
      where: { companyId: auth.companyId, entityType: 'CLIENT_INVOICE', isActive: true },
      select: { id: true, workflowCode: true, workflowName: true },
      orderBy: [{ workflowName: 'asc' }, { workflowCode: 'asc' }],
    });
  }

  async options(auth: AuthenticatedUserContext, projectId: string) {
    await this.access.assertAccess(auth, projectId);
    const [company, project, customers] = await Promise.all([
      this.prisma.company.findUniqueOrThrow({ where: { id: auth.companyId }, select: { baseCurrencyCode: true } }),
      this.prisma.project.findFirst({
        where: { id: projectId, companyId: auth.companyId, isActive: true },
        select: { id: true },
      }),
      this.prisma.customer.findMany({
        where: { companyId: auth.companyId, isActive: true },
        select: { id: true, customerCode: true, customerName: true },
        orderBy: [{ customerName: 'asc' }, { customerCode: 'asc' }],
      }),
    ]);
    if (!project) throw this.notFound();
    return { baseCurrencyCode: 'THB', companyCurrencyCode: company.baseCurrencyCode, monetaryActivityAllowed: company.baseCurrencyCode === 'THB', customers };
  }

  async list(auth: AuthenticatedUserContext, projectId: string) {
    await this.access.assertAccess(auth, projectId);
    return this.prisma.clientInvoice.findMany({
      where: { companyId: auth.companyId, projectId },
      include: {
        customer: { select: { id: true, customerCode: true, customerName: true } },
        approvalInstance: { select: { approvalState: true } },
        _count: { select: { items: true } },
      },
      orderBy: [{ invoiceDate: 'desc' }, { clientInvoiceNumber: 'desc' }],
    });
  }

  get(auth: AuthenticatedUserContext, invoiceId: string) {
    return this.visible(auth, invoiceId, this.prisma);
  }

  async creationReceipt(auth: AuthenticatedUserContext, projectId: string, createKey: string) {
    return this.prisma.$transaction(async tx => {
      await this.access.assertAccess(auth, projectId, tx);
      const invoice = await tx.clientInvoice.findFirst({
        where: { companyId: auth.companyId, projectId, createdByUserId: auth.userId, createKey },
        select: { id: true },
      });
      return invoice ? this.visible(auth, invoice.id, tx) : null;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async accountsReceivable(auth: AuthenticatedUserContext, projectId: string) {
    // One snapshot for invoice, issuance evidence, access scope and allocations.
    // Keep the existing JSON authorization contract; CSV retains its live authority fence.
    return this.prisma.$transaction(tx => this.readAccountsReceivable(tx, auth, projectId),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private async readAccountsReceivable(db: Db, auth: AuthenticatedUserContext, projectId: string, take?: number, invoiceId?: string) {
    await this.access.assertAccess(auth, projectId, db);
    const rows = await db.clientInvoice.findMany({
      where: {
        companyId: auth.companyId, projectId, state: { in: ['APPROVED', 'ISSUED'] },
        ...(invoiceId === undefined ? {} : { id: invoiceId, currencyCode: 'THB' }),
      },
      ...(take === undefined ? {} : { take }),
      select: {
        id: true,
        companyId: true,
        projectId: true,
        customerId: true,
        state: true,
        approvalInstanceId: true,
        billingIssuances: {
          take: 2,
          select: {
            id: true, companyId: true, projectId: true, clientInvoiceId: true,
            confirmationId: true, issuedByUserId: true, snapshotHash: true,
            confirmation: { select: {
              id: true, companyId: true, projectId: true, clientInvoiceId: true,
              confirmedByUserId: true, snapshotHash: true,
            } },
          },
        },
        clientInvoiceNumber: true,
        invoiceDate: true,
        dueDate: true,
        currencyCode: true,
        totalAmount: true,
        customer: {
          select: { id: true, customerCode: true, customerName: true },
        },
        receiptAllocations: {
          where: { payment: { state: 'APPROVED', cancelledAt: null } },
          ...(invoiceId === undefined ? {} : { take: 1001 }),
          select: { id:true, clientInvoiceId:true, allocatedAmount:true, payment:{select:{id:true,companyId:true,projectId:true,customerId:true,currencyCode:true,paymentDirection:true,state:true,cancelledAt:true}} },
        },
      },
      orderBy: [
        { dueDate: 'asc' },
        { invoiceDate: 'asc' },
        { clientInvoiceNumber: 'asc' },
        { id: 'asc' },
      ],
    });
    type IssuanceAudit = NonNullable<ReceivableInvoice['billingIssuanceAudits']>[number];
    const auditsByInvoice = new Map<string, IssuanceAudit[]>();
    const issuedIds = rows.filter(row => row.state === 'ISSUED').map(row => row.id);
    // Bounded batches avoid an N+1 query and unbounded duplicate audit retrieval.
    // Missing or duplicated evidence (including overflow) holds the whole report.
    for (let offset = 0; offset < issuedIds.length; offset += 500) {
      const ids = issuedIds.slice(offset, offset + 500);
      const audits = await db.auditLog.findMany({
        where: { companyId: auth.companyId, entityType: 'CLIENT_INVOICE', action: 'BILLING_ISSUED', entityId: { in: ids } },
        take: 2 * ids.length,
        select: { companyId: true, entityType: true, entityId: true, action: true, actorUserId: true, newValues: true },
      });
      for (const audit of audits) {
        const prior = auditsByInvoice.get(audit.entityId) ?? [];
        prior.push(audit);
        auditsByInvoice.set(audit.entityId, prior);
      }
    }
    const verified = await verifiedBillingConfirmationIds(db, auth.companyId, projectId, issuedIds);
    const balances = rows.map(source => {
      const basis = receivableBasis({ ...source, billingConfirmationVerified: verified.has(source.id), billingIssuanceAudits: auditsByInvoice.get(source.id) ?? [] });
      if (basis !== 'LEGACY_APPROVED' && (basis !== 'CONFIRMED_ISSUED' || source.currencyCode !== 'THB')) {
        throw new UnprocessableEntityException({ code: 'AR_ISSUANCE_INTEGRITY_HOLD',
          detail: 'Receivable issuance evidence is inconsistent; report withheld.' });
      }
      // Preserve the exact legacy public projection; never expose proof or audit pins.
      const { id, clientInvoiceNumber, invoiceDate, dueDate, currencyCode, totalAmount, customer, receiptAllocations } = source;
      const row = { id, clientInvoiceNumber, invoiceDate, dueDate, currencyCode, totalAmount, customer };
      if(!approvedAllocationScopeMatches({id,companyId:auth.companyId,projectId,counterpartyId:customer.id,currencyCode,direction:'INBOUND'},receiptAllocations.map(a=>({id:a.id,invoiceId:a.clientInvoiceId,payment:{...a.payment,counterpartyId:a.payment.customerId}})))){
        throw new UnprocessableEntityException({code:'AR_ALLOCATION_SCOPE_HOLD',detail:'Approved receipt allocation scope is inconsistent; balance withheld.'});
      }
      const allocatedAmount = receiptAllocations.reduce(
        (sum, allocation) => sum.plus(allocation.allocatedAmount),
        new Prisma.Decimal(0),
      );
      return {
        ...row,
        allocatedAmount,
        outstandingAmount: row.totalAmount.minus(allocatedAmount),
        allocations: receiptAllocations,
      };
    });
    // Bounded export path only. Keep ordinary JSON reporting available for investigation.
    if (take !== undefined && !invoiceExportReconciled(balances)) {
      throw new UnprocessableEntityException({
        code: 'AR_EXPORT_INCONSISTENT',
        detail: 'Invoice amounts or approved allocations do not reconcile; export withheld.',
      });
    }
    return balances.map(({ allocations, ...row }) => row);
  }

  async receiptEvidence(authenticated: AuthenticatedUserContext, projectId: string, invoiceId: string) {
    return withXpAuthorityRead(this.prisma, authenticated, async ({ tx, auth }) => {
      if (!['finance.ar.view', 'finance.payment.view'].every(permission => auth.permissions.includes(permission))) {
        throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
      }
      const [invoice] = await this.readAccountsReceivable(tx, auth, projectId, undefined, invoiceId);
      if (!invoice) throw this.notFound();
      const rows = await tx.clientReceiptAllocation.findMany({
        where: { clientInvoiceId: invoice.id },
        orderBy: { id: 'asc' },
        take: 1001,
        select: {
          id: true, clientInvoiceId: true, allocatedAmount: true,
          payment: { select: {
            id: true, companyId: true, projectId: true, customerId: true, paymentDirection: true,
            currencyCode: true, state: true, amount: true, paymentNumber: true, cancelledAt: true,
          } },
        },
      });
      try {
        return clientReceiptEvidence({
          id: invoice.id, companyId: auth.companyId, projectId, customerId: invoice.customer.id,
          currencyCode: invoice.currencyCode, totalAmount: invoice.totalAmount, approvedAllocated: invoice.allocatedAmount,
        }, rows);
      } catch {
        throw new ConflictException({
          code: 'CLIENT_RECEIPT_EVIDENCE_INVALID',
          detail: 'Stored receipt allocation evidence cannot be reconciled.',
        });
      }
    });
  }

  async exportAccountsReceivable(context: AuditContext, projectId: string): Promise<Buffer> {
    return withXpAuthorityRead(this.prisma, context.auth, async ({ tx, auth }) => {
      if (!auth.permissions.includes('finance.ar.view')) {
        throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
      }
      const rows = await this.readAccountsReceivable(tx, auth, projectId, AR_EXPORT_ROW_LIMIT + 1);
      if (rows.length > AR_EXPORT_ROW_LIMIT) {
        throw new UnprocessableEntityException({
          code: 'AR_EXPORT_LIMIT_EXCEEDED',
          detail: 'The Project has more receivable rows than this export supports.',
        });
      }
      const csv = renderAccountsReceivableCsv(rows);
      await this.audit.record({
        ...context, auth, entityType: 'PROJECT', entityId: projectId, action: 'EXPORT_ACCOUNTS_RECEIVABLE',
        newValues: { rowCount: rows.length, currencies: [...new Set(rows.map(row => row.currencyCode))].sort() },
      }, tx);
      return Buffer.from(csv, 'utf8');
    });
  }

  async create(context: AuditContext, projectId: string, input: ClientInvoiceDraftInput) {
    await this.access.assertAccess(context.auth, projectId);
    if (!input.lines.length) throw new UnprocessableEntityException({ code: 'CLIENT_INVOICE_LINES_REQUIRED', detail: 'A Client Invoice requires at least one line.' });
    this.assertDates(input.invoiceDate, input.dueDate);
    for (const line of input.lines) this.assertLine(line);

    const hash = this.payloadHash(projectId, input);
    const replay = await this.prisma.clientInvoice.findFirst({
      where: { companyId: context.auth.companyId, createdByUserId: context.auth.userId, createKey: input.createKey },
    });
    if (replay) {
      if (replay.createPayloadHash !== hash) this.replayConflict();
      return this.visible(context.auth, replay.id, this.prisma);
    }

    const [company, project, customer] = await Promise.all([
      this.prisma.company.findUnique({ where: { id: context.auth.companyId }, select: { baseCurrencyCode: true } }),
      this.prisma.project.findFirst({
        where: { id: projectId, companyId: context.auth.companyId, isActive: true },
        select: { id: true },
      }),
      this.prisma.customer.findFirst({
        where: { id: input.customerId, companyId: context.auth.companyId, isActive: true },
        select: { id: true },
      }),
    ]);
    if (!company || !project || !customer) throw new UnprocessableEntityException({
      code: 'CLIENT_INVOICE_SCOPE_INVALID',
      detail: 'Client Invoice requires an active same-Company Project and Customer.',
    });

    await this.prisma.$transaction((tx) => tx.numberSequence.createMany({
      data: [{ companyId: context.auth.companyId, entityType: 'CLIENT_INVOICE', sequenceCode: 'CLIENT_INVOICE', formatTemplate: 'CIYYMM-###', resetRule: 'MONTHLY', nextValue: 1 }],
      skipDuplicates: true,
    }));

    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.access.assertAccess(context.auth, projectId, tx);
        await this.assertScope(tx, context.auth.companyId, projectId, input.customerId);

        const raced = await tx.clientInvoice.findFirst({
          where: { companyId: context.auth.companyId, createdByUserId: context.auth.userId, createKey: input.createKey },
        });
        if (raced) {
          if (raced.createPayloadHash !== hash) this.replayConflict();
          return this.visible(context.auth, raced.id, tx);
        }

        // Allocate the business number inside the same transaction as the
        // create-key claim. A losing concurrent retry therefore rolls back its
        // sequence mutation instead of advancing the Company-wide period.
        const number = await this.numbers.next(
          context.auth.companyId,
          'CLIENT_INVOICE',
          input.invoiceDate,
          tx,
        );

        const header = await tx.clientInvoice.create({
          data: {
            companyId: context.auth.companyId,
            projectId,
            customerId: input.customerId,
            clientInvoiceNumber: number,
            invoiceDate: input.invoiceDate,
            ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
            currencyCode: company.baseCurrencyCode,
            createKey: input.createKey,
            createPayloadHash: hash,
            createdByUserId: context.auth.userId,
          },
        });
        await tx.clientInvoiceItem.createMany({
          data: input.lines.map((line, i) => ({
            companyId: context.auth.companyId, projectId, clientInvoiceId: header.id,
            lineNo: i + 1, description: line.description.trim(), amount: line.amount,
          })),
        });
        await this.audit.record({
          ...context, entityType: 'CLIENT_INVOICE', entityId: header.id, action: 'CREATE_DRAFT',
          newValues: { clientInvoiceNumber: number, projectId, customerId: input.customerId },
        }, tx);
        return this.visible(context.auth, header.id, tx);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const raced = await this.prisma.clientInvoice.findFirst({
          where: { companyId: context.auth.companyId, createdByUserId: context.auth.userId, createKey: input.createKey },
        });
        if (raced) {
          if (raced.createPayloadHash !== hash) this.replayConflict();
          return this.visible(context.auth, raced.id, this.prisma);
        }
      }
      throw error;
    }
  }

  async update(context: AuditContext, invoiceId: string, input: ClientInvoiceDraftUpdate, expectedReviewPin?:string) {
    return this.prisma.$transaction(async (tx) => {
      await this.visible(context.auth, invoiceId, tx);
      await this.lock(context.auth.companyId, invoiceId, tx);
      if(expectedReviewPin!==undefined)this.assertReviewPin(await this.visible(context.auth,invoiceId,tx),expectedReviewPin);
      const current = await tx.clientInvoice.findFirst({
        where: { id: invoiceId, companyId: context.auth.companyId },
      });
      if (!current) throw this.notFound();
      this.assertDraft(current.state);
      const invoiceDate = input.invoiceDate ?? current.invoiceDate;
      const dueDate = input.dueDate === undefined ? current.dueDate : input.dueDate;
      this.assertDates(invoiceDate, dueDate);
      this.assertNumberPeriod(current.clientInvoiceNumber, invoiceDate);
      const updated = await tx.clientInvoice.update({
        where: { id: invoiceId },
        data: {
          ...(input.invoiceDate !== undefined ? { invoiceDate: input.invoiceDate } : {}),
          ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
        },
      });
      await this.audit.record({ ...context, entityType: 'CLIENT_INVOICE', entityId: invoiceId, action: 'UPDATE_DRAFT' }, tx);
      return this.visible(context.auth, updated.id, tx);
    });
  }

  async addLine(context: AuditContext, invoiceId: string, input: ClientInvoiceLineInput, expectedReviewPin?:string) {
    this.assertLine(input);
    return this.prisma.$transaction(async (tx) => {
      await this.visible(context.auth, invoiceId, tx);
      await this.lock(context.auth.companyId, invoiceId, tx);
      if(expectedReviewPin!==undefined)this.assertReviewPin(await this.visible(context.auth,invoiceId,tx),expectedReviewPin);
      const current = await tx.clientInvoice.findFirst({
        where: { id: invoiceId, companyId: context.auth.companyId },
      });
      if (!current) throw this.notFound();
      this.assertDraft(current.state);
      const max = await tx.clientInvoiceItem.aggregate({ where: { clientInvoiceId: invoiceId }, _max: { lineNo: true } });
      const item = await tx.clientInvoiceItem.create({ data: {
        companyId: current.companyId, projectId: current.projectId, clientInvoiceId: invoiceId,
        lineNo: (max._max.lineNo ?? 0) + 1, description: input.description.trim(), amount: input.amount,
      }});
      await this.audit.record({ ...context, entityType: 'CLIENT_INVOICE', entityId: invoiceId, action: 'ADD_LINE', newValues: { lineId: item.id, lineNo: item.lineNo } }, tx);
      return this.visible(context.auth, invoiceId, tx);
    });
  }

  async updateLine(context: AuditContext, itemId: string, input: ClientInvoiceLineUpdate, expectedReviewPin?:string) {
    return this.prisma.$transaction(async (tx) => {
      const visibleItem = await tx.clientInvoiceItem.findFirst({ where: { id: itemId, clientInvoice: { companyId: context.auth.companyId } } });
      if (!visibleItem) throw this.notFound();
      await this.access.assertAccess(context.auth, visibleItem.projectId, tx);
      await this.lock(context.auth.companyId, visibleItem.clientInvoiceId, tx);
      if(expectedReviewPin!==undefined)this.assertReviewPin(await this.visible(context.auth,visibleItem.clientInvoiceId,tx),expectedReviewPin);
      const item = await tx.clientInvoiceItem.findFirst({
        where: { id: itemId, clientInvoice: { companyId: context.auth.companyId } },
        include: { clientInvoice: true },
      });
      if (!item) throw this.notFound();
      this.assertDraft(item.clientInvoice.state);
      const merged = { description: input.description ?? item.description, amount: input.amount ?? item.amount };
      this.assertLine(merged);
      await tx.clientInvoiceItem.update({ where: { id: itemId }, data: {
        ...(input.description !== undefined ? { description: input.description.trim() } : {}),
        ...(input.amount !== undefined ? { amount: input.amount } : {}),
      }});
      await this.audit.record({ ...context, entityType: 'CLIENT_INVOICE', entityId: item.clientInvoiceId, action: 'UPDATE_LINE', newValues: { lineId: itemId } }, tx);
      return this.visible(context.auth, item.clientInvoiceId, tx);
    });
  }

  async deleteLine(context: AuditContext, itemId: string, expectedReviewPin?:string) {
    return this.prisma.$transaction(async (tx) => {
      const visibleItem = await tx.clientInvoiceItem.findFirst({ where: { id: itemId, clientInvoice: { companyId: context.auth.companyId } } });
      if (!visibleItem) throw this.notFound();
      await this.access.assertAccess(context.auth, visibleItem.projectId, tx);
      await this.lock(context.auth.companyId, visibleItem.clientInvoiceId, tx);
      if(expectedReviewPin!==undefined)this.assertReviewPin(await this.visible(context.auth,visibleItem.clientInvoiceId,tx),expectedReviewPin);
      const item = await tx.clientInvoiceItem.findFirst({
        where: { id: itemId, clientInvoice: { companyId: context.auth.companyId } },
        include: { clientInvoice: true },
      });
      if (!item) throw this.notFound();
      this.assertDraft(item.clientInvoice.state);
      await tx.clientInvoiceItem.delete({ where: { id: itemId } });
      await this.audit.record({ ...context, entityType: 'CLIENT_INVOICE', entityId: item.clientInvoiceId, action: 'DELETE_LINE', oldValues: { lineId: itemId, lineNo: item.lineNo } }, tx);
      return this.visible(context.auth, item.clientInvoiceId, tx);
    });
  }

  async submit(context: AuditContext, invoiceId: string, workflowCode: string, actionKey: string, expectedReviewPin?:string) {
    return this.prisma.$transaction(tx => this.submitInTransaction(tx, context, invoiceId, workflowCode, actionKey, expectedReviewPin),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  // Internal held lane only; not a controller action or a production flag.
  submitHeldXpBudget(context: AuditContext, invoiceId: string, workflowCode: string, actionKey: string, identity: string, expectedReviewPin?: string) {
    return withHeldXpBudgetSubmission(this.prisma, this.access, context.auth, identity, 'finance.client_invoice.submit',
      async ({tx, auth}) => [(await this.visible(auth, invoiceId, tx)).projectId],
      ({tx, auth}) => this.submitInTransaction(tx, {...context, auth}, invoiceId, workflowCode, actionKey, expectedReviewPin));
  }

  private async submitInTransaction(tx: Prisma.TransactionClient, context: AuditContext, invoiceId: string, workflowCode: string, actionKey: string, expectedReviewPin?: string) {
      await this.visible(context.auth, invoiceId, tx);
      await this.lock(context.auth.companyId, invoiceId, tx);
      if (await this.claimReplay(tx, context.auth, actionKey, 'CLIENT_INVOICE_SUBMIT', invoiceId, clientInvoiceReviewReplayPayload([workflowCode],expectedReviewPin))) return this.visible(context.auth, invoiceId, tx);
      if(expectedReviewPin!==undefined)this.assertReviewPin(await this.visible(context.auth,invoiceId,tx),expectedReviewPin);
      const current = await tx.clientInvoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { items: true } });
      this.assertDraft(current.state);
      if (!current.items.length) throw new UnprocessableEntityException({ code: 'CLIENT_INVOICE_LINES_REQUIRED', detail: 'A Client Invoice requires at least one line before submission.' });
      const total = current.items.reduce((sum, line) => sum.plus(line.amount), new Prisma.Decimal(0));
      if (!total.equals(current.totalAmount)) throw new ConflictException({ code: 'CLIENT_INVOICE_TOTAL_MISMATCH', detail: 'Client Invoice header total must equal retained line total.' });
      const instance = await this.approvals.start({ companyId: context.auth.companyId, workflowCode, entityType: 'CLIENT_INVOICE', entityId: invoiceId }, tx);
      await tx.clientInvoice.update({ where: { id: invoiceId }, data: { state: 'SUBMITTED', approvalInstanceId: instance.id, submittedByUserId: context.auth.userId, submittedAt: new Date() } });
      await this.audit.record({ ...context, entityType: 'CLIENT_INVOICE', entityId: invoiceId, action: 'SUBMIT', newValues: { workflowCode, approvalInstanceId: instance.id } }, tx);
      return this.visible(context.auth, invoiceId, tx);
  }

  async approve(context: AuditContext, invoiceId: string, actionKey: string, comment?: string, expectedReviewPin?:string) {
    return this.prisma.$transaction(async (tx) => {
      await this.visible(context.auth, invoiceId, tx);
      await this.lock(context.auth.companyId, invoiceId, tx);
      if (await this.claimReplay(tx, context.auth, actionKey, 'CLIENT_INVOICE_APPROVE', invoiceId, clientInvoiceReviewReplayPayload([comment ?? ''],expectedReviewPin))) return this.visible(context.auth, invoiceId, tx);
      if(expectedReviewPin!==undefined)this.assertReviewPin(await this.visible(context.auth,invoiceId,tx),expectedReviewPin);
      const current = await tx.clientInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
      this.assertSubmitted(current);
      await this.approvals.approve(current.approvalInstanceId!, context.auth, current.createdByUserId, comment, async (approvalTx) => {
        const decision = await this.retainedDecisionEvidence(
          approvalTx,
          current.approvalInstanceId!,
          context.auth.userId,
          'APPROVE',
        );
        await approvalTx.clientInvoice.update({
          where: { id: invoiceId },
          data: {
            state: 'APPROVED',
            approvedByUserId: decision.actionByUserId,
            approvedAt: decision.actionAt,
            decidedAt: decision.actionAt,
          },
        });
      }, tx);
      await this.audit.record({ ...context, entityType: 'CLIENT_INVOICE', entityId: invoiceId, action: 'APPROVE', newValues: { comment: comment ?? null } }, tx);
      return this.visible(context.auth, invoiceId, tx);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  async reject(context: AuditContext, invoiceId: string, actionKey: string, comment?: string, expectedReviewPin?:string) {
    return this.prisma.$transaction(async (tx) => {
      await this.visible(context.auth, invoiceId, tx);
      await this.lock(context.auth.companyId, invoiceId, tx);
      if (await this.claimReplay(tx, context.auth, actionKey, 'CLIENT_INVOICE_REJECT', invoiceId, clientInvoiceReviewReplayPayload([comment ?? ''],expectedReviewPin))) return this.visible(context.auth, invoiceId, tx);
      if(expectedReviewPin!==undefined)this.assertReviewPin(await this.visible(context.auth,invoiceId,tx),expectedReviewPin);
      const current = await tx.clientInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
      this.assertSubmitted(current);
      await this.approvals.reject(current.approvalInstanceId!, context.auth, current.createdByUserId, comment, tx);
      const decision = await this.retainedDecisionEvidence(
        tx,
        current.approvalInstanceId!,
        context.auth.userId,
        'REJECT',
      );
      await tx.clientInvoice.update({
        where: { id: invoiceId },
        data: {
          state: 'REJECTED',
          rejectedByUserId: decision.actionByUserId,
          rejectedAt: decision.actionAt,
          decidedAt: decision.actionAt,
          rejectionReason: decision.comment,
        },
      });
      await this.audit.record({ ...context, entityType: 'CLIENT_INVOICE', entityId: invoiceId, action: 'REJECT', newValues: { comment: comment ?? null } }, tx);
      return this.visible(context.auth, invoiceId, tx);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  private async retainedDecisionEvidence(
    tx: Prisma.TransactionClient,
    approvalInstanceId: string,
    actorUserId: string,
    action: 'APPROVE' | 'REJECT',
  ) {
    const instance = await tx.approvalInstance.findUniqueOrThrow({
      where: { id: approvalInstanceId },
      select: { approvalWorkflowId: true, currentStepNo: true },
    });
    const step = await tx.approvalStep.findFirstOrThrow({
      where: {
        approvalWorkflowId: instance.approvalWorkflowId,
        stepNo: instance.currentStepNo,
      },
      select: { id: true },
    });
    return tx.approvalAction.findFirstOrThrow({
      where: {
        approvalInstanceId,
        approvalStepId: step.id,
        action,
        actionByUserId: actorUserId,
      },
      orderBy: [{ actionAt: 'desc' }, { id: 'desc' }],
      select: { actionByUserId: true, actionAt: true, comment: true },
    });
  }

  private async visible(auth: AuthenticatedUserContext, id: string, db: Db) {
    const row = await db.clientInvoice.findFirst({
      where: { id, companyId: auth.companyId },
      include: {
        project: { select: { id: true, projectCode: true, projectName: true } },
        customer: { select: { id: true, customerCode: true, customerName: true } },
        createdBy: { select: { id: true, displayName: true } },
        submittedBy: { select: { id: true, displayName: true } },
        approvedBy: { select: { id: true, displayName: true } },
        rejectedBy: { select: { id: true, displayName: true } },
        items: { orderBy: { lineNo: 'asc' } },
        approvalInstance: {
          include: {
            workflow: { select: { workflowCode: true, workflowName: true } },
            actions: {
              // Client Invoice approval chronology is serialized by the database
              // decision-order sequence. actionAt is millisecond-normalized for
              // round-trips and may legitimately tie for adjacent approvals.
              orderBy: [
                { clientInvoiceDecisionOrder: 'asc' },
                { actionAt: 'asc' },
                { id: 'asc' },
              ],
              select: {
                id: true,
                approvalInstanceId: true,
                approvalStepId: true,
                action: true,
                actionByUserId: true,
                actionAt: true,
                comment: true,
                approvalStep: true,
                actionByUser: { select: { id: true, displayName: true } },
              },
            },
          },
        },
      },
    });
    if (!row) throw this.notFound();
    await this.access.assertAccess(auth, row.projectId, db);
    return {...row,reviewPin:clientInvoiceReviewPin(row)};
  }

  private assertReviewPin(row:{reviewPin:string},expected:string){
    if(row.reviewPin!==expected)throw new ConflictException({code:'CLIENT_INVOICE_REVIEW_STALE',detail:'Invoice content or approval changed. Refresh and review before acting.'});
  }

  private async lock(companyId: string, id: string, tx: Prisma.TransactionClient) {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "client_invoices" WHERE "id"=${id}::uuid AND "company_id"=${companyId}::uuid FOR UPDATE`);
  }

  private async claimReplay(tx: Prisma.TransactionClient, auth: AuthenticatedUserContext, key: string, actionType: string, entityId: string, payload: unknown[]) {
    const payloadHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const where = { companyId_userId_actionKey: { companyId: auth.companyId, userId: auth.userId, actionKey: key } } as const;
    const matches = (r: { actionType: string; entityType: string; entityId: string; payloadHash: string }) =>
      r.actionType === actionType && r.entityType === 'CLIENT_INVOICE' && r.entityId === entityId && r.payloadHash === payloadHash;
    const existing = await tx.financeActionReplay.findUnique({ where });
    if (existing) { if (!matches(existing)) this.replayConflict(); return true; }
    const inserted = await tx.financeActionReplay.createMany({ data: [{ companyId: auth.companyId, userId: auth.userId, actionKey: key, actionType, entityType: 'CLIENT_INVOICE', entityId, payloadHash }], skipDuplicates: true });
    if (inserted.count === 1) return false;
    const raced = await tx.financeActionReplay.findUnique({ where });
    if (!raced || !matches(raced)) this.replayConflict();
    return true;
  }

  private async assertScope(db: Db, companyId: string, projectId: string, customerId: string) {
    const [project, customer] = await Promise.all([
      db.project.findFirst({ where: { id: projectId, companyId, isActive: true }, select: { id: true } }),
      db.customer.findFirst({ where: { id: customerId, companyId, isActive: true }, select: { id: true } }),
    ]);
    if (!project || !customer) {
      throw new UnprocessableEntityException({
        code: 'CLIENT_INVOICE_SCOPE_INVALID',
        detail: 'Client Invoice requires an active same-Company Project and Customer.',
      });
    }
  }

  private payloadHash(projectId: string, input: ClientInvoiceDraftInput) {
    return createHash('sha256').update(JSON.stringify({
      projectId, customerId: input.customerId, invoiceDate: input.invoiceDate.toISOString().slice(0,10),
      dueDate: input.dueDate ? input.dueDate.toISOString().slice(0,10) : null,
      lines: input.lines.map(x => ({ description: x.description.trim(), amount: x.amount.toFixed(2) })),
    })).digest('hex');
  }
  private assertLine(line: ClientInvoiceLineInput) {
    if (!line.description.trim()) throw new UnprocessableEntityException({ code: 'CLIENT_INVOICE_DESCRIPTION_REQUIRED', detail: 'Client Invoice line description is required.' });
    if (!line.amount.isPositive()) throw new UnprocessableEntityException({ code: 'CLIENT_INVOICE_AMOUNT_INVALID', detail: 'Client Invoice line amount must be greater than zero.' });
  }
  private assertDates(invoice?: Date, due?: Date | null) {
    if (invoice && due && due.getTime() < invoice.getTime()) throw new UnprocessableEntityException({ code: 'CLIENT_INVOICE_DATE_INVALID', detail: 'Due date must not be earlier than invoice date.' });
  }
  private assertNumberPeriod(clientInvoiceNumber: string, invoiceDate: Date) {
    const yy = String(invoiceDate.getUTCFullYear()).slice(-2);
    const mm = String(invoiceDate.getUTCMonth() + 1).padStart(2, '0');
    if (!clientInvoiceNumber.startsWith(`CI${yy}${mm}-`)) {
      throw new ConflictException({
        code: 'CLIENT_INVOICE_NUMBER_PERIOD_MISMATCH',
        detail: 'Invoice date must remain within the month and year encoded in the immutable Client Invoice number.',
      });
    }
  }
  private assertDraft(state: string) {
    if (state !== 'DRAFT') throw new ConflictException({ code: 'CLIENT_INVOICE_NOT_DRAFT', detail: 'Only a Draft Client Invoice can be edited or submitted.' });
  }
  private assertSubmitted(row: { state: string; approvalInstanceId: string | null }) {
    if (row.state !== 'SUBMITTED' || !row.approvalInstanceId) throw new ConflictException({ code: 'CLIENT_INVOICE_NOT_SUBMITTED', detail: 'This Client Invoice is not awaiting an approval action.' });
  }
  private replayConflict(): never { throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED', detail: 'This action key is already paired with a different Finance action, record, or payload.' }); }
  private notFound() { return new NotFoundException({ code: 'CLIENT_INVOICE_NOT_FOUND', detail: 'Client Invoice was not found or is outside your authorized scope.' }); }
}
