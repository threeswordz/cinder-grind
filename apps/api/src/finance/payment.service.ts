import { createHash } from 'node:crypto';

import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { NumberSequenceService } from '../administration/number-sequence.service';
import { ApprovalService } from '../approval/approval.service';
import { AuditService } from '../audit/audit.service';
import { effectiveSessionExpiry } from '../auth/departure-cutoff';
import { currentRequest } from '../auth/request-actor';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { assertPaymentTiming } from './payment-calendar.service';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import { AllocatedDraftTarget, normalizeSplitDraft, runAllocatedPaymentDraft, type SplitDraftTarget } from './allocated-payment-draft';
import { renderUnappliedReceiptsCsv, type UnappliedReceiptExportRow } from './accounts-receivable-csv';
import { paymentReviewPin, paymentReviewReplayPayload } from './payment-review-pin';
import { normalizePaymentRun, executePaymentRun, paymentRunMemberKey } from './payment-run-submit';
import { parseRunAudit, projectRunReadback } from './payment-run-readback';
import { verifyPaymentRunReplay } from './payment-run-replay-evidence';
import {approvedInvoicePaymentWhere,supplierPaymentEvidence} from './supplier-payment-evidence';
import {paymentRunCursor,readRunPage} from './payment-run-page';
import { verifiedBillingConfirmationIds } from './client-billing-selected-confirmation';
import { assertPaymentNotSent } from './payment-proof-contract';
import { assertInvoiceNotHeld } from './supplier-invoice-hold-contract';
import { eligibleClientReceiptTarget, receivableBasis, type ReceivableInvoice } from './client-billing-receivable-contract';
import { lostRace } from './finance-step';

type Db = Prisma.TransactionClient | PrismaService;
const clientReceiptEvidence = {
  billingIssuances: { take: 2, select: {
    id: true, companyId: true, projectId: true, clientInvoiceId: true, confirmationId: true,
    issuedByUserId: true, snapshotHash: true,
    confirmation: { select: { id: true, companyId: true, projectId: true, clientInvoiceId: true,
      confirmedByUserId: true, snapshotHash: true } },
  } },
} satisfies Prisma.ClientInvoiceInclude;
type IssuanceAudit = NonNullable<ReceivableInvoice['billingIssuanceAudits']>[number];
async function receiptAudits(db: Db, companyId: string, ids: readonly string[]) {
  const grouped = new Map<string, IssuanceAudit[]>();
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    const rows = await db.auditLog.findMany({
      where: { companyId, entityType: 'CLIENT_INVOICE', action: 'BILLING_ISSUED', entityId: { in: batch } },
      take: 2 * batch.length,
      select: { companyId: true, entityType: true, entityId: true, action: true, actorUserId: true, newValues: true },
    });
    for (const row of rows) {
      const prior = grouped.get(row.entityId) ?? [];
      prior.push(row);
      grouped.set(row.entityId, prior);
    }
  }
  return grouped;
}
type AuditContext = { auth: AuthenticatedUserContext; correlationId?: string };
type CustomerReceiptRegister = {
  projectId: string;
  fromDate: string;
  toDate: string;
  currencyCode: 'THB';
  items: (UnappliedReceiptExportRow & { id: string })[];
};

export type PaymentDirection = 'OUTBOUND' | 'INBOUND';
export type PaymentAllocationTarget =
  | 'SUPPLIER_INVOICE'
  | 'CLIENT_INVOICE'
  | 'SUBCONTRACT_CERTIFICATION';

export type PaymentDraftInput = {
  direction: PaymentDirection;
  paymentDate: Date;
  supplierId?: string | null;
  customerId?: string | null;
  subcontractorId?: string | null;
  amount: Prisma.Decimal;
  paymentMethod?: string | null;
  reference?: string | null;
  createKey: string;
};

export type PaymentDraftUpdate = {
  paymentDate?: Date;
  amount?: Prisma.Decimal;
  paymentMethod?: string | null;
  reference?: string | null;
};

export type PaymentAllocationInput = {
  targetType: PaymentAllocationTarget;
  targetId: string;
  amount: Prisma.Decimal;
  actionKey: string;
};

@Injectable()
export class PaymentService {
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
      where: scope,
      select: { id: true, projectCode: true, projectName: true, isActive: true },
      orderBy: [{ projectName: 'asc' }, { projectCode: 'asc' }],
    });
  }

  workflowOptions(auth: AuthenticatedUserContext) {
    return this.prisma.approvalWorkflow.findMany({
      where: {
        companyId: auth.companyId,
        entityType: 'PAYMENT',
        isActive: true,
      },
      select: { id: true, workflowCode: true, workflowName: true },
      orderBy: [{ workflowName: 'asc' }, { workflowCode: 'asc' }],
    });
  }

  async options(auth: AuthenticatedUserContext, projectId: string) {
    return this.prisma.$transaction(tx => this.readPaymentOptions(tx, auth, projectId),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private async readPaymentOptions(db: Db, auth: AuthenticatedUserContext, projectId: string) {
    await this.access.assertAccess(auth, projectId, db);
    const [company, project, suppliers, customers, subcontractors, supplierInvoices, clientCandidates, certifications] =
      await Promise.all([
        db.company.findUniqueOrThrow({
          where: { id: auth.companyId },
          select: { baseCurrencyCode: true },
        }),
        db.project.findFirst({
          where: { id: projectId, companyId: auth.companyId, isActive: true },
          select: { id: true },
        }),
        db.supplier.findMany({
          where: { companyId: auth.companyId, isActive: true },
          select: { id: true, supplierCode: true, supplierName: true },
          orderBy: [{ supplierName: 'asc' }, { supplierCode: 'asc' }],
        }),
        db.customer.findMany({
          where: { companyId: auth.companyId, isActive: true },
          select: { id: true, customerCode: true, customerName: true },
          orderBy: [{ customerName: 'asc' }, { customerCode: 'asc' }],
        }),
        db.subcontractor.findMany({
          where: { companyId: auth.companyId, isActive: true },
          select: {
            id: true,
            subcontractorCode: true,
            subcontractorName: true,
            supplierId: true,
          },
          orderBy: [{ subcontractorName: 'asc' }, { subcontractorCode: 'asc' }],
        }),
        db.$queryRaw<Array<{
          id: string; supplierId: string; supplierInvoiceNumber: string;
          supplierReference: string; currencyCode: string; totalAmount: Prisma.Decimal;
        }>>`
          SELECT i.id, i.supplier_id AS "supplierId", i.supplier_invoice_number AS "supplierInvoiceNumber",
            i.supplier_reference AS "supplierReference", i.currency_code AS "currencyCode", i.total_amount AS "totalAmount"
          FROM public.supplier_invoices i
          WHERE i.company_id=${auth.companyId}::uuid AND i.project_id=${projectId}::uuid
            AND i.state='APPROVED' AND i.currency_code='THB'
            AND public.xp_finance_invoice_legacy_allowed(i.id,i.company_id,i.project_id,i.supplier_id)
          ORDER BY i.invoice_date ASC,i.supplier_invoice_number ASC
        `,
        db.clientInvoice.findMany({
          where: { companyId: auth.companyId, projectId, state: { in: ['APPROVED', 'ISSUED'] }, currencyCode: 'THB' },
          include: clientReceiptEvidence,
          orderBy: [{ invoiceDate: 'asc' }, { clientInvoiceNumber: 'asc' }, { id: 'asc' }],
        }),
        db.subcontractCertification.findMany({
          where: {
            companyId: auth.companyId,
            projectId,
            state: 'APPROVED',
            reversedAt: null,
            currencyCode: 'THB',
            netCertifiedAmount: { not: null },
          },
          select: {
            id: true,
            certificationNumber: true,
            currencyCode: true,
            netCertifiedAmount: true,
            agreement: {
              select: {
                subcontractorId: true,
                subcontractor: {
                  select: {
                    id: true,
                    subcontractorCode: true,
                    subcontractorName: true,
                  },
                },
              },
            },
          },
          orderBy: [{ approvedAt: 'asc' }, { certificationNumber: 'asc' }],
        }),
      ]);
    if (!project) throw this.notFound();
    const audits = await receiptAudits(db, auth.companyId, clientCandidates.filter(row => row.state === 'ISSUED').map(row => row.id));
    const verified = await verifiedBillingConfirmationIds(db, auth.companyId, projectId, clientCandidates.filter(row => row.state === 'ISSUED').map(row => row.id));
    const clientInvoices = clientCandidates.map(row => {
      const basis = receivableBasis({ ...row, billingConfirmationVerified: verified.has(row.id), billingIssuanceAudits: audits.get(row.id) ?? [] });
      if (basis !== 'LEGACY_APPROVED' && basis !== 'CONFIRMED_ISSUED') {
        throw new UnprocessableEntityException({ code: 'PAYMENT_CLIENT_TARGET_INVALID', detail: 'Client invoice issuance evidence is inconsistent; options withheld.' });
      }
      const { id, customerId, clientInvoiceNumber, currencyCode, totalAmount } = row;
      return { id, customerId, clientInvoiceNumber, currencyCode, totalAmount };
    });
    return {
      baseCurrencyCode: 'THB', companyCurrencyCode: company.baseCurrencyCode, monetaryActivityAllowed: company.baseCurrencyCode === 'THB',
      suppliers,
      customers,
      subcontractors,
      supplierInvoices,
      clientInvoices,
      certifications,
    };
  }

  async list(auth: AuthenticatedUserContext, projectId: string) {
    await this.access.assertAccess(auth, projectId);
    return this.prisma.payment.findMany({
      where: { companyId: auth.companyId, projectId },
      include: this.include(),
      orderBy: [{ paymentDate: 'desc' }, { paymentNumber: 'desc' }],
    });
  }

  async unappliedCustomerReceipts(request: AuthenticatedUserContext, projectId: string, fromDate: Date, toDate: Date) {
    return this.withCustomerReceiptRegister(request, projectId, fromDate, toDate, report => report);
  }

  async exportUnappliedCustomerReceipts(context: AuditContext, projectId: string, fromDate: Date, toDate: Date) {
    return this.withCustomerReceiptRegister(context.auth, projectId, fromDate, toDate, async (report, tx, auth) => {
      const csv = renderUnappliedReceiptsCsv(report.items);
      await this.audit.record({
        ...context, auth, entityType: 'PROJECT', entityId: projectId, action: 'EXPORT_UNAPPLIED_CUSTOMER_RECEIPTS',
        newValues: { rowCount: report.items.length, currencyCode: report.currencyCode, fromDate: report.fromDate, toDate: report.toDate },
      }, tx);
      return Buffer.from(csv, 'utf8');
    });
  }

  private async withCustomerReceiptRegister<T>(
    request: AuthenticatedUserContext, projectId: string, fromDate: Date, toDate: Date,
    useReport: (report: CustomerReceiptRegister, tx: Prisma.TransactionClient, auth: AuthenticatedUserContext) => T | Promise<T>,
  ) {
    if (fromDate > toDate) throw new UnprocessableEntityException({ code: 'RECEIPT_DATE_RANGE_INVALID' });
    const limit = 500;
    return withXpAuthorityRead(this.prisma, request, async ({ tx, auth }) => {
      if (!['finance.ar.view', 'finance.payment.view'].every(permission => auth.permissions.includes(permission))) {
        throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
      }
      await this.access.assertAccess(auth, projectId, tx);
      const receipts = await tx.payment.findMany({
        where: {
          companyId: auth.companyId, projectId, paymentDirection: 'INBOUND',
          state: 'APPROVED', cancelledAt: null, currencyCode: 'THB',
          paymentDate: { gte: fromDate, lte: toDate },
        },
        orderBy: [{ paymentDate: 'desc' }, { paymentNumber: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        select: {
          id: true, paymentNumber: true, paymentDate: true, amount: true, customerId: true,
          customer: { select: { customerCode: true, customerName: true } },
          _count: { select: { supplierAllocations: true, subcontractAllocations: true } },
          clientAllocations: {
            select: {
              allocatedAmount: true,
              clientInvoice: { select: { companyId: true, projectId: true, customerId: true, currencyCode: true } },
            },
            take: limit + 1,
          },
        },
      });
      if (receipts.length > limit || receipts.some(receipt => receipt.clientAllocations.length > limit)) {
        throw new UnprocessableEntityException({
          code: 'RECEIPT_REGISTER_LIMIT',
          detail: 'The receipt or allocation limit was exceeded. Select a shorter date range.',
        });
      }
      const items: CustomerReceiptRegister['items'] = [];
      for (const receipt of receipts) {
        const { id, paymentNumber, paymentDate, amount, customerId, customer, clientAllocations, _count } = receipt;
        if (!customerId || !customer || !amount.isPositive() || _count.supplierAllocations ||
            _count.subcontractAllocations || clientAllocations.some(({ clientInvoice, allocatedAmount }) =>
              clientInvoice.companyId !== auth.companyId || clientInvoice.projectId !== projectId ||
              clientInvoice.customerId !== customerId || clientInvoice.currencyCode !== 'THB' || !allocatedAmount.isPositive())) {
          throw new ConflictException({ code: 'RECEIPT_REGISTER_INCONSISTENT' });
        }
        const allocated = clientAllocations.reduce((sum, row) => sum.plus(row.allocatedAmount), new Prisma.Decimal(0));
        const unapplied = amount.minus(allocated);
        if (unapplied.isNegative()) throw new ConflictException({ code: 'RECEIPT_REGISTER_INCONSISTENT' });
        if (!unapplied.isZero()) items.push({
          id, paymentNumber, paymentDate: paymentDate.toISOString().slice(0, 10), customer,
          receiptAmount: amount.toFixed(2), allocatedAmount: allocated.toFixed(2), unappliedAmount: unapplied.toFixed(2),
        });
      }
      return useReport({
        projectId, fromDate: fromDate.toISOString().slice(0, 10), toDate: toDate.toISOString().slice(0, 10),
        currencyCode: 'THB', items,
      }, tx, auth);
    });
  }

  async get(auth: AuthenticatedUserContext, paymentId: string) {
    const row = await this.visible(auth, paymentId, this.prisma);
    return { ...row, reviewPin: paymentReviewPin(row) };
  }

  async create(
    context: AuditContext,
    projectId: string,
    input: PaymentDraftInput,
  ) {
    // Recheck all authority and perform the first-use seed, number allocation,
    // payment and audit on the same cutoff-bound transaction.
    for (let attempt = 0; ; attempt++) {
      try {
        return await withXpAuthorityRead(this.prisma, context.auth, ({ tx, auth }) =>
          this.createWithin(tx, { ...context, auth }, projectId, input));
      } catch (error) {
        // A simultaneous first use or same-key request may lose serialization.
        // Retry from fresh authority, never resume the failed transaction.
        const retry = lostRace(error) || error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
        // A retry can encounter the confirmed departure cutoff before live
        // authority is resolved. Preserve the HTTP invalid-session contract,
        // without converting an ordinary permission denial into a session error.
        const actor = currentRequest()?.actor;
        const denied = error instanceof ForbiddenException &&
          (error.getResponse() as { code?: string }).code === 'XP_AUTHORITY_DENIED';
        if ((denied || (retry && attempt >= 3)) && actor?.companyId === context.auth.companyId &&
          actor.userId === context.auth.userId && actor.sessionId === context.auth.sessionId) {
          await this.prisma.$transaction(async tx => {
            await tx.$queryRaw`SELECT public.xp_authority_epoch_shared(${actor.companyId}::uuid)`;
            const expiry = await effectiveSessionExpiry(tx, actor.companyId, actor.userId, actor.sessionId);
            if (!expiry || expiry.getTime() <= Date.now()) {
              throw new UnauthorizedException({ code: 'INVALID_SESSION', detail: 'The session is invalid or has expired.' });
            }
          }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
        }
        if (!retry) throw error;
        if (attempt >= 3) throw new ConflictException({ code: 'PAYMENT_CREATE_RETRY', detail: 'Another change happened at the same time. Reload and retry the same request.' });
      }
    }
  }

  /** Creates one draft, including its sequence, inside the caller's authorized transaction. */
  async createWithin(tx: Prisma.TransactionClient, context: AuditContext, projectId: string, input: PaymentDraftInput) {
    if (!['finance.payment.view', 'finance.payment.create'].every(code => context.auth.permissions.includes(code))) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
    }
    this.assertDirection(input.direction);
    this.assertAmount(input.amount);
    const payloadHash = this.payloadHash(projectId, input);
    await this.access.assertAccess(context.auth, projectId, tx);
    const raced = await tx.payment.findFirst({
      where: {
        companyId: context.auth.companyId,
        createdByUserId: context.auth.userId,
        createKey: input.createKey,
      },
    });
    if (raced) {
      if (raced.createPayloadHash !== payloadHash) this.replayConflict();
      return this.visible(context.auth, raced.id, tx);
    }

    const company = await tx.company.findUniqueOrThrow({
      where: { id: context.auth.companyId },
      select: { baseCurrencyCode: true },
    });
    await this.assertCounterparty(
      tx,
      context.auth.companyId,
      projectId,
      input,
    );
    await this.ensureSequence(tx, context.auth.companyId);
    const paymentNumber = await this.numbers.next(
      context.auth.companyId,
      'PAYMENT',
      input.paymentDate,
      tx,
    );
    const row = await tx.payment.create({
      data: {
        companyId: context.auth.companyId,
        projectId,
        paymentNumber,
        paymentDirection: input.direction,
        paymentDate: input.paymentDate,
        ...(input.supplierId ? { supplierId: input.supplierId } : {}),
        ...(input.customerId ? { customerId: input.customerId } : {}),
        ...(input.subcontractorId
          ? { subcontractorId: input.subcontractorId }
          : {}),
        amount: input.amount,
        currencyCode: company.baseCurrencyCode,
        ...(input.paymentMethod
          ? { paymentMethod: input.paymentMethod.trim() }
          : {}),
        ...(input.reference ? { reference: input.reference.trim() } : {}),
        createKey: input.createKey,
        createPayloadHash: payloadHash,
        createdByUserId: context.auth.userId,
      },
    });
    await this.audit.record(
      {
        ...context,
        entityType: 'PAYMENT',
        entityId: row.id,
        action: 'CREATE_DRAFT',
        newValues: {
          paymentNumber,
          projectId,
          direction: input.direction,
          amount: input.amount.toFixed(2),
        },
      },
      tx,
    );
    const result = await this.visible(context.auth, row.id, tx);
    const expiry = await effectiveSessionExpiry(tx, context.auth.companyId, context.auth.userId, context.auth.sessionId);
    if (!expiry || expiry.getTime() <= Date.now()) {
      throw new UnauthorizedException({ code: 'INVALID_SESSION', detail: 'The session is invalid or has expired.' });
    }
    return result;
  }

  // Atomic equivalent of creating a draft and allocating its entire amount.
  // Existing ordinary create/add-allocation contracts and historical hashes are unchanged.
  async createAllocated(
    context: AuditContext, projectId: string, input: PaymentDraftInput, target: AllocatedDraftTarget,
  ) {
    this.assertDirection(input.direction);
    this.assertAmount(input.amount);
    this.assertTargetType(target.targetType);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(target.targetId)) {
      throw new UnprocessableEntityException({ code: 'PAYMENT_TARGET_INVALID' });
    }
    const targetId = target.targetId.toLowerCase();
    const payloadHash = createHash('sha256').update(JSON.stringify([
      'ALLOCATED_PAYMENT_V1', this.payloadHash(projectId, input), target.targetType, targetId,
    ])).digest('hex');
    // Preserve the existing single-target replay identity and contract.
    return this.createAllocatedTargets(context, projectId, input,
      [{ ...target, targetId, amount: input.amount.toFixed(2) }], payloadHash);
  }

  async createAllocatedSplit(context: AuditContext, projectId: string, input: PaymentDraftInput, rawTargets: unknown) {
    this.assertDirection(input.direction);
    this.assertAmount(input.amount);
    let targets: SplitDraftTarget[];
    try {
      if (!input.amount.isFinite()) throw Error('invalid amount');
      targets = normalizeSplitDraft(input.amount.toFixed(2), rawTargets);
    } catch {
      throw new UnprocessableEntityException({code:'PAYMENT_SPLIT_DRAFT_INVALID',
        detail:'Select 2–25 distinct sources of one type. Exact allocations must equal the payment amount.'});
    }
    const payloadHash = createHash('sha256').update(JSON.stringify([
      'ALLOCATED_PAYMENT_SPLIT_V1', this.payloadHash(projectId, input),
      targets.map(t=>[t.targetType,t.targetId,t.amount]),
    ])).digest('hex');
    return this.createAllocatedTargets(context, projectId, input, targets, payloadHash);
  }

  private async createAllocatedTargets(
    context: AuditContext, projectId: string, input: PaymentDraftInput,
    targets: readonly SplitDraftTarget[], payloadHash: string,
  ) {
    try {
      return await withXpAuthorityRead(this.prisma, context.auth, async ({ tx, auth }) => {
        if (!['finance.payment.view', 'finance.payment.create', 'finance.payment.edit'].every(p => auth.permissions.includes(p))) {
          throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
        }
        await this.access.assertAccess(auth, projectId, tx);
        return runAllocatedPaymentDraft(payloadHash, {
          lookup: () => tx.payment.findFirst({
            where: { companyId: auth.companyId, createdByUserId: auth.userId, createKey: input.createKey },
            select: { id: true, createPayloadHash: true },
          }),
          conflict: () => this.replayConflict(),
          create: async () => {
            const company = await tx.company.findUniqueOrThrow({
              where: { id: auth.companyId }, select: { baseCurrencyCode: true },
            });
            if (company.baseCurrencyCode !== 'THB') {
              throw new UnprocessableEntityException({ code: 'PAYMENT_CURRENCY_UNSUPPORTED' });
            }
            await this.assertCounterparty(tx, auth.companyId, projectId, input);
            await tx.numberSequence.createMany({
              data: [{ companyId: auth.companyId, entityType: 'PAYMENT', sequenceCode: 'PAYMENT',
                formatTemplate: 'PAYYYMM-###', resetRule: 'MONTHLY', nextValue: 1 }],
              skipDuplicates: true,
            });
            const paymentNumber = await this.numbers.next(auth.companyId, 'PAYMENT', input.paymentDate, tx);
            return tx.payment.create({ data: {
              companyId: auth.companyId, projectId, paymentNumber,
              paymentDirection: input.direction, paymentDate: input.paymentDate,
              ...(input.supplierId ? { supplierId: input.supplierId } : {}),
              ...(input.customerId ? { customerId: input.customerId } : {}),
              ...(input.subcontractorId ? { subcontractorId: input.subcontractorId } : {}),
              amount: input.amount, currencyCode: company.baseCurrencyCode,
              paymentMethod: input.paymentMethod?.trim() || null, reference: input.reference?.trim() || null,
              createKey: input.createKey, createPayloadHash: payloadHash, createdByUserId: auth.userId,
            } });
          },
          reserve: async row => {
            // Sorted split sources are checked and locked by the canonical
            // capacity writer. Any invalid member rolls back the entire draft,
            // sequence number, reservations and audits.
            for (const {targetType, targetId, amount} of targets) {
              const allocatedAmount = new Prisma.Decimal(amount);
              await this.assertTargetCapacity(tx, row, targetType, targetId, allocatedAmount);
              if (targetType === 'CLIENT_INVOICE') {
                await tx.clientReceiptAllocation.create({ data: {
                  paymentId: row.id, clientInvoiceId: targetId, allocatedAmount,
                } });
              } else if (targetType === 'SUPPLIER_INVOICE') {
                await tx.supplierPaymentAllocation.create({ data: {
                  paymentId: row.id, supplierInvoiceId: targetId, allocatedAmount,
                } });
              } else {
                await tx.subcontractPaymentAllocation.create({ data: {
                  paymentId: row.id, subcontractCertificationId: targetId, allocatedAmount,
                } });
              }
            }
          },
          audit: async row => {
            await this.audit.record({ ...context, auth, entityType: 'PAYMENT', entityId: row.id,
              action: 'CREATE_DRAFT', newValues: { paymentNumber: row.paymentNumber, projectId,
                direction: input.direction, amount: input.amount.toFixed(2) } }, tx);
            for (const {targetType, targetId, amount} of targets) {
              await this.audit.record({ ...context, auth, entityType: 'PAYMENT', entityId: row.id,
                action: 'ADD_ALLOCATION', newValues: { targetType, targetId, amount } }, tx);
            }
          },
          read: id => this.visible(auth, id, tx),
        });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError &&
          ['P2034', 'P2002'].includes(error.code)) {
        throw new ConflictException({ code: 'PAYMENT_ALLOCATED_DRAFT_RETRY',
          detail: 'Concurrent payment change. Reload and retry the same draft request key; do not create a second payment.' });
      }
      throw error;
    }
  }

  async update(
    context: AuditContext,
    paymentId: string,
    input: PaymentDraftUpdate,
    expectedReviewPin?: string,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        await this.visible(context.auth, paymentId, tx);
        await this.lockPayment(context.auth.companyId, paymentId, tx);
        const current = await this.visible(context.auth, paymentId, tx);
        if (expectedReviewPin !== undefined && paymentReviewPin(current) !== expectedReviewPin) {
          throw new ConflictException({ code: 'PAYMENT_REVIEW_STALE', detail: 'Payment or approval evidence changed. Reload and review before acting.' });
        }
        this.assertDraft(current.state);
        if (input.amount !== undefined && !input.amount.equals(current.amount)) await this.assertNotFixed(tx, paymentId);
        if (input.amount) this.assertAmount(input.amount);
        const nextDate = input.paymentDate ?? current.paymentDate;
        this.assertNumberPeriod(current.paymentNumber, nextDate);
        const allocated = await this.totalAllocated(tx, paymentId);
        const nextAmount = input.amount ?? current.amount;
        if (nextAmount.lessThan(allocated)) {
          throw new ConflictException({
            code: 'PAYMENT_AMOUNT_BELOW_ALLOCATIONS',
            detail:
              'Payment amount cannot be lower than its current Draft allocations.',
          });
        }
        await tx.payment.update({
          where: { id: paymentId },
          data: {
            ...(input.paymentDate ? { paymentDate: input.paymentDate } : {}),
            ...(input.amount ? { amount: input.amount } : {}),
            ...(input.paymentMethod !== undefined
              ? { paymentMethod: input.paymentMethod?.trim() || null }
              : {}),
            ...(input.reference !== undefined
              ? { reference: input.reference?.trim() || null }
              : {}),
          },
        });
        await this.audit.record(
          {
            ...context,
            entityType: 'PAYMENT',
            entityId: paymentId,
            action: 'UPDATE_DRAFT',
          },
          tx,
        );
        return this.visible(context.auth, paymentId, tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async addAllocation(
    context: AuditContext,
    paymentId: string,
    input: PaymentAllocationInput,
  ) {
    this.assertTargetType(input.targetType);
    this.assertAmount(input.amount);
    return this.prisma.$transaction(
      async (tx) => {
        await this.visible(context.auth, paymentId, tx);
        await this.lockPayment(context.auth.companyId, paymentId, tx);
        const payment = await this.visible(context.auth, paymentId, tx);
        if (
          await this.claimReplay(
            tx,
            context.auth,
            input.actionKey,
            'PAYMENT_ADD_' + input.targetType,
            paymentId,
            [input.targetId, input.amount.toFixed(2)],
          )
        ) {
          return this.visible(context.auth, paymentId, tx);
        }
        this.assertDraft(payment.state);
        await this.assertNotFixed(tx, paymentId);
        // The canonical allocation tables allow one row per Payment and target.
        // Exact action replay is handled above; a different action must not
        // leak a database uniqueness error or change the original allocation.
        const duplicate = input.targetType === 'SUPPLIER_INVOICE'
          ? payment.supplierAllocations.some(row => row.supplierInvoiceId === input.targetId)
          : input.targetType === 'CLIENT_INVOICE'
            ? payment.clientAllocations.some(row => row.clientInvoiceId === input.targetId)
            : payment.subcontractAllocations.some(row => row.subcontractCertificationId === input.targetId);
        if (duplicate) {
          throw new ConflictException({
            code: 'PAYMENT_ALLOCATION_ALREADY_EXISTS',
            detail: 'Payment already has an allocation to this target.',
          });
        }

        await this.assertTargetCapacity(
          tx,
          payment,
          input.targetType,
          input.targetId,
          input.amount,
        );
        const total = await this.totalAllocated(tx, paymentId);
        if (total.plus(input.amount).greaterThan(payment.amount)) {
          throw new ConflictException({
            code: 'PAYMENT_ALLOCATION_EXCEEDS_PAYMENT',
            detail: 'Cumulative allocations cannot exceed the Payment amount.',
          });
        }

        if (input.targetType === 'SUPPLIER_INVOICE') {
          await tx.supplierPaymentAllocation.create({
            data: {
              paymentId,
              supplierInvoiceId: input.targetId,
              allocatedAmount: input.amount,
            },
          });
        } else if (input.targetType === 'CLIENT_INVOICE') {
          await tx.clientReceiptAllocation.create({
            data: {
              paymentId,
              clientInvoiceId: input.targetId,
              allocatedAmount: input.amount,
            },
          });
        } else {
          await tx.subcontractPaymentAllocation.create({
            data: {
              paymentId,
              subcontractCertificationId: input.targetId,
              allocatedAmount: input.amount,
            },
          });
        }

        await this.audit.record(
          {
            ...context,
            entityType: 'PAYMENT',
            entityId: paymentId,
            action: 'ADD_ALLOCATION',
            newValues: {
              targetType: input.targetType,
              targetId: input.targetId,
              amount: input.amount.toFixed(2),
            },
          },
          tx,
        );
        return this.visible(context.auth, paymentId, tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async removeAllocation(
    context: AuditContext,
    paymentId: string,
    targetType: PaymentAllocationTarget,
    allocationId: string,
    actionKey: string,
  ) {
    this.assertTargetType(targetType);
    return this.prisma.$transaction(
      async (tx) => {
        await this.visible(context.auth, paymentId, tx);
        await this.lockPayment(context.auth.companyId, paymentId, tx);
        const payment = await this.visible(context.auth, paymentId, tx);
        if (
          await this.claimReplay(
            tx,
            context.auth,
            actionKey,
            'PAYMENT_REMOVE_' + targetType,
            paymentId,
            [allocationId],
          )
        ) {
          return this.visible(context.auth, paymentId, tx);
        }
        this.assertDraft(payment.state);
        await this.assertNotFixed(tx, paymentId);

        let removed: { targetId: string; amount: string } | undefined;
        if (targetType === 'SUPPLIER_INVOICE') {
          const row = await tx.supplierPaymentAllocation.findFirst({
            where: { id: allocationId, paymentId },
          });
          if (row) {
            const deleted = await tx.supplierPaymentAllocation.delete({
              where: { id: allocationId },
            });
            removed = { targetId: deleted.supplierInvoiceId, amount: deleted.allocatedAmount.toFixed(2) };
          }
        } else if (targetType === 'CLIENT_INVOICE') {
          const row = await tx.clientReceiptAllocation.findFirst({
            where: { id: allocationId, paymentId },
          });
          if (row) {
            const deleted = await tx.clientReceiptAllocation.delete({
              where: { id: allocationId },
            });
            removed = { targetId: deleted.clientInvoiceId, amount: deleted.allocatedAmount.toFixed(2) };
          }
        } else {
          const row = await tx.subcontractPaymentAllocation.findFirst({
            where: { id: allocationId, paymentId },
          });
          if (row) {
            const deleted = await tx.subcontractPaymentAllocation.delete({
              where: { id: allocationId },
            });
            removed = { targetId: deleted.subcontractCertificationId, amount: deleted.allocatedAmount.toFixed(2) };
          }
        }
        if (!removed) {
          throw new NotFoundException({
            code: 'PAYMENT_ALLOCATION_NOT_FOUND',
            detail: 'Payment allocation was not found.',
          });
        }

        await this.audit.record(
          {
            ...context,
            entityType: 'PAYMENT',
            entityId: paymentId,
            action: 'REMOVE_ALLOCATION',
            oldValues: { targetType, allocationId, ...removed },
          },
          tx,
        );
        return this.visible(context.auth, paymentId, tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  // Replace one Draft allocation atomically. The existing database prohibits
  // in-place allocation updates: retain both identities in the audit receipt.
  async replaceAllocation(
    context: AuditContext,
    paymentId: string,
    targetType: PaymentAllocationTarget,
    allocationId: string,
    amount: Prisma.Decimal,
    actionKey: string,
  ) {
    this.assertTargetType(targetType);
    this.assertAmount(amount);
    return this.prisma.$transaction(async tx => {
      await this.visible(context.auth, paymentId, tx);
      await this.lockPayment(context.auth.companyId, paymentId, tx);
      const payment = await this.visible(context.auth, paymentId, tx);
      if (await this.claimReplay(tx, context.auth, actionKey,
        'PAYMENT_REPLACE_' + targetType, paymentId, [allocationId, amount.toFixed(2)])) {
        return this.visible(context.auth, paymentId, tx);
      }
      this.assertDraft(payment.state);
      await this.assertNotFixed(tx, paymentId);
      const supplier = targetType === 'SUPPLIER_INVOICE'
        ? payment.supplierAllocations.find(row => row.id === allocationId) : undefined;
      const client = targetType === 'CLIENT_INVOICE'
        ? payment.clientAllocations.find(row => row.id === allocationId) : undefined;
      const subcontract = targetType === 'SUBCONTRACT_CERTIFICATION'
        ? payment.subcontractAllocations.find(row => row.id === allocationId) : undefined;
      const old = supplier ?? client ?? subcontract;
      const targetId = supplier?.supplierInvoiceId ?? client?.clientInvoiceId ?? subcontract?.subcontractCertificationId;
      if (!old || !targetId) throw new NotFoundException({code:'PAYMENT_ALLOCATION_NOT_FOUND'});
      if (old.allocatedAmount.equals(amount)) throw new ConflictException({code:'PAYMENT_ALLOCATION_AMOUNT_UNCHANGED'});
      const total = await this.totalAllocated(tx, paymentId);
      if (total.minus(old.allocatedAmount).plus(amount).greaterThan(payment.amount)) {
        throw new ConflictException({code:'PAYMENT_ALLOCATION_EXCEEDS_PAYMENT',
          detail:'Cumulative allocations cannot exceed the Payment amount.'});
      }
      // One canonical row per Payment/target; exclude that row from target
      // reservations while holding the same target lock as ordinary allocation.
      await this.assertTargetCapacity(tx, payment, targetType, targetId, amount, paymentId);
      let replacementId: string;
      if (supplier) {
        await tx.supplierPaymentAllocation.delete({where:{id:allocationId}});
        replacementId = (await tx.supplierPaymentAllocation.create({
          data:{paymentId,supplierInvoiceId:targetId,allocatedAmount:amount},
        })).id;
      } else if (client) {
        await tx.clientReceiptAllocation.delete({where:{id:allocationId}});
        replacementId = (await tx.clientReceiptAllocation.create({
          data:{paymentId,clientInvoiceId:targetId,allocatedAmount:amount},
        })).id;
      } else {
        await tx.subcontractPaymentAllocation.delete({where:{id:allocationId}});
        replacementId = (await tx.subcontractPaymentAllocation.create({
          data:{paymentId,subcontractCertificationId:targetId,allocatedAmount:amount},
        })).id;
      }
      await this.audit.record({
        ...context, entityType:'PAYMENT', entityId:paymentId, action:'REPLACE_ALLOCATION',
        oldValues:{targetType,targetId,allocationId,amount:old.allocatedAmount.toFixed(2)},
        newValues:{targetType,targetId,allocationId:replacementId,amount:amount.toFixed(2)},
      },tx);
      return this.visible(context.auth, paymentId, tx);
    },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted});
  }

  async submit(
    context: AuditContext,
    paymentId: string,
    workflowCode: string,
    actionKey: string,
    expectedReviewPin?: string,
  ) {
    return this.prisma.$transaction(
      tx => this.submitWithin(tx, context, paymentId, workflowCode, actionKey, expectedReviewPin),
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  private async submitWithin(
    tx: Prisma.TransactionClient,
    context: AuditContext,
    paymentId: string,
    workflowCode: string,
    actionKey: string,
    expectedReviewPin?: string,
    allowReplay = true,
  ) {
    await this.visible(context.auth, paymentId, tx);
    await this.lockPayment(context.auth.companyId, paymentId, tx);
    const current = await this.visible(context.auth, paymentId, tx);
    if (
      await this.claimReplay(
        tx,
        context.auth,
        actionKey,
        'PAYMENT_SUBMIT',
        paymentId,
        paymentReviewReplayPayload([workflowCode], expectedReviewPin),
      )
    ) {
      if (!allowReplay) throw new ConflictException({code:'PAYMENT_RUN_MEMBER_ALREADY_REPLAYED'});
      return this.visible(context.auth, paymentId, tx);
    }
    if (expectedReviewPin !== undefined && paymentReviewPin(current) !== expectedReviewPin) {
      throw new ConflictException({ code: 'PAYMENT_REVIEW_STALE', detail: 'Payment or approval evidence changed. Reload and review before acting.' });
    }
    this.assertDraft(current.state);
    await this.assertAllAllocationsValid(tx, current);
    await this.assertDepositDeducted(tx, current);
    await this.assertPlanFollowed(tx, paymentId);
    const instance = await this.approvals.start(
      {
        companyId: context.auth.companyId,
        workflowCode,
        entityType: 'PAYMENT',
        entityId: paymentId,
      },
      tx,
    );
    await tx.payment.update({
      where: { id: paymentId },
      data: {
        state: 'SUBMITTED',
        approvalInstanceId: instance.id,
        submittedByUserId: context.auth.userId,
        submittedAt: new Date(),
      },
    });
    await this.audit.record(
      {
        ...context,
        entityType: 'PAYMENT',
        entityId: paymentId,
        action: 'SUBMIT',
        newValues: {
          workflowCode,
          approvalInstanceId: instance.id,
        },
      },
      tx,
    );
    return this.visible(context.auth, paymentId, tx);
  }

  // One committed submission group, using the existing replay and audit stores.
  // This is NOT a bulk approval or bank instruction. Each Payment retains its own workflow.
  async submitRun(context: AuditContext, projectId: string, input: unknown) {
    let run;
    try { run = normalizePaymentRun(input); }
    catch { throw new UnprocessableEntityException({ code:'PAYMENT_RUN_INVALID' }); }
    const request = run;
    return withXpAuthorityRead(this.prisma, context.auth, async ({tx, auth}) => {
      if (!['finance.payment.view','finance.payment.submit'].every(p => auth.permissions.includes(p))) {
        throw new ForbiddenException({code:'PERMISSION_DENIED'});
      }
      await this.access.assertAccess(auth, projectId, tx);
      const scoped = { ...context, auth };
      return executePaymentRun(request, {
        validateScope: async member => {
          const row = await this.visible(auth, member.paymentId, tx);
          if (row.projectId !== projectId || row.paymentDirection !== 'OUTBOUND' || row.currencyCode !== 'THB') {
            throw new UnprocessableEntityException({code:'PAYMENT_RUN_MEMBER_INVALID'});
          }
        },
        claim: r => this.claimReplay(tx, auth, r.actionKey, 'PAYMENT_RUN_SUBMIT', projectId,
          ['PAYMENT_RUN_V1',r.workflowCode,r.members.map(m => [m.paymentId,m.expectedReviewPin])], 'PROJECT'),
        submit: (member, actionKey) => this.submitWithin(tx, scoped, member.paymentId, request.workflowCode, actionKey, member.expectedReviewPin, false),
        read: member => this.visible(auth, member.paymentId, tx),
        audit: async (r, rows) => {
          await this.audit.record({...scoped,entityType:'PROJECT',entityId:projectId,action:'PAYMENT_RUN_SUBMIT',
            newValues:{actionKey:r.actionKey,workflowCode:r.workflowCode,members:rows.map(row=>({paymentId:row.id,approvalInstanceId:row.approvalInstanceId}))}},tx);
        },
      });
    });
  }

  // Recent persisted submission groups, not settlement or bank transfer records.
  async supplierEvidence(context:AuditContext,projectId:string,invoiceId:string) {
    return withXpAuthorityRead(this.prisma,context.auth,async({tx,auth})=>{
      if(!['finance.ap.view','finance.payment.view'].every(p=>auth.permissions.includes(p)))throw new ForbiddenException({code:'PERMISSION_DENIED'});
      await this.access.assertAccess(auth,projectId,tx);
      const target=await tx.supplierInvoice.findFirst({where:{id:invoiceId,companyId:auth.companyId,projectId,state:'APPROVED',currencyCode:'THB'},
        select:{id:true,companyId:true,projectId:true,supplierId:true,currencyCode:true,state:true,totalAmount:true,
          paymentAllocations:{where:approvedInvoicePaymentWhere,take:1001,select:{allocatedAmount:true}}}});
      if(!target)throw this.notFound();
      const [source]=await tx.$queryRaw<Array<{allowed:boolean}>>`
        SELECT public.xp_finance_invoice_legacy_allowed(${target.id}::uuid,${auth.companyId}::uuid,${projectId}::uuid,${target.supplierId}::uuid) AS allowed
      `;
      if(source?.allowed!==true)throw this.notFound();
      const rows=await tx.supplierPaymentAllocation.findMany({where:{supplierInvoiceId:target.id},take:1001,orderBy:{id:'asc'},
        select:{id:true,supplierInvoiceId:true,allocatedAmount:true,payment:{select:{id:true,companyId:true,projectId:true,supplierId:true,paymentDirection:true,currencyCode:true,state:true,amount:true,paymentNumber:true,cancelledAt:true}}}});
      try{
        // Independently read the same approved-allocation projection used by AP,
        // inside the existing fenced transaction. Never compare separate snapshots.
        if(target.paymentAllocations.length>1000)throw Error('SUPPLIER_PAYMENT_EVIDENCE_INVALID');
        const approvedAllocated=target.paymentAllocations.reduce((sum,row)=>sum.plus(row.allocatedAmount),new Prisma.Decimal(0));
        return supplierPaymentEvidence({...target,approvedAllocated},rows);
      }catch{throw new ConflictException({code:'SUPPLIER_PAYMENT_EVIDENCE_INVALID',detail:'Stored supplier allocation evidence cannot be reconciled.'});}
    });
  }

  async recentRuns(context: AuditContext, projectId: string, rawAfter?:unknown) {
    let after:string|undefined;
    try{after=paymentRunCursor(rawAfter);}catch{throw new UnprocessableEntityException({code:'PAYMENT_RUN_CURSOR_INVALID'});}
    return withXpAuthorityRead(this.prisma, context.auth, async ({tx,auth}) => {
      if (!auth.permissions.includes('finance.payment.view')) throw new ForbiddenException({code:'PERMISSION_DENIED'});
      await this.access.assertAccess(auth,projectId,tx);
      const scope={companyId:auth.companyId,entityType:'PROJECT',entityId:projectId,action:'PAYMENT_RUN_SUBMIT'};
      const readPage=()=>readRunPage(after,{
        anchor:async id=>!!await tx.auditLog.findFirst({where:{...scope,id},select:{id:true}}),
        read:(cursor,take)=>tx.auditLog.findMany({
          where:scope,orderBy:[{occurredAt:'desc'},{id:'desc'}],take,
          ...(cursor===undefined?{}:{cursor:{id:cursor},skip:1}),
          select:{id:true,actorUserId:true,occurredAt:true,newValues:true},
        }),
      });
      let result;
      try{result=await readPage();}catch(e){
        if(e instanceof Error&&e.message==='PAYMENT_RUN_CURSOR_UNAVAILABLE')throw this.notFound();
        if(e instanceof Error&&e.message==='PAYMENT_RUN_PAGE_INVALID')throw new ConflictException({code:'PAYMENT_RUN_EVIDENCE_INVALID'});
        throw e;
      }
      const invalid=()=>new ConflictException({code:'PAYMENT_RUN_EVIDENCE_INVALID',detail:'Stored submission evidence cannot be reconciled.'});
      const runs=[];
      for(const receipt of result.page){
        let run;
        try{run=parseRunAudit(receipt.newValues);}catch{throw invalid();}
        try {
          await verifyPaymentRunReplay(
            {companyId:auth.companyId,projectId,actorUserId:receipt.actorUserId},
            run,
            paymentRunMemberKey,
            query=>tx.financeActionReplay.findMany(query),
          );
        } catch (error) {
          if(error instanceof Error && error.message==='PAYMENT_RUN_REPLAY_EVIDENCE_INVALID')throw invalid();
          throw error;
        }
        const rows=await tx.payment.findMany({
          where:{companyId:auth.companyId,projectId,id:{in:run.members.map(m=>m.paymentId)}},
          select:{id:true,companyId:true,projectId:true,paymentNumber:true,paymentDirection:true,currencyCode:true,amount:true,state:true,approvalInstanceId:true,submittedByUserId:true,
            approvalInstance:{select:{companyId:true,entityType:true,entityId:true,workflow:{select:{workflowCode:true}}}}},
        });
        let members;
        try{members=projectRunReadback(auth.companyId,projectId,receipt.actorUserId,run,rows);}catch{throw invalid();}
        runs.push({id:receipt.id,submittedAt:receipt.occurredAt,workflowCode:run.workflowCode,members});
      }
      return {projectId,runs,hasMore:result.hasMore};
    });
  }

  async approve(
    context: AuditContext,
    paymentId: string,
    actionKey: string,
    comment?: string,
    expectedReviewPin?: string,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        await this.visible(context.auth, paymentId, tx);
        await this.lockPayment(context.auth.companyId, paymentId, tx);
        const current = await this.visible(context.auth, paymentId, tx);
        if (
          await this.claimReplay(
            tx,
            context.auth,
            actionKey,
            'PAYMENT_APPROVE',
            paymentId,
            paymentReviewReplayPayload([comment ?? ''], expectedReviewPin),
          )
        ) {
          return this.visible(context.auth, paymentId, tx);
        }
        if (expectedReviewPin !== undefined && paymentReviewPin(current) !== expectedReviewPin) {
          throw new ConflictException({ code: 'PAYMENT_REVIEW_STALE', detail: 'Payment or approval evidence changed. Reload and review before acting.' });
        }
        this.assertSubmitted(current);
        await this.approvals.approve(
          current.approvalInstanceId!,
          context.auth,
          current.createdByUserId,
          comment,
          async (approvalTx) => {
            const locked = await approvalTx.payment.findUniqueOrThrow({
              where: { id: paymentId },
            });
            await assertPaymentTiming(approvalTx, locked, comment);
            await this.assertAllAllocationsValid(approvalTx, locked);
            // A deposit can be paid after this Payment was sent for approval.
            await this.assertDepositDeducted(approvalTx, locked, 'Reject this payment, deduct the deposit in Supplier Deposits, then raise a payment for the rest.');
            const decision = await this.retainedDecisionEvidence(
              approvalTx,
              current.approvalInstanceId!,
              context.auth.userId,
              'APPROVE',
            );
            await approvalTx.payment.update({
              where: { id: paymentId },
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
            entityType: 'PAYMENT',
            entityId: paymentId,
            action: 'APPROVE',
            newValues: { comment: comment ?? null },
          },
          tx,
        );
        return this.visible(context.auth, paymentId, tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async reject(
    context: AuditContext,
    paymentId: string,
    actionKey: string,
    comment?: string,
    expectedReviewPin?: string,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        await this.visible(context.auth, paymentId, tx);
        await this.lockPayment(context.auth.companyId, paymentId, tx);
        const current = await this.visible(context.auth, paymentId, tx);
        if (
          await this.claimReplay(
            tx,
            context.auth,
            actionKey,
            'PAYMENT_REJECT',
            paymentId,
            paymentReviewReplayPayload([comment ?? ''], expectedReviewPin),
          )
        ) {
          return this.visible(context.auth, paymentId, tx);
        }
        if (expectedReviewPin !== undefined && paymentReviewPin(current) !== expectedReviewPin) {
          throw new ConflictException({ code: 'PAYMENT_REVIEW_STALE', detail: 'Payment or approval evidence changed. Reload and review before acting.' });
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
          tx,
          current.approvalInstanceId!,
          context.auth.userId,
          'REJECT',
        );
        await tx.payment.update({
          where: { id: paymentId },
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
            entityType: 'PAYMENT',
            entityId: paymentId,
            action: 'REJECT',
            newValues: { comment: comment ?? null },
          },
          tx,
        );
        return this.visible(context.auth, paymentId, tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  async cancel(
    context: AuditContext,
    paymentId: string,
    actionKey: string,
    reason: string,
    expectedReviewPin?: string,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        await this.visible(context.auth, paymentId, tx);
        await this.lockPayment(context.auth.companyId, paymentId, tx);
        const current = await this.visible(context.auth, paymentId, tx);
        if (
          await this.claimReplay(
            tx,
            context.auth,
            actionKey,
            'PAYMENT_CANCEL',
            paymentId,
            paymentReviewReplayPayload([reason], expectedReviewPin),
          )
        ) {
          return this.visible(context.auth, paymentId, tx);
        }
        if (expectedReviewPin !== undefined && paymentReviewPin(current) !== expectedReviewPin) {
          throw new ConflictException({ code: 'PAYMENT_REVIEW_STALE', detail: 'Payment or approval evidence changed. Reload and review before acting.' });
        }
        await this.cancelApprovedWithin(tx, context, paymentId, reason);
        return this.visible(context.auth, paymentId, tx);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    ).catch((error: unknown) => {
      if (lostRace(error)) throw new ConflictException({ code: 'PAYMENT_CANCEL_RETRY', detail: 'Another change happened at the same time, so nothing was cancelled. Reload and retry the same request.' });
      throw error;
    });
  }

  /** Caller must already hold the Payment row lock and have checked its scope. */
  async cancelApprovedWithin(tx: Prisma.TransactionClient, context: AuditContext, paymentId: string, reason: string) {
    const current = await tx.payment.findFirst({ where: { id: paymentId, companyId: context.auth.companyId }, select: { state: true } });
    if (current?.state !== 'APPROVED') {
      throw new ConflictException({
        code: 'PAYMENT_NOT_APPROVED',
        detail: 'Only an approved Payment can be cancelled.',
      });
    }
    // Capture the exact approved revision while the Payment row is
    // locked. Historical tax evidence must not reconstruct a revision
    // from a caller-supplied timestamp after cancellation.
    const prior = await tx.$queryRaw<{ updatedAtExact: string }[]>`
      SELECT to_char(updated_at AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAtExact"
      FROM payments WHERE id=${paymentId}::uuid
        AND company_id=${context.auth.companyId}::uuid AND state='APPROVED'
    `;
    if (prior.length !== 1 || !prior[0]?.updatedAtExact) {
      throw new ConflictException({ code: 'PAYMENT_CANCELLATION_SOURCE_HOLD' });
    }
    await assertPaymentNotSent(tx, context.auth.companyId, paymentId);
    if (await tx.paymentCheque.count({ where: { paymentId, state: { notIn: ['RETURNED', 'CANCELLED'] } } })) {
      throw new ConflictException({ code: 'PAYMENT_LIVE_CHEQUE_EXISTS',
        detail: 'This payment has an active or cleared cheque. Record the cheque as returned or cancelled instead.' });
    }
    const deductions = await tx.supplierAdvanceEvent.findMany({ where: { companyId: context.auth.companyId, advance: { paymentId } }, select: { id: true } });
    if (await tx.ledgerEntry.count({ where: { companyId: context.auth.companyId, journalId: { not: null }, OR: [{ sourceId: paymentId, kind: { in: ['DEPOSIT_PAID', 'SUBCONTRACTOR_PAID'] } },
      { sourceId: { in: deductions.map(row => row.id) }, kind: { in: ['DEPOSIT_DEDUCTED', 'DEPOSIT_REFUNDED'] } }] } })) {
      throw new ConflictException({ code: 'PAYMENT_IN_LEDGER', detail: 'This payment is already in the accounts, so it cannot be cancelled here.' });
    }
    const now = new Date();
    await tx.payment.update({
      where: { id: paymentId },
      data: {
        state: 'CANCELLED',
        cancelledByUserId: context.auth.userId,
        cancelledAt: now,
        cancellationReason: reason.trim(),
      },
    });
    await this.audit.record(
      {
        ...context,
        entityType: 'PAYMENT',
        entityId: paymentId,
        action: 'CANCEL',
        oldValues: { state: 'APPROVED', updatedAtExact: prior[0].updatedAtExact },
        newValues: { reason: reason.trim() },
      },
      tx,
    );
  }

  private async assertNotFixed(tx: Prisma.TransactionClient, paymentId: string) {
    if (await tx.supplierAdvance.count({ where: { paymentId } })) throw new ConflictException({ code: 'PAYMENT_IS_ADVANCE',
      detail: 'This payment is a supplier deposit. Its amount is fixed and bills are deducted from Supplier Deposits.' });
    if (await tx.paymentPlanInstalment.count({ where: { paymentId } })) throw new ConflictException({ code: 'PAYMENT_IS_INSTALMENT',
      detail: 'This payment is an agreed instalment. Its amount and bill are fixed by the approved plan.' });
  }

  // Owner rule ACC03.3: a bill on hold is not paid. Call while holding the Payment row lock.
  async assertNoInvoiceHeld(tx: Prisma.TransactionClient, companyId: string, paymentId: string) {
    const bills = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id::text AS id FROM supplier_invoices WHERE company_id=${companyId}::uuid
        AND id IN (SELECT supplier_invoice_id FROM supplier_payment_allocations WHERE payment_id=${paymentId}::uuid)
      ORDER BY id FOR UPDATE`;
    for (const bill of bills) await assertInvoiceNotHeld(tx, companyId, bill.id);
  }

  // Owner rule ACC10: this kind of deposit is deducted on the first settlement.
  private async assertDepositDeducted(tx: Prisma.TransactionClient, payment: { id: string; companyId: string; projectId: string; supplierId: string | null },
    remedy = 'Deduct it in Supplier Deposits, then pay the rest.') {
    if (!payment.supplierId) return;
    const due = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT a.id FROM supplier_advances a JOIN payments p ON p.id=a.payment_id AND p.state='APPROVED'
      WHERE a.company_id=${payment.companyId}::uuid AND a.project_id=${payment.projectId}::uuid AND a.supplier_id=${payment.supplierId}::uuid AND a.recovery='FIRST_BILL'
        AND a.amount-a.refunded_amount>(SELECT coalesce(sum(x.allocated_amount),0) FROM supplier_payment_allocations x WHERE x.payment_id=p.id)
        AND EXISTS(SELECT 1 FROM supplier_payment_allocations n WHERE n.payment_id=${payment.id}::uuid AND (a.purchase_order_id IS NULL OR EXISTS(
          SELECT 1 FROM supplier_invoice_items i JOIN purchase_order_lines l ON l.id=i.purchase_order_line_id
          WHERE i.supplier_invoice_id=n.supplier_invoice_id AND l.purchase_order_id=a.purchase_order_id)))
      LIMIT 1`;
    if (due.length) throw new ConflictException({ code: 'PAYMENT_DEPOSIT_NOT_DEDUCTED',
      detail: 'This supplier still holds a deposit that must be deducted first. ' + remedy });
  }

  // Owner rule ACC11.2: while an approved plan is live, its bill is paid by its agreed instalments.
  private async assertPlanFollowed(tx: Prisma.TransactionClient, paymentId: string) {
    if (await tx.supplierPaymentAllocation.count({ where: { paymentId, supplierInvoice: { paymentPlans: { some: { state: 'APPROVED' } } }, payment: { planInstalment: { is: null } } } })
        || await tx.subcontractPaymentAllocation.count({ where: { paymentId, subcontractCertification: { paymentPlans: { some: { state: 'APPROVED' } } }, payment: { planInstalment: { is: null } } } })) {
      throw new ConflictException({ code: 'PAYMENT_PLAN_APPLIES', detail: 'This bill or certificate has an approved instalment plan. Pay it from Instalment Plans, or close the plan first.' });
    }
  }

  private async assertAllAllocationsValid(
    tx: Prisma.TransactionClient,
    payment: {
      id: string;
      companyId: string;
      projectId: string;
      paymentDirection: string;
      supplierId: string | null;
      customerId: string | null;
      subcontractorId: string | null;
      amount: Prisma.Decimal;
      currencyCode: string;
    },
  ) {
    const [supplier, client, subcontract] = await Promise.all([
      tx.supplierPaymentAllocation.findMany({
        where: { paymentId: payment.id },
        orderBy: { supplierInvoiceId: 'asc' },
      }),
      tx.clientReceiptAllocation.findMany({
        where: { paymentId: payment.id },
        orderBy: { clientInvoiceId: 'asc' },
      }),
      tx.subcontractPaymentAllocation.findMany({
        where: { paymentId: payment.id },
        orderBy: { subcontractCertificationId: 'asc' },
      }),
    ]);
    const allocations = [
      ...supplier.map((x) => ({
        type: 'SUPPLIER_INVOICE' as const,
        id: x.supplierInvoiceId,
        amount: x.allocatedAmount,
      })),
      ...client.map((x) => ({
        type: 'CLIENT_INVOICE' as const,
        id: x.clientInvoiceId,
        amount: x.allocatedAmount,
      })),
      ...subcontract.map((x) => ({
        type: 'SUBCONTRACT_CERTIFICATION' as const,
        id: x.subcontractCertificationId,
        amount: x.allocatedAmount,
      })),
    ].sort((a, b) => (a.type + a.id).localeCompare(b.type + b.id));

    const total = allocations.reduce(
      (sum, allocation) => sum.plus(allocation.amount),
      new Prisma.Decimal(0),
    );
    if (total.greaterThan(payment.amount)) {
      throw new ConflictException({
        code: 'PAYMENT_ALLOCATION_EXCEEDS_PAYMENT',
        detail: 'Cumulative allocations cannot exceed the Payment amount.',
      });
    }

    for (const allocation of allocations) {
      await this.assertTargetCapacity(
        tx,
        payment,
        allocation.type,
        allocation.id,
        allocation.amount,
        payment.id,
      );
    }
  }

  async assertTargetCapacity(
    tx: Prisma.TransactionClient,
    payment: {
      id: string;
      companyId: string;
      projectId: string;
      paymentDirection: string;
      supplierId: string | null;
      customerId: string | null;
      subcontractorId: string | null;
      amount: Prisma.Decimal;
      currencyCode: string;
    },
    targetType: PaymentAllocationTarget,
    targetId: string,
    amount: Prisma.Decimal,
    currentPaymentId?: string,
  ) {
    if (targetType === 'SUPPLIER_INVOICE') {
      await tx.$queryRawUnsafe(
        'SELECT "id" FROM "supplier_invoices" WHERE "id"=$1::uuid AND "company_id"=$2::uuid AND "project_id"=$3::uuid FOR UPDATE',
        targetId, payment.companyId, payment.projectId,
      );
      const target = await tx.supplierInvoice.findFirst({
        where: { id: targetId, companyId: payment.companyId, projectId: payment.projectId },
      });
      if (
        !target ||
        target.companyId !== payment.companyId ||
        target.projectId !== payment.projectId ||
        target.state !== 'APPROVED' ||
        target.currencyCode !== payment.currencyCode ||
        payment.paymentDirection !== 'OUTBOUND' ||
        !payment.supplierId ||
        target.supplierId !== payment.supplierId
      ) {
        throw new UnprocessableEntityException({
          code: 'PAYMENT_SUPPLIER_TARGET_INVALID',
          detail:
            'Supplier allocation requires an approved same-Company, same-Project, same-Supplier invoice in base currency.',
        });
      }
      await assertInvoiceNotHeld(tx, payment.companyId, targetId);
      const [source] = await tx.$queryRaw<Array<{ allowed: boolean }>>`
        SELECT public.xp_finance_invoice_legacy_allowed(
          ${target.id}::uuid,${payment.companyId}::uuid,${payment.projectId}::uuid,${payment.supplierId}::uuid
        ) AS allowed
      `;
      if (source?.allowed !== true) {
        throw new UnprocessableEntityException({
          code: 'PAYMENT_SUPPLIER_TARGET_INVALID',
          detail: 'Supplier allocation requires an eligible single-Project invoice source.',
        });
      }
      const rows = await tx.supplierPaymentAllocation.findMany({
        where: {
          supplierInvoiceId: targetId,
          payment: {
            state: { in: ['DRAFT', 'SUBMITTED', 'APPROVED'] },
            ...(currentPaymentId
              ? { id: { not: currentPaymentId } }
              : {}),
          },
        },
        select: { allocatedAmount: true },
      });
      const reserved = rows.reduce(
        (sum, row) => sum.plus(row.allocatedAmount),
        new Prisma.Decimal(0),
      );
      if (reserved.plus(amount).greaterThan(target.totalAmount)) {
        this.targetCeiling();
      }
      return;
    }

    if (targetType === 'CLIENT_INVOICE') {
      await tx.$queryRawUnsafe(
        'SELECT "id" FROM "client_invoices" WHERE "id"=$1::uuid AND "company_id"=$2::uuid AND "project_id"=$3::uuid FOR UPDATE',
        targetId, payment.companyId, payment.projectId,
      );
      const target = await tx.clientInvoice.findFirst({
        where: { id: targetId, companyId: payment.companyId, projectId: payment.projectId },
        include: clientReceiptEvidence,
      });
      const audits = target?.state === 'ISSUED'
        ? (await receiptAudits(tx, payment.companyId, [target.id])).get(target.id) ?? []
        : [];
      const verified = target?.state === 'ISSUED'
        ? (await verifiedBillingConfirmationIds(tx, payment.companyId, payment.projectId, [target.id])).has(target.id)
        : false;
      if (!target || !eligibleClientReceiptTarget({ ...target, billingConfirmationVerified: verified, billingIssuanceAudits: audits }, payment)) {
        throw new UnprocessableEntityException({
          code: 'PAYMENT_CLIENT_TARGET_INVALID',
          detail:
            'Client allocation requires an eligible approved or evidence-bound issued same-Company, same-Project, same-Customer invoice in THB.',
        });
      }
      const rows = await tx.clientReceiptAllocation.findMany({
        where: {
          clientInvoiceId: targetId,
          payment: {
            state: { in: ['DRAFT', 'SUBMITTED', 'APPROVED'] },
            ...(currentPaymentId
              ? { id: { not: currentPaymentId } }
              : {}),
          },
        },
        select: { allocatedAmount: true },
      });
      const reserved = rows.reduce(
        (sum, row) => sum.plus(row.allocatedAmount),
        new Prisma.Decimal(0),
      );
      if (reserved.plus(amount).greaterThan(target.totalAmount)) {
        this.targetCeiling();
      }
      return;
    }

    await tx.$queryRawUnsafe(
      'SELECT "id" FROM "subcontract_certifications" WHERE "id"=$1::uuid AND "company_id"=$2::uuid AND "project_id"=$3::uuid FOR UPDATE',
      targetId, payment.companyId, payment.projectId,
    );
    const target = await tx.subcontractCertification.findFirst({
      where: { id: targetId, companyId: payment.companyId, projectId: payment.projectId },
      include: { agreement: { select: { subcontractorId: true } } },
    });
    if (
      !target ||
      target.companyId !== payment.companyId ||
      target.projectId !== payment.projectId ||
      target.state !== 'APPROVED' ||
      target.reversedAt ||
      !target.netCertifiedAmount ||
      target.currencyCode !== payment.currencyCode ||
      payment.paymentDirection !== 'OUTBOUND' ||
      !payment.subcontractorId ||
      target.agreement.subcontractorId !== payment.subcontractorId
    ) {
      throw new UnprocessableEntityException({
        code: 'PAYMENT_SUBCONTRACT_TARGET_INVALID',
        detail:
          'Subcontract allocation requires an approved active same-Project certification for the Payment subcontractor in Company base currency.',
      });
    }
    const rows = await tx.subcontractPaymentAllocation.findMany({
      where: {
        subcontractCertificationId: targetId,
        payment: {
          state: { in: ['DRAFT', 'SUBMITTED', 'APPROVED'] },
          ...(currentPaymentId
            ? { id: { not: currentPaymentId } }
            : {}),
        },
      },
      select: { allocatedAmount: true },
    });
    const reserved = rows.reduce(
      (sum, row) => sum.plus(row.allocatedAmount),
      new Prisma.Decimal(0),
    );
    if (reserved.plus(amount).greaterThan(target.netCertifiedAmount)) {
      this.targetCeiling();
    }
  }

  private async assertCounterparty(
    db: Db,
    companyId: string,
    projectId: string,
    input: Pick<
      PaymentDraftInput,
      'direction' | 'supplierId' | 'customerId' | 'subcontractorId'
    >,
  ) {
    const project = await db.project.findFirst({
      where: { id: projectId, companyId, isActive: true },
      select: { id: true },
    });
    if (!project) throw this.notFound();

    if (input.direction === 'INBOUND') {
      if (!input.customerId || input.supplierId || input.subcontractorId) {
        this.counterpartyInvalid();
      }
      const customer = await db.customer.findFirst({
        where: { id: input.customerId, companyId, isActive: true },
        select: { id: true },
      });
      if (!customer) this.counterpartyInvalid();
      return;
    }

    const count =
      Number(Boolean(input.supplierId)) +
      Number(Boolean(input.subcontractorId));
    if (count !== 1 || input.customerId) this.counterpartyInvalid();

    if (input.supplierId) {
      const supplier = await db.supplier.findFirst({
        where: { id: input.supplierId, companyId, isActive: true },
        select: { id: true },
      });
      if (!supplier) this.counterpartyInvalid();
    } else {
      const subcontractor = await db.subcontractor.findFirst({
        where: { id: input.subcontractorId!, companyId, isActive: true },
        select: { id: true },
      });
      if (!subcontractor) this.counterpartyInvalid();
    }
  }

  private async totalAllocated(db: Db, paymentId: string) {
    const [supplier, client, subcontract] = await Promise.all([
      db.supplierPaymentAllocation.aggregate({
        where: { paymentId },
        _sum: { allocatedAmount: true },
      }),
      db.clientReceiptAllocation.aggregate({
        where: { paymentId },
        _sum: { allocatedAmount: true },
      }),
      db.subcontractPaymentAllocation.aggregate({
        where: { paymentId },
        _sum: { allocatedAmount: true },
      }),
    ]);
    return new Prisma.Decimal(0)
      .plus(supplier._sum.allocatedAmount ?? 0)
      .plus(client._sum.allocatedAmount ?? 0)
      .plus(subcontract._sum.allocatedAmount ?? 0);
  }

  private async visible(
    auth: AuthenticatedUserContext,
    paymentId: string,
    db: Db,
  ) {
    const row = await db.payment.findFirst({
      where: { id: paymentId, companyId: auth.companyId },
      include: this.include(),
    });
    if (!row) throw this.notFound();
    await this.access.assertAccess(auth, row.projectId, db);
    return row;
  }

  private include() {
    return {
      project: {
        select: {
          id: true,
          projectCode: true,
          projectName: true,
          isActive: true,
        },
      },
      supplier: {
        select: { id: true, supplierCode: true, supplierName: true },
      },
      customer: {
        select: { id: true, customerCode: true, customerName: true },
      },
      subcontractor: {
        select: {
          id: true,
          subcontractorCode: true,
          subcontractorName: true,
        },
      },
      createdBy: { select: { id: true, displayName: true } },
      submittedBy: { select: { id: true, displayName: true } },
      approvedBy: { select: { id: true, displayName: true } },
      rejectedBy: { select: { id: true, displayName: true } },
      cancelledBy: { select: { id: true, displayName: true } },
      supplierAllocations: {
        include: {
          supplierInvoice: {
            select: {
              id: true,
              supplierInvoiceNumber: true,
              supplierReference: true,
              totalAmount: true,
              state: true,
            },
          },
        },
        orderBy: { createdAt: 'asc' as const },
      },
      clientAllocations: {
        include: {
          clientInvoice: {
            select: {
              id: true,
              clientInvoiceNumber: true,
              totalAmount: true,
              state: true,
            },
          },
        },
        orderBy: { createdAt: 'asc' as const },
      },
      subcontractAllocations: {
        include: {
          subcontractCertification: {
            select: {
              id: true,
              certificationNumber: true,
              netCertifiedAmount: true,
              state: true,
              reversedAt: true,
            },
          },
        },
        orderBy: { createdAt: 'asc' as const },
      },
      approvalInstance: {
        include: {
          workflow: {
            select: { workflowCode: true, workflowName: true },
          },
          actions: {
            orderBy: [
              { paymentDecisionOrder: 'asc' as const },
              { actionAt: 'asc' as const },
              { id: 'asc' as const },
            ],
            select: {
              id: true,
              action: true,
              actionAt: true,
              comment: true,
              actionByUser: {
                select: { id: true, displayName: true },
              },
              approvalStep: {
                select: {
                  id: true,
                  stepNo: true,
                  stepName: true,
                  requiredApprovals: true,
                },
              },
            },
          },
        },
      },
    };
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
        paymentDecisionOrder: { not: null },
      },
      orderBy: [
        { paymentDecisionOrder: 'desc' },
        { actionAt: 'desc' },
        { id: 'desc' },
      ],
      select: {
        actionByUserId: true,
        actionAt: true,
        comment: true,
      },
    });
  }

  private async lockPayment(
    companyId: string,
    paymentId: string,
    tx: Prisma.TransactionClient,
  ) {
    await tx.$queryRawUnsafe(
      'SELECT "id" FROM "payments" WHERE "id"=$1::uuid AND "company_id"=$2::uuid FOR UPDATE',
      paymentId,
      companyId,
    );
  }

  private async claimReplay(
    tx: Prisma.TransactionClient,
    auth: AuthenticatedUserContext,
    key: string,
    actionType: string,
    entityId: string,
    payload: unknown[],
    entityType: 'PAYMENT' | 'PROJECT' = 'PAYMENT',
  ) {
    const payloadHash = createHash('sha256')
      .update(JSON.stringify(payload))
      .digest('hex');
    const where = {
      companyId_userId_actionKey: {
        companyId: auth.companyId,
        userId: auth.userId,
        actionKey: key,
      },
    } as const;
    const matches = (row: {
      actionType: string;
      entityType: string;
      entityId: string;
      payloadHash: string;
    }) =>
      row.actionType === actionType &&
      row.entityType === entityType &&
      row.entityId === entityId &&
      row.payloadHash === payloadHash;

    const existing = await tx.financeActionReplay.findUnique({ where });
    if (existing) {
      if (!matches(existing)) this.replayConflict();
      return true;
    }
    const inserted = await tx.financeActionReplay.createMany({
      data: [
        {
          companyId: auth.companyId,
          userId: auth.userId,
          actionKey: key,
          actionType,
          entityType,
          entityId,
          payloadHash,
        },
      ],
      skipDuplicates: true,
    });
    if (inserted.count === 1) return false;
    const raced = await tx.financeActionReplay.findUnique({ where });
    if (!raced || !matches(raced)) this.replayConflict();
    return true;
  }

  private payloadHash(projectId: string, input: PaymentDraftInput) {
    return createHash('sha256')
      .update(
        JSON.stringify({
          projectId,
          direction: input.direction,
          paymentDate: input.paymentDate.toISOString().slice(0, 10),
          supplierId: input.supplierId ?? null,
          customerId: input.customerId ?? null,
          subcontractorId: input.subcontractorId ?? null,
          amount: input.amount.toFixed(2),
          paymentMethod: input.paymentMethod?.trim() || null,
          reference: input.reference?.trim() || null,
        }),
      )
      .digest('hex');
  }

  private async ensureSequence(tx: Prisma.TransactionClient, companyId: string) {
    await tx.numberSequence.createMany({
      data: [
        {
          companyId,
          entityType: 'PAYMENT',
          sequenceCode: 'PAYMENT',
          formatTemplate: 'PAYYYMM-###',
          resetRule: 'MONTHLY',
          nextValue: 1,
        },
      ],
      skipDuplicates: true,
    });
  }

  private assertDirection(value: string): asserts value is PaymentDirection {
    if (value !== 'OUTBOUND' && value !== 'INBOUND') {
      throw new UnprocessableEntityException({
        code: 'PAYMENT_DIRECTION_INVALID',
        detail: 'Payment direction must be OUTBOUND or INBOUND.',
      });
    }
  }

  private assertTargetType(
    value: string,
  ): asserts value is PaymentAllocationTarget {
    if (
      ![
        'SUPPLIER_INVOICE',
        'CLIENT_INVOICE',
        'SUBCONTRACT_CERTIFICATION',
      ].includes(value)
    ) {
      throw new UnprocessableEntityException({
        code: 'PAYMENT_TARGET_TYPE_INVALID',
        detail: 'Unsupported Payment allocation target type.',
      });
    }
  }

  private assertAmount(amount: Prisma.Decimal) {
    if (!amount.isPositive() || amount.decimalPlaces() > 2) {
      throw new UnprocessableEntityException({
        code: 'PAYMENT_AMOUNT_INVALID',
        detail:
          'Payment amounts must be positive with at most two decimal places.',
      });
    }
  }

  private assertNumberPeriod(paymentNumber: string, paymentDate: Date) {
    const yy = String(paymentDate.getUTCFullYear()).slice(-2);
    const mm = String(paymentDate.getUTCMonth() + 1).padStart(2, '0');
    if (!paymentNumber.startsWith('PAY' + yy + mm + '-')) {
      throw new ConflictException({
        code: 'PAYMENT_NUMBER_PERIOD_MISMATCH',
        detail:
          'Payment date must remain within the month and year encoded in the immutable Payment number.',
      });
    }
  }

  private assertDraft(state: string) {
    if (state !== 'DRAFT') {
      throw new ConflictException({
        code: 'PAYMENT_NOT_DRAFT',
        detail:
          'Only a Draft Payment can be edited, allocated, or submitted.',
      });
    }
  }

  private assertSubmitted(row: {
    state: string;
    approvalInstanceId: string | null;
  }) {
    if (row.state !== 'SUBMITTED' || !row.approvalInstanceId) {
      throw new ConflictException({
        code: 'PAYMENT_NOT_SUBMITTED',
        detail: 'This Payment is not awaiting an approval action.',
      });
    }
  }

  private counterpartyInvalid(): never {
    throw new UnprocessableEntityException({
      code: 'PAYMENT_COUNTERPARTY_INVALID',
      detail:
        'INBOUND Payments require exactly one Customer; OUTBOUND Payments require exactly one Supplier or Subcontractor.',
    });
  }

  private targetCeiling(): never {
    throw new ConflictException({
      code: 'PAYMENT_TARGET_OUTSTANDING_EXCEEDED',
      detail:
        'Cumulative active allocations cannot exceed the target outstanding approved amount.',
    });
  }

  private replayConflict(): never {
    throw new ConflictException({
      code: 'IDEMPOTENCY_KEY_REUSED',
      detail:
        'This action key is already paired with a different Finance action, record, or payload.',
    });
  }

  private notFound() {
    return new NotFoundException({
      code: 'PAYMENT_NOT_FOUND',
      detail:
        'Payment was not found or is outside your authorized scope.',
    });
  }
}
