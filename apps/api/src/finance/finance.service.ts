import { withHeldXpBudgetSubmission, withHeldXpBudgetSupplierRejection } from '../procurement/xp-budget-held-submission';
import { createHash } from 'node:crypto';

import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { NumberSequenceService } from '../administration/number-sequence.service';
import { ApprovalService } from '../approval/approval.service';
import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { invoiceExportReconciled, approvedAllocationScopeMatches } from './invoice-export-integrity';
import { supplierInvoiceReviewPin, supplierInvoiceReviewReplayPayload } from './supplier-invoice-review-pin';
import { approvedInvoicePaymentWhere } from './supplier-payment-evidence';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import { PrismaService } from '../prisma/prisma.service';
import { assertInvoiceNotHeld } from './supplier-invoice-hold-contract';
import { ProjectAccessService } from '../projects/project-access.service';

type AuditContext = {
  auth: AuthenticatedUserContext;
  correlationId?: string;
};

type FinanceDb = Prisma.TransactionClient | PrismaService;
const AP_EXPORT_ROW_LIMIT = 10_000;

function csvText(value: string): string {
  const safe = /^(?:[\t\r\n]|\s*[=+@-])/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export type SupplierInvoiceLineInput = {
  description: string;
  amount: Prisma.Decimal;
  purchaseOrderLineId?: string | null;
  goodsReceiptItemId?: string | null;
  wbsId?: string | null;
  costCodeId?: string | null;
};

export type SupplierInvoiceDraftInput = {
  supplierId: string;
  supplierReference: string;
  invoiceDate: Date;
  dueDate?: Date | null;
  createKey: string;
  lines: SupplierInvoiceLineInput[];
};

export type SupplierInvoiceDraftUpdate = {
  supplierReference?: string;
  invoiceDate?: Date;
  dueDate?: Date | null;
};

export type SupplierInvoiceLineUpdate = Partial<SupplierInvoiceLineInput>;

@Injectable()
export class FinanceService {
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
      where: {
        companyId: auth.companyId,
        entityType: 'SUPPLIER_INVOICE',
        isActive: true,
      },
      select: { id: true, workflowCode: true, workflowName: true },
      orderBy: [{ workflowName: 'asc' }, { workflowCode: 'asc' }],
    });
  }

  async options(auth: AuthenticatedUserContext, projectId: string) {
    await this.access.assertAccess(auth, projectId);
    return this.optionsForCurrency(auth, projectId);
  }

  async invoiceOptions(auth: AuthenticatedUserContext, invoiceId: string) {
    const invoice = await this.prisma.supplierInvoice.findFirst({
      where: { id: invoiceId, companyId: auth.companyId },
      select: { projectId: true, currencyCode: true },
    });
    if (!invoice) throw this.notFound();
    await this.access.assertAccess(auth, invoice.projectId);
    return this.optionsForCurrency(
      auth,
      invoice.projectId,
      invoice.currencyCode,
    );
  }

  private async optionsForCurrency(
    auth: AuthenticatedUserContext,
    projectId: string,
    retainedCurrencyCode?: string,
  ) {
    const company = await this.prisma.company.findUniqueOrThrow({
      where: { id: auth.companyId },
      select: { baseCurrencyCode: true },
    });
    const sourceCurrencyCode = retainedCurrencyCode ?? 'THB';
    const [suppliers, wbs, costCodes, poLines, grItems] =
      await Promise.all([
        this.prisma.supplier.findMany({
          where: { companyId: auth.companyId, isActive: true },
          select: { id: true, supplierCode: true, supplierName: true },
          orderBy: [{ supplierName: 'asc' }, { supplierCode: 'asc' }],
        }),
        this.prisma.wbsElement.findMany({
          where: { projectId, isActive: true },
          select: { id: true, wbsCode: true, wbsName: true },
          orderBy: { wbsCode: 'asc' },
        }),
        this.prisma.costCode.findMany({
          where: { companyId: auth.companyId, isActive: true },
          select: { id: true, costCode: true, costName: true },
          orderBy: { costCode: 'asc' },
        }),
        this.prisma.purchaseOrderLine.findMany({
          where: {
            quotationAward: { currencyCode: 'THB' },
            supplierQuotation: { currencyCode: 'THB' },
            purchaseOrder: {
              companyId: auth.companyId,
              projectId,
              scopeKind: 'SINGLE_PROJECT',
              currencyCode: sourceCurrencyCode,
              cancelledAt: null,
              nextRevision: null,
              approvalInstance: { approvalState: 'APPROVED' },
            },
          },
          select: {
            id: true,
            lineNo: true,
            description: true,
            amount: true,
            purchaseOrder: {
              select: {
                id: true,
                supplierId: true,
                poNumber: true,
                revisionNo: true,
              },
            },
          },
          orderBy: [{ purchaseOrder: { poNumber: 'asc' } }, { lineNo: 'asc' }],
        }),
        this.prisma.goodsReceiptItem.findMany({
          where: {
            goodsReceipt: {
              companyId: auth.companyId,
              projectId,
              purchaseOrder: { companyId: auth.companyId, projectId, scopeKind: 'SINGLE_PROJECT' },
              postedAt: { not: null },
              reversedAt: null,
            },
            purchaseOrderLine: {
              quotationAward: { currencyCode: 'THB' },
              supplierQuotation: { currencyCode: 'THB' },
              purchaseOrder: { companyId: auth.companyId, projectId, scopeKind: 'SINGLE_PROJECT', currencyCode: sourceCurrencyCode },
            },
          },
          select: {
            id: true,
            lineNo: true,
            description: true,
            purchaseOrderLineId: true,
            goodsReceipt: {
              select: {
                id: true,
                supplierId: true,
                receiptNumber: true,
              },
            },
          },
          orderBy: [
            { goodsReceipt: { receiptNumber: 'asc' } },
            { lineNo: 'asc' },
          ],
        }),
      ]);
    return {
      baseCurrencyCode: 'THB',
      companyCurrencyCode: company.baseCurrencyCode,
      monetaryActivityAllowed: company.baseCurrencyCode === 'THB' && sourceCurrencyCode === 'THB',
      suppliers,
      wbs,
      costCodes,
      purchaseOrderLines: poLines,
      goodsReceiptItems: grItems,
    };
  }

  async listInvoices(auth: AuthenticatedUserContext, projectId: string) {
    await this.access.assertAccess(auth, projectId);
    return this.prisma.supplierInvoice.findMany({
      where: { companyId: auth.companyId, projectId },
      include: {
        supplier: {
          select: { id: true, supplierCode: true, supplierName: true },
        },
        approvalInstance: { select: { approvalState: true } },
        _count: { select: { items: true } },
      },
      orderBy: [{ invoiceDate: 'desc' }, { supplierInvoiceNumber: 'desc' }],
    });
  }

  async getInvoice(auth: AuthenticatedUserContext, invoiceId: string) {
    return this.prisma.$transaction(async tx => {
      const invoice = await this.visibleInvoice(auth, invoiceId, tx);
      return { ...invoice, reviewPin: supplierInvoiceReviewPin(invoice) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async accountsPayable(auth: AuthenticatedUserContext, projectId: string) {
    // Scope, invoices and approved allocations must be observed in one snapshot.
    return this.prisma.$transaction(tx => this.readAccountsPayable(tx, auth, projectId),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private async readAccountsPayable(db: FinanceDb, auth: AuthenticatedUserContext, projectId: string, take?: number) {
    await this.access.assertAccess(auth, projectId, db);
    const rows = await db.supplierInvoice.findMany({
      where: { companyId: auth.companyId, projectId, state: 'APPROVED' },
      ...(take === undefined ? {} : { take }),
      select: {
        id: true,
        supplierInvoiceNumber: true,
        supplierReference: true,
        invoiceDate: true,
        dueDate: true,
        currencyCode: true,
        totalAmount: true,
        supplier: {
          select: { id: true, supplierCode: true, supplierName: true },
        },
        paymentAllocations: {
          where: approvedInvoicePaymentWhere,
          select: { id:true, supplierInvoiceId:true, allocatedAmount:true, payment:{select:{id:true,companyId:true,projectId:true,supplierId:true,currencyCode:true,paymentDirection:true,state:true,cancelledAt:true}} },
        },
      },
      orderBy: [
        { dueDate: 'asc' },
        { invoiceDate: 'asc' },
        { supplierInvoiceNumber: 'asc' },
        { id: 'asc' },
      ],
    });
    const balances = rows.map(({ paymentAllocations, ...row }) => {
      if(!approvedAllocationScopeMatches({id:row.id,companyId:auth.companyId,projectId,counterpartyId:row.supplier.id,currencyCode:row.currencyCode,direction:'OUTBOUND'},paymentAllocations.map(a=>({id:a.id,invoiceId:a.supplierInvoiceId,payment:{...a.payment,counterpartyId:a.payment.supplierId}})))){
        throw new UnprocessableEntityException({code:'AP_ALLOCATION_SCOPE_HOLD',detail:'Approved payment allocation scope is inconsistent; balance withheld.'});
      }
      const allocatedAmount = paymentAllocations.reduce(
        (sum, allocation) => sum.plus(allocation.allocatedAmount),
        new Prisma.Decimal(0),
      );
      return {
        ...row,
        allocatedAmount,
        outstandingAmount: row.totalAmount.minus(allocatedAmount),
        allocations: paymentAllocations,
      };
    });
    // Bounded export path only. Keep ordinary JSON reporting available for investigation.
    if (take !== undefined && !invoiceExportReconciled(balances)) {
      throw new UnprocessableEntityException({
        code: 'AP_EXPORT_INCONSISTENT',
        detail: 'Invoice amounts or approved allocations do not reconcile; export withheld.',
      });
    }
    return balances.map(({ allocations, ...row }) => row);
  }

  async exportAccountsPayable(context: AuditContext, projectId: string): Promise<Buffer> {
    return withXpAuthorityRead(this.prisma, context.auth, async ({ tx, auth }) => {
      if (!auth.permissions.includes('finance.ap.view')) {
        throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
      }
      const rows = await this.readAccountsPayable(tx, auth, projectId, AP_EXPORT_ROW_LIMIT + 1);
      if (rows.length > AP_EXPORT_ROW_LIMIT) {
        throw new UnprocessableEntityException({
          code: 'AP_EXPORT_LIMIT_EXCEEDED',
          detail: 'The Project has more payable rows than this export supports.',
        });
      }
      const lines = ['Invoice,Reference,Supplier code,Supplier,Invoice date,Due date,Currency,Invoice amount,Approved allocated amount,Outstanding amount'];
      for (const row of rows) {
        const labels = [row.supplierInvoiceNumber, row.supplierReference, row.supplier.supplierCode, row.supplier.supplierName,
          row.invoiceDate.toISOString().slice(0, 10), row.dueDate?.toISOString().slice(0, 10) ?? '', row.currencyCode];
        lines.push([...labels.map(csvText), row.totalAmount.toFixed(2), row.allocatedAmount.toFixed(2),
          row.outstandingAmount.toFixed(2)].join(','));
      }
      await this.audit.record({
        ...context, auth, entityType: 'PROJECT', entityId: projectId, action: 'EXPORT_ACCOUNTS_PAYABLE',
        newValues: { rowCount: rows.length, currencies: [...new Set(rows.map(row => row.currencyCode))].sort() },
      }, tx);
      return Buffer.from('\uFEFF' + lines.join('\r\n') + '\r\n', 'utf8');
    });
  }

  async invoicesForPurchaseOrderLine(
    auth: AuthenticatedUserContext,
    purchaseOrderLineId: string,
  ) {
    const source = await this.prisma.purchaseOrderLine.findFirst({
      where: {
        id: purchaseOrderLineId,
        purchaseOrder: { companyId: auth.companyId, scopeKind: 'SINGLE_PROJECT' },
      },
      select: {
        purchaseOrder: {
          select: { projectId: true },
        },
      },
    });
    if (!source?.purchaseOrder.projectId) throw this.sourceNotFound();
    await this.access.assertAccess(auth, source.purchaseOrder.projectId);
    return this.prisma.supplierInvoice.findMany({
      where: {
        companyId: auth.companyId,
        projectId: source.purchaseOrder.projectId,
        items: { some: { purchaseOrderLineId } },
      },
      include: {
        supplier: {
          select: { id: true, supplierCode: true, supplierName: true },
        },
        approvalInstance: { select: { approvalState: true } },
        _count: { select: { items: true } },
      },
      orderBy: [{ invoiceDate: 'desc' }, { supplierInvoiceNumber: 'desc' }],
    });
  }

  async invoicesForGoodsReceiptItem(
    auth: AuthenticatedUserContext,
    goodsReceiptItemId: string,
  ) {
    const source = await this.prisma.goodsReceiptItem.findFirst({
      where: {
        id: goodsReceiptItemId,
        goodsReceipt: { companyId: auth.companyId, purchaseOrder: { companyId: auth.companyId, scopeKind: 'SINGLE_PROJECT' } },
        purchaseOrderLine: { purchaseOrder: { companyId: auth.companyId, scopeKind: 'SINGLE_PROJECT' } },
      },
      select: {
        purchaseOrderLine: { select: { purchaseOrder: { select: { id: true, projectId: true } } } },
        goodsReceipt: {
          select: { projectId: true, purchaseOrderId: true },
        },
      },
    });
    if (!source || source.purchaseOrderLine.purchaseOrder.id !== source.goodsReceipt.purchaseOrderId || source.purchaseOrderLine.purchaseOrder.projectId !== source.goodsReceipt.projectId) throw this.sourceNotFound();
    await this.access.assertAccess(auth, source.goodsReceipt.projectId);
    return this.prisma.supplierInvoice.findMany({
      where: {
        companyId: auth.companyId,
        projectId: source.goodsReceipt.projectId,
        items: { some: { goodsReceiptItemId } },
      },
      include: {
        supplier: {
          select: { id: true, supplierCode: true, supplierName: true },
        },
        approvalInstance: { select: { approvalState: true } },
        _count: { select: { items: true } },
      },
      orderBy: [{ invoiceDate: 'desc' }, { supplierInvoiceNumber: 'desc' }],
    });
  }

  async createInvoice(
    context: AuditContext,
    projectId: string,
    input: SupplierInvoiceDraftInput,
  ) {
    await this.access.assertAccess(context.auth, projectId);
    if (input.lines.length === 0) {
      throw new UnprocessableEntityException({
        code: 'SUPPLIER_INVOICE_LINES_REQUIRED',
        detail: 'A Supplier Invoice requires at least one line.',
      });
    }
    this.assertDateOrder(input.invoiceDate, input.dueDate);
    const payloadHash = this.createPayloadHash(projectId, input);
    const existing = await this.prisma.supplierInvoice.findFirst({
      where: {
        companyId: context.auth.companyId,
        createdByUserId: context.auth.userId,
        createKey: input.createKey,
      },
    });
    if (existing) {
      if (existing.createPayloadHash !== payloadHash) this.throwReplayConflict();
      return this.visibleInvoice(context.auth, existing.id, this.prisma);
    }

    const [project, company] = await Promise.all([
      this.prisma.project.findFirst({
        where: {
          id: projectId,
          companyId: context.auth.companyId,
          isActive: true,
        },
        select: { id: true },
      }),
      this.prisma.company.findUnique({
        where: { id: context.auth.companyId },
        select: { baseCurrencyCode: true },
      }),
    ]);
    if (!project || !company) throw this.notFound();
    await this.assertActiveSupplier(
      this.prisma,
      context.auth.companyId,
      input.supplierId,
    );
    for (const line of input.lines) {
      await this.assertLineReferences(
        this.prisma,
        context.auth.companyId,
        projectId,
        input.supplierId,
        company.baseCurrencyCode,
        line,
      );
    }

    await this.ensureInvoiceSequence(context.auth.companyId);
    const invoiceNumber = await this.numbers.next(
      context.auth.companyId,
      'SUPPLIER_INVOICE',
      input.invoiceDate,
    );
    const total = input.lines.reduce(
      (sum, line) => sum.plus(line.amount),
      new Prisma.Decimal(0),
    );

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          await this.access.assertAccess(context.auth, projectId, tx);
          await this.assertActiveSupplier(
            tx,
            context.auth.companyId,
            input.supplierId,
          );
          for (const line of input.lines) {
            await this.assertLineReferences(
              tx,
              context.auth.companyId,
              projectId,
              input.supplierId,
              company.baseCurrencyCode,
              line,
            );
          }

          const raced = await tx.supplierInvoice.findFirst({
            where: {
              companyId: context.auth.companyId,
              createdByUserId: context.auth.userId,
              createKey: input.createKey,
            },
          });
          if (raced) {
            if (raced.createPayloadHash !== payloadHash) this.throwReplayConflict();
            return this.visibleInvoice(context.auth, raced.id, tx);
          }

          const header = await tx.supplierInvoice.create({
            data: {
              companyId: context.auth.companyId,
              projectId,
              supplierId: input.supplierId,
              supplierInvoiceNumber: invoiceNumber,
              supplierReference: input.supplierReference,
              invoiceDate: input.invoiceDate,
              ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
              currencyCode: company.baseCurrencyCode,
              totalAmount: 0,
              createKey: input.createKey,
              createPayloadHash: payloadHash,
              createdByUserId: context.auth.userId,
            },
          });

          await tx.supplierInvoiceItem.createMany({
            data: input.lines.map((line, index) => ({
              companyId: context.auth.companyId,
              projectId,
              supplierInvoiceId: header.id,
              lineNo: index + 1,
              description: line.description,
              amount: line.amount,
              ...(line.purchaseOrderLineId
                ? { purchaseOrderLineId: line.purchaseOrderLineId }
                : {}),
              ...(line.goodsReceiptItemId
                ? { goodsReceiptItemId: line.goodsReceiptItemId }
                : {}),
              ...(line.wbsId ? { wbsId: line.wbsId } : {}),
              ...(line.costCodeId ? { costCodeId: line.costCodeId } : {}),
            })),
          });

          const created = await this.visibleInvoice(
            context.auth,
            header.id,
            tx,
          );
          if (!created.totalAmount.equals(total)) {
            throw new ConflictException({
              code: 'SUPPLIER_INVOICE_TOTAL_MISMATCH',
              detail: 'Supplier Invoice header total must equal retained line total.',
            });
          }

          await this.audit.record(
            {
              ...context,
              entityType: 'SUPPLIER_INVOICE',
              entityId: created.id,
              action: 'CREATE_DRAFT',
              newValues: {
                supplierInvoiceNumber: created.supplierInvoiceNumber,
                supplierReference: created.supplierReference,
                projectId,
                supplierId: input.supplierId,
                totalAmount: created.totalAmount.toFixed(2),
                currencyCode: created.currencyCode,
              },
            },
            tx,
          );
          return created;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const replay = await this.prisma.supplierInvoice.findFirst({
          where: {
            companyId: context.auth.companyId,
            createdByUserId: context.auth.userId,
            createKey: input.createKey,
          },
        });
        if (replay) {
          if (replay.createPayloadHash !== payloadHash) this.throwReplayConflict();
          return this.visibleInvoice(context.auth, replay.id, this.prisma);
        }
        throw new ConflictException({
          code: 'SUPPLIER_REFERENCE_DUPLICATE',
          detail:
            'Supplier reference must be unique for this Supplier within the Company.',
        });
      }
      throw error;
    }
  }

  async updateInvoice(
    context: AuditContext,
    invoiceId: string,
    input: SupplierInvoiceDraftUpdate,
    expectedReviewPin?: string,
  ) {
    this.assertDateOrder(input.invoiceDate, input.dueDate);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.visibleInvoice(context.auth, invoiceId, tx);
        await this.lockInvoice(context.auth.companyId, invoiceId, tx);
        const current = await tx.supplierInvoice.findFirst({
          where: { id: invoiceId, companyId: context.auth.companyId },
        });
        if (!current) throw this.notFound();
        this.assertDraft(current.state);
        if(expectedReviewPin!==undefined)this.assertReviewPin(await this.visibleInvoice(context.auth,invoiceId,tx),expectedReviewPin);
        const invoiceDate = input.invoiceDate ?? current.invoiceDate;
        const dueDate =
          input.dueDate === undefined ? current.dueDate : input.dueDate;
        this.assertDateOrder(invoiceDate, dueDate);
        const updated = await tx.supplierInvoice.update({
          where: { id: invoiceId },
          data: {
            ...(input.supplierReference !== undefined
              ? { supplierReference: input.supplierReference }
              : {}),
            ...(input.invoiceDate !== undefined
              ? { invoiceDate: input.invoiceDate }
              : {}),
            ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
          },
          include: this.invoiceInclude(),
        });
        await this.audit.record(
          {
            ...context,
            entityType: 'SUPPLIER_INVOICE',
            entityId: invoiceId,
            action: 'UPDATE_DRAFT',
            oldValues: {
              supplierReference: current.supplierReference,
              invoiceDate: current.invoiceDate,
              dueDate: current.dueDate,
            },
            newValues: {
              supplierReference: updated.supplierReference,
              invoiceDate: updated.invoiceDate,
              dueDate: updated.dueDate,
            },
          },
          tx,
        );
        return updated;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'SUPPLIER_REFERENCE_DUPLICATE',
          detail:
            'Supplier reference must be unique for this Supplier within the Company.',
        });
      }
      throw error;
    }
  }

  async addLine(
    context: AuditContext,
    invoiceId: string,
    input: SupplierInvoiceLineInput,
    expectedReviewPin?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.visibleInvoice(context.auth, invoiceId, tx);
      await this.lockInvoice(context.auth.companyId, invoiceId, tx);
      const invoice = await this.visibleInvoice(context.auth, invoiceId, tx);
      this.assertDraft(invoice.state);
      this.assertReviewPin(invoice,expectedReviewPin);
      await this.assertLineReferences(
        tx,
        invoice.companyId,
        invoice.projectId,
        invoice.supplierId,
        invoice.currencyCode,
        input,
      );
      const max = await tx.supplierInvoiceItem.aggregate({
        where: { supplierInvoiceId: invoiceId },
        _max: { lineNo: true },
      });
      const created = await tx.supplierInvoiceItem.create({
        data: {
          companyId: invoice.companyId,
          projectId: invoice.projectId,
          supplierInvoiceId: invoiceId,
          lineNo: (max._max.lineNo ?? 0) + 1,
          description: input.description,
          amount: input.amount,
          ...(input.purchaseOrderLineId
            ? { purchaseOrderLineId: input.purchaseOrderLineId }
            : {}),
          ...(input.goodsReceiptItemId
            ? { goodsReceiptItemId: input.goodsReceiptItemId }
            : {}),
          ...(input.wbsId ? { wbsId: input.wbsId } : {}),
          ...(input.costCodeId ? { costCodeId: input.costCodeId } : {}),
        },
      });
      await this.audit.record(
        {
          ...context,
          entityType: 'SUPPLIER_INVOICE',
          entityId: invoiceId,
          action: 'ADD_LINE',
          newValues: { lineId: created.id, lineNo: created.lineNo },
        },
        tx,
      );
      return this.visibleInvoice(context.auth, invoiceId, tx);
    });
  }

  async updateLine(
    context: AuditContext,
    itemId: string,
    input: SupplierInvoiceLineUpdate,
    expectedReviewPin?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const visibleItem = await tx.supplierInvoiceItem.findFirst({
        where: {
          id: itemId,
          supplierInvoice: { companyId: context.auth.companyId },
        },
      });
      if (!visibleItem) throw this.lineNotFound();
      await this.access.assertAccess(context.auth, visibleItem.projectId, tx);
      await this.lockInvoice(context.auth.companyId, visibleItem.supplierInvoiceId, tx);
      // Never merge omitted fields or decide Draft eligibility from the pre-lock read.
      const item = await tx.supplierInvoiceItem.findFirst({
        where: {
          id: itemId,
          supplierInvoiceId: visibleItem.supplierInvoiceId,
          supplierInvoice: { companyId: context.auth.companyId },
        },
        include: { supplierInvoice: true },
      });
      if (!item) throw this.lineNotFound();
      await this.access.assertAccess(context.auth, item.projectId, tx);
      const invoice = item.supplierInvoice;
      this.assertDraft(invoice.state);
      if(expectedReviewPin!==undefined)this.assertReviewPin(await this.visibleInvoice(context.auth,invoice.id,tx),expectedReviewPin);
      const merged: SupplierInvoiceLineInput = {
        description: input.description ?? item.description,
        amount: input.amount ?? item.amount,
        purchaseOrderLineId:
          input.purchaseOrderLineId === undefined
            ? item.purchaseOrderLineId
            : input.purchaseOrderLineId,
        goodsReceiptItemId:
          input.goodsReceiptItemId === undefined
            ? item.goodsReceiptItemId
            : input.goodsReceiptItemId,
        wbsId: input.wbsId === undefined ? item.wbsId : input.wbsId,
        costCodeId:
          input.costCodeId === undefined ? item.costCodeId : input.costCodeId,
      };
      await this.assertLineReferences(
        tx,
        invoice.companyId,
        invoice.projectId,
        invoice.supplierId,
        invoice.currencyCode,
        merged,
      );
      await tx.supplierInvoiceItem.update({
        where: { id: itemId },
        data: {
          ...(input.description !== undefined
            ? { description: input.description }
            : {}),
          ...(input.amount !== undefined ? { amount: input.amount } : {}),
          ...(input.purchaseOrderLineId !== undefined
            ? { purchaseOrderLineId: input.purchaseOrderLineId }
            : {}),
          ...(input.goodsReceiptItemId !== undefined
            ? { goodsReceiptItemId: input.goodsReceiptItemId }
            : {}),
          ...(input.wbsId !== undefined ? { wbsId: input.wbsId } : {}),
          ...(input.costCodeId !== undefined
            ? { costCodeId: input.costCodeId }
            : {}),
        },
      });
      await this.audit.record(
        {
          ...context,
          entityType: 'SUPPLIER_INVOICE',
          entityId: invoice.id,
          action: 'UPDATE_LINE',
          oldValues: { lineId: item.id, amount: item.amount.toFixed(2) },
          newValues: {
            lineId: item.id,
            amount: merged.amount.toFixed(2),
          },
        },
        tx,
      );
      return this.visibleInvoice(context.auth, invoice.id, tx);
    });
  }

  async deleteLine(
    context: AuditContext,
    itemId: string,
    expectedReviewPin?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const visibleItem = await tx.supplierInvoiceItem.findFirst({
        where: {
          id: itemId,
          supplierInvoice: { companyId: context.auth.companyId },
        },
      });
      if (!visibleItem) throw this.lineNotFound();
      await this.access.assertAccess(context.auth, visibleItem.projectId, tx);
      await this.lockInvoice(context.auth.companyId, visibleItem.supplierInvoiceId, tx);
      // Never merge omitted fields or decide Draft eligibility from the pre-lock read.
      const item = await tx.supplierInvoiceItem.findFirst({
        where: {
          id: itemId,
          supplierInvoiceId: visibleItem.supplierInvoiceId,
          supplierInvoice: { companyId: context.auth.companyId },
        },
        include: { supplierInvoice: true },
      });
      if (!item) throw this.lineNotFound();
      await this.access.assertAccess(context.auth, item.projectId, tx);
      this.assertDraft(item.supplierInvoice.state);
      if(expectedReviewPin!==undefined)this.assertReviewPin(await this.visibleInvoice(context.auth,item.supplierInvoiceId,tx),expectedReviewPin);
      await tx.supplierInvoiceItem.delete({ where: { id: itemId } });
      await this.audit.record(
        {
          ...context,
          entityType: 'SUPPLIER_INVOICE',
          entityId: item.supplierInvoiceId,
          action: 'DELETE_LINE',
          oldValues: { lineId: item.id, lineNo: item.lineNo },
        },
        tx,
      );
      return this.visibleInvoice(
        context.auth,
        item.supplierInvoiceId,
        tx,
      );
    });
  }

  async submit(
    context: AuditContext,
    invoiceId: string,
    workflowCode: string,
    actionKey: string,
    expectedReviewPin?: string,
  ) {
    return this.prisma.$transaction(tx => this.submitInTransaction(tx, context, invoiceId, workflowCode, actionKey, expectedReviewPin),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  // Held, non-routed Supplier Invoice submission; same transaction and
  // canonical approval command as the existing API. No approval or posting.
  submitHeldXpBudget(context: AuditContext, invoiceId: string, workflowCode: string, actionKey: string, identity: string, expectedReviewPin?: string) {
    return withHeldXpBudgetSubmission(this.prisma, this.access, context.auth, identity, 'finance.supplier_invoice.submit',
      async ({tx, auth}) => {
        const invoice = await this.visibleInvoice(auth, invoiceId, tx);
        return [invoice.projectId];
      },
      ({tx, auth}) => this.submitInTransaction(tx, {...context, auth}, invoiceId, workflowCode, actionKey, expectedReviewPin));
  }

  private async submitInTransaction(tx: Prisma.TransactionClient, context: AuditContext, invoiceId: string, workflowCode: string, actionKey: string, expectedReviewPin?: string) {
        await this.visibleInvoice(context.auth, invoiceId, tx);
        await this.lockInvoice(context.auth.companyId, invoiceId, tx);
        const current = await this.visibleInvoice(context.auth, invoiceId, tx);
        if (
          await this.claimReplay(
            tx,
            context.auth,
            actionKey,
            'SUPPLIER_INVOICE_SUBMIT',
            invoiceId,
            supplierInvoiceReviewReplayPayload([workflowCode], expectedReviewPin),
          )
        ) {
          return this.workflowReceipt(context.auth, invoiceId, tx);
        }
        if (expectedReviewPin !== undefined && supplierInvoiceReviewPin(current) !== expectedReviewPin) {
          throw new ConflictException({ code: 'SUPPLIER_INVOICE_REVIEW_STALE', detail: 'Refresh and review the current invoice before acting.' });
        }
        this.assertDraft(current.state);
        await assertInvoiceNotHeld(tx, context.auth.companyId, invoiceId);
        if (current.items.length === 0) {
          throw new UnprocessableEntityException({
            code: 'SUPPLIER_INVOICE_LINES_REQUIRED',
            detail: 'A Supplier Invoice requires at least one line before submission.',
          });
        }
        const total = current.items.reduce(
          (sum, line) => sum.plus(line.amount),
          new Prisma.Decimal(0),
        );
        if (!total.equals(current.totalAmount)) {
          throw new ConflictException({
            code: 'SUPPLIER_INVOICE_TOTAL_MISMATCH',
            detail: 'Supplier Invoice header total must equal retained line total.',
          });
        }
        for (const line of current.items) {
          await this.assertLineReferences(
            tx,
            current.companyId,
            current.projectId,
            current.supplierId,
            current.currencyCode,
            line,
          );
        }
        const instance = await this.approvals.start(
          {
            companyId: context.auth.companyId,
            workflowCode,
            entityType: 'SUPPLIER_INVOICE',
            entityId: invoiceId,
          },
          tx,
        );
        const submittedAt = new Date();
        await tx.supplierInvoice.update({
          where: { id: invoiceId },
          data: {
            state: 'SUBMITTED',
            approvalInstanceId: instance.id,
            submittedByUserId: context.auth.userId,
            submittedAt,
          },
        });
        await this.audit.record(
          {
            ...context,
            entityType: 'SUPPLIER_INVOICE',
            entityId: invoiceId,
            action: 'SUBMIT',
            newValues: {
              workflowCode,
              approvalInstanceId: instance.id,
              totalAmount: current.totalAmount.toFixed(2),
            },
          },
          tx,
        );
        return this.workflowReceipt(context.auth, invoiceId, tx);
  }

  async approve(
    context: AuditContext,
    invoiceId: string,
    actionKey: string,
    comment?: string,
    expectedReviewPin?: string,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        await this.visibleInvoice(context.auth, invoiceId, tx);
        await this.lockInvoice(context.auth.companyId, invoiceId, tx);
        const current = await this.visibleInvoice(context.auth, invoiceId, tx);
        if (
          await this.claimReplay(
            tx,
            context.auth,
            actionKey,
            'SUPPLIER_INVOICE_APPROVE',
            invoiceId,
            supplierInvoiceReviewReplayPayload([comment ?? ''], expectedReviewPin),
          )
        ) {
          return this.workflowReceipt(context.auth, invoiceId, tx);
        }
        if (expectedReviewPin !== undefined && supplierInvoiceReviewPin(current) !== expectedReviewPin) {
          throw new ConflictException({ code: 'SUPPLIER_INVOICE_REVIEW_STALE', detail: 'Refresh and review the current invoice before acting.' });
        }
        this.assertSubmitted(current);
        await assertInvoiceNotHeld(tx, context.auth.companyId, invoiceId);
        await this.lockInvoiceSources(tx, current);
        await this.revalidateInvoiceSources(tx, current);
        await this.approvals.approve(
          current.approvalInstanceId!,
          context.auth,
          current.createdByUserId,
          comment,
          async (approvalTx) => {
            const decision = await this.retainedDecisionEvidence(
              approvalTx, current.approvalInstanceId!, context.auth.userId, 'APPROVE',
            );
            await approvalTx.supplierInvoice.update({
              where: { id: invoiceId },
              data: {
                state: 'APPROVED',
                approvedByUserId: decision.actionByUserId,
                approvedAt: decision.actionAt,
                decidedAt: decision.actionAt,
              },
            });
          },
          tx,
        );
        await this.audit.record(
          {
            ...context,
            entityType: 'SUPPLIER_INVOICE',
            entityId: invoiceId,
            action: 'APPROVE',
            newValues: { comment: comment ?? null },
          },
          tx,
        );
        return this.workflowReceipt(context.auth, invoiceId, tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async reject(
    context: AuditContext,
    invoiceId: string,
    actionKey: string,
    comment?: string,
    expectedReviewPin?: string,
  ) {
    return this.prisma.$transaction(
      tx => this.rejectInTransaction(tx, context, invoiceId, actionKey, comment, expectedReviewPin),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  // A single reviewed, submitted source. Already terminal retries fail before
  // opening any new budget version/scope. The retained public replay contract
  // above is unchanged; no routed permission or operational effect is added.
  rejectHeldXpBudget(context:AuditContext,invoiceId:string,actionKey:string,identity:string,expectedReviewPin:string,comment?:string) {
    return withHeldXpBudgetSupplierRejection(this.prisma,this.access,context.auth,identity,
      async ({tx,auth})=>{
        const current=await this.visibleInvoice(auth,invoiceId,tx);
        this.assertSubmitted(current);
        if(!/^[a-f0-9]{64}$/.test(expectedReviewPin)||supplierInvoiceReviewPin(current)!==expectedReviewPin)
          throw new ConflictException({code:'SUPPLIER_INVOICE_REVIEW_STALE'});
        return [current.projectId];
      },
      async ({tx,auth})=>{
        const result=await this.rejectInTransaction(tx,{...context,auth},invoiceId,actionKey,comment,expectedReviewPin);
        if(result.state!=='REJECTED'||result.approvalInstance?.approvalState!=='REJECTED')
          throw new ConflictException({code:'XP_BUDGET_REJECTION_OUTCOME_HOLD'});
        return result;
      });
  }

  private async rejectInTransaction(tx:Prisma.TransactionClient,context:AuditContext,invoiceId:string,actionKey:string,comment?:string,expectedReviewPin?:string) {
        await this.visibleInvoice(context.auth, invoiceId, tx);
        await this.lockInvoice(context.auth.companyId, invoiceId, tx);
        const current = await this.visibleInvoice(context.auth, invoiceId, tx);
        if (
          await this.claimReplay(
            tx,
            context.auth,
            actionKey,
            'SUPPLIER_INVOICE_REJECT',
            invoiceId,
            supplierInvoiceReviewReplayPayload([comment ?? ''], expectedReviewPin),
          )
        ) {
          return this.workflowReceipt(context.auth, invoiceId, tx);
        }
        if (expectedReviewPin !== undefined && supplierInvoiceReviewPin(current) !== expectedReviewPin) {
          throw new ConflictException({ code: 'SUPPLIER_INVOICE_REVIEW_STALE', detail: 'Refresh and review the current invoice before acting.' });
        }
        this.assertSubmitted(current);
        await this.approvals.reject(
          current.approvalInstanceId!,
          context.auth,
          current.createdByUserId,
          comment,
          tx,
        );
        const decision = await this.retainedDecisionEvidence(
          tx, current.approvalInstanceId!, context.auth.userId, 'REJECT',
        );
        await tx.supplierInvoice.update({
          where: { id: invoiceId },
          data: {
            state: 'REJECTED',
            rejectedByUserId: decision.actionByUserId,
            rejectedAt: decision.actionAt,
            decidedAt: decision.actionAt,
            rejectionReason: decision.comment,
          },
        });
        await this.audit.record(
          {
            ...context,
            entityType: 'SUPPLIER_INVOICE',
            entityId: invoiceId,
            action: 'REJECT',
            newValues: { comment: comment ?? null },
          },
          tx,
        );
        return this.workflowReceipt(context.auth, invoiceId, tx);
  }

  // Workflow replay and fresh success must return the same exact current review
  // receipt as a scoped GET, without a second transaction or widened access.
  private async workflowReceipt(auth: AuthenticatedUserContext, invoiceId: string, tx: FinanceDb) {
    const invoice = await this.visibleInvoice(auth, invoiceId, tx);
    return { ...invoice, reviewPin: supplierInvoiceReviewPin(invoice) };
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

  private async lockInvoiceSources(
    tx: Prisma.TransactionClient,
    invoice: Prisma.SupplierInvoiceGetPayload<{ include: { items: true } }>,
  ) {
    const keys = new Set<string>();
    for (const line of invoice.items) {
      if (line.purchaseOrderLineId) {
        keys.add('finance-source:po-line:' + line.purchaseOrderLineId);
      }
      if (line.goodsReceiptItemId) {
        keys.add('finance-source:gr-item:' + line.goodsReceiptItemId);
      }
    }
    for (const key of [...keys].sort()) {
      await tx.$executeRawUnsafe(
        'SELECT pg_advisory_xact_lock(hashtext($1))',
        key,
      );
    }
  }

  private async revalidateInvoiceSources(
    tx: Prisma.TransactionClient,
    invoice: Prisma.SupplierInvoiceGetPayload<{ include: { items: true } }>,
  ) {
    // Final approval runs in the same transaction that holds the
    // Supplier Invoice row and ordered source advisory locks. Re-read every mutable source reference here so
    // a Draft submitted against valid sources cannot be approved after those
    // sources have become invalid.
    for (const line of invoice.items) {
      await this.assertLineReferences(
        tx,
        invoice.companyId,
        invoice.projectId,
        invoice.supplierId,
        invoice.currencyCode,
        line,
      );
    }
  }

  private async assertLineReferences(
    db: FinanceDb,
    companyId: string,
    projectId: string,
    supplierId: string,
    invoiceCurrencyCode: string,
    line: SupplierInvoiceLineInput,
  ) {
    if (!line.description.trim()) {
      throw new UnprocessableEntityException({
        code: 'SUPPLIER_INVOICE_DESCRIPTION_REQUIRED',
        detail: 'Supplier Invoice line description is required.',
      });
    }
    if (!line.amount.isPositive()) {
      throw new UnprocessableEntityException({
        code: 'SUPPLIER_INVOICE_AMOUNT_INVALID',
        detail: 'Supplier Invoice line amount must be greater than zero.',
      });
    }
    if (line.wbsId) {
      const wbs = await db.wbsElement.findFirst({
        where: { id: line.wbsId, projectId, isActive: true },
        select: { id: true },
      });
      if (!wbs) throw this.scopeError('WBS must belong to the Supplier Invoice Project.');
    }
    if (line.costCodeId) {
      const costCode = await db.costCode.findFirst({
        where: { id: line.costCodeId, companyId, isActive: true },
        select: { id: true },
      });
      if (!costCode) throw this.scopeError('Cost Code must belong to the Supplier Invoice Company.');
    }
    let poLineId: string | null = null;
    if (line.purchaseOrderLineId) {
      const poLine = await db.purchaseOrderLine.findFirst({
        where: { id: line.purchaseOrderLineId },
        select: {
          id: true,
          purchaseOrder: {
            select: {
              companyId: true,
              projectId: true,
              scopeKind: true,
              supplierId: true,
              currencyCode: true,
              cancelledAt: true,
              nextRevision: { select: { id: true } },
              approvalInstance: { select: { approvalState: true } },
            },
          },
        },
      });
      if (
        !poLine ||
        poLine.purchaseOrder.scopeKind !== 'SINGLE_PROJECT' ||
        poLine.purchaseOrder.companyId !== companyId ||
        poLine.purchaseOrder.projectId !== projectId ||
        poLine.purchaseOrder.supplierId !== supplierId ||
        poLine.purchaseOrder.cancelledAt ||
        poLine.purchaseOrder.nextRevision ||
        poLine.purchaseOrder.approvalInstance?.approvalState !== 'APPROVED'
      ) {
        throw this.scopeError(
          'PO source must be a current approved PO line for the same Company, Supplier and Project.',
        );
      }
      if (
        !poLine.purchaseOrder.currencyCode ||
        poLine.purchaseOrder.currencyCode !== invoiceCurrencyCode
      ) {
        throw new UnprocessableEntityException({
          code: 'SUPPLIER_INVOICE_SOURCE_CURRENCY_MISMATCH',
          detail: 'PO source currency must be known and match the Supplier Invoice currency.',
        });
      }
      poLineId = poLine.id;
    }
    if (line.goodsReceiptItemId) {
      const grItem = await db.goodsReceiptItem.findFirst({
        where: { id: line.goodsReceiptItemId },
        select: {
          purchaseOrderLineId: true,
          purchaseOrderLine: {
            select: { purchaseOrder: { select: { id: true, scopeKind: true, companyId: true, projectId: true, supplierId: true, currencyCode: true } } },
          },
          goodsReceipt: {
            select: {
              companyId: true,
              projectId: true,
              purchaseOrderId: true,
              supplierId: true,
              postedAt: true,
              reversedAt: true,
            },
          },
        },
      });
      if (
        !grItem ||
        grItem.goodsReceipt.purchaseOrderId !== grItem.purchaseOrderLine.purchaseOrder.id ||
        grItem.purchaseOrderLine.purchaseOrder.scopeKind !== 'SINGLE_PROJECT' ||
        grItem.purchaseOrderLine.purchaseOrder.companyId !== companyId ||
        grItem.purchaseOrderLine.purchaseOrder.projectId !== projectId ||
        grItem.purchaseOrderLine.purchaseOrder.supplierId !== supplierId ||
        grItem.goodsReceipt.companyId !== companyId ||
        grItem.goodsReceipt.projectId !== projectId ||
        grItem.goodsReceipt.supplierId !== supplierId ||
        !grItem.goodsReceipt.postedAt ||
        grItem.goodsReceipt.reversedAt
      ) {
        throw this.scopeError(
          'Goods Receipt source must be a posted, non-reversed item for the same Company, Supplier and Project.',
        );
      }
      if (
        !grItem.purchaseOrderLine.purchaseOrder.currencyCode ||
        grItem.purchaseOrderLine.purchaseOrder.currencyCode !== invoiceCurrencyCode
      ) {
        throw new UnprocessableEntityException({
          code: 'SUPPLIER_INVOICE_SOURCE_CURRENCY_MISMATCH',
          detail: 'Goods Receipt PO source currency must be known and match the Supplier Invoice currency.',
        });
      }
      if (poLineId && grItem.purchaseOrderLineId !== poLineId) {
        throw this.scopeError(
          'PO and Goods Receipt references must preserve the same source-line lineage.',
        );
      }
    }
  }

  private async assertActiveSupplier(
    db: FinanceDb,
    companyId: string,
    supplierId: string,
  ) {
    const supplier = await db.supplier.findFirst({
      where: { id: supplierId, companyId, isActive: true },
      select: { id: true },
    });
    if (!supplier) {
      throw this.scopeError(
        'Supplier must be active and belong to the Supplier Invoice Company.',
      );
    }
  }

  private async visibleInvoice(
    auth: AuthenticatedUserContext,
    invoiceId: string,
    db: FinanceDb,
  ) {
    const invoice = await db.supplierInvoice.findFirst({
      where: { id: invoiceId, companyId: auth.companyId },
      include: this.invoiceInclude(),
    });
    if (!invoice) throw this.notFound();
    await this.access.assertAccess(auth, invoice.projectId, db);
    return invoice;
  }

  private invoiceInclude() {
    return {
      project: {
        select: { id: true, projectCode: true, projectName: true },
      },
      supplier: {
        select: { id: true, supplierCode: true, supplierName: true },
      },
      createdBy: { select: { id: true, displayName: true } },
      submittedBy: { select: { id: true, displayName: true } },
      approvedBy: { select: { id: true, displayName: true } },
      rejectedBy: { select: { id: true, displayName: true } },
      items: {
        orderBy: { lineNo: 'asc' as const },
        include: {
          wbs: { select: { id: true, wbsCode: true, wbsName: true } },
          costCode: { select: { id: true, costCode: true, costName: true } },
          purchaseOrderLine: {
            select: {
              id: true,
              lineNo: true,
              description: true,
              purchaseOrder: {
                select: { id: true, poNumber: true, revisionNo: true },
              },
            },
          },
          goodsReceiptItem: {
            select: {
              id: true,
              lineNo: true,
              description: true,
              goodsReceipt: {
                select: { id: true, receiptNumber: true },
              },
            },
          },
        },
      },
      approvalInstance: {
        include: {
          workflow: {
            select: { id: true, workflowCode: true, workflowName: true },
          },
          actions: {
            orderBy: { actionAt: 'asc' as const },
            include: {
              approvalStep: { select: { stepNo: true, stepName: true } },
              actionByUser: { select: { id: true, displayName: true } },
            },
          },
        },
      },
    } satisfies Prisma.SupplierInvoiceInclude;
  }

  private async lockInvoice(
    companyId: string,
    invoiceId: string,
    tx: Prisma.TransactionClient,
  ) {
    await tx.$queryRaw(Prisma.sql`
      SELECT "id" FROM "supplier_invoices"
      WHERE "id" = ${invoiceId}::uuid
        AND "company_id" = ${companyId}::uuid
      FOR UPDATE
    `);
  }

  private async ensureInvoiceSequence(companyId: string) {
    await this.prisma.$transaction((tx) => tx.numberSequence.createMany({
      data: [{
        companyId,
        entityType: 'SUPPLIER_INVOICE',
        sequenceCode: 'SUPPLIER_INVOICE',
        formatTemplate: 'SIYYMM-###',
        resetRule: 'MONTHLY',
        nextValue: 1,
      }],
      skipDuplicates: true,
    }));
  }

  private async claimReplay(
    tx: Prisma.TransactionClient,
    auth: AuthenticatedUserContext,
    actionKey: string,
    actionType: string,
    entityId: string,
    payload: unknown[],
  ) {
    const payloadHash = createHash('sha256')
      .update(JSON.stringify(payload))
      .digest('hex');
    const key = {
      companyId_userId_actionKey: {
        companyId: auth.companyId,
        userId: auth.userId,
        actionKey,
      },
    } as const;
    const matches = (row: {
      actionType: string;
      entityType: string;
      entityId: string;
      payloadHash: string;
    }) =>
      row.actionType === actionType &&
      row.entityType === 'SUPPLIER_INVOICE' &&
      row.entityId === entityId &&
      row.payloadHash === payloadHash;

    const existing = await tx.financeActionReplay.findUnique({ where: key });
    if (existing) {
      if (!matches(existing)) this.throwReplayConflict();
      return true;
    }
    const inserted = await tx.financeActionReplay.createMany({
      data: [{
        companyId: auth.companyId,
        userId: auth.userId,
        actionKey,
        actionType,
        entityType: 'SUPPLIER_INVOICE',
        entityId,
        payloadHash,
      }],
      skipDuplicates: true,
    });
    if (inserted.count === 1) return false;
    const raced = await tx.financeActionReplay.findUnique({ where: key });
    if (!raced || !matches(raced)) this.throwReplayConflict();
    return true;
  }

  private createPayloadHash(
    projectId: string,
    input: SupplierInvoiceDraftInput,
  ) {
    return createHash('sha256')
      .update(
        JSON.stringify({
          projectId,
          supplierId: input.supplierId,
          supplierReference: input.supplierReference,
          invoiceDate: input.invoiceDate.toISOString().slice(0, 10),
          dueDate: input.dueDate
            ? input.dueDate.toISOString().slice(0, 10)
            : null,
          lines: input.lines.map((line) => ({
            description: line.description,
            amount: line.amount.toFixed(2),
            purchaseOrderLineId: line.purchaseOrderLineId ?? null,
            goodsReceiptItemId: line.goodsReceiptItemId ?? null,
            wbsId: line.wbsId ?? null,
            costCodeId: line.costCodeId ?? null,
          })),
        }),
      )
      .digest('hex');
  }

  private assertDateOrder(invoiceDate?: Date, dueDate?: Date | null) {
    if (invoiceDate && dueDate && dueDate.getTime() < invoiceDate.getTime()) {
      throw new UnprocessableEntityException({
        code: 'SUPPLIER_INVOICE_DATE_INVALID',
        detail: 'Due date must not be earlier than invoice date.',
      });
    }
  }

  private assertReviewPin(invoice:Parameters<typeof supplierInvoiceReviewPin>[0],expectedReviewPin?:string) {
    if(expectedReviewPin!==undefined&&supplierInvoiceReviewPin(invoice)!==expectedReviewPin)throw new ConflictException({code:'SUPPLIER_INVOICE_REVIEW_STALE',detail:'Refresh and review the current invoice before acting.'});
  }

  private assertDraft(state: string) {
    if (state !== 'DRAFT') {
      throw new ConflictException({
        code: 'SUPPLIER_INVOICE_NOT_DRAFT',
        detail: 'Only a Draft Supplier Invoice can be edited or submitted.',
      });
    }
  }

  private assertSubmitted(invoice: {
    state: string;
    approvalInstanceId: string | null;
  }) {
    if (invoice.state !== 'SUBMITTED' || !invoice.approvalInstanceId) {
      throw new ConflictException({
        code: 'SUPPLIER_INVOICE_NOT_SUBMITTED',
        detail: 'This Supplier Invoice is not awaiting an approval action.',
      });
    }
  }

  private throwReplayConflict(): never {
    throw new ConflictException({
      code: 'IDEMPOTENCY_KEY_REUSED',
      detail:
        'This action key is already paired with a different Finance action, record, or payload.',
    });
  }

  private scopeError(detail: string) {
    return new UnprocessableEntityException({
      code: 'SUPPLIER_INVOICE_SCOPE_INVALID',
      detail,
    });
  }

  private notFound() {
    return new NotFoundException({
      code: 'SUPPLIER_INVOICE_NOT_FOUND',
      detail: 'Supplier Invoice not found.',
    });
  }

  private lineNotFound() {
    return new NotFoundException({
      code: 'SUPPLIER_INVOICE_LINE_NOT_FOUND',
      detail: 'Supplier Invoice line not found.',
    });
  }

  private sourceNotFound() {
    return new NotFoundException({
      code: 'FINANCE_SOURCE_NOT_FOUND',
      detail: 'Finance source record not found.',
    });
  }
}
