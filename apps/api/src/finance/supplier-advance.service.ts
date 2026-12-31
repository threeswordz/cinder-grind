import { createHash } from 'node:crypto';

import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import { DocumentsService } from '../documents/documents.service';
import { openableEvidence, visibleEvidenceEvents } from './finance-evidence-access';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { chequeInvalid as invalid } from './payment-cheque-contract';
import { PaymentService } from './payment.service';
import { advanceActions, type AdvanceAction, type AdvanceCommand, type AdvanceEvidence, type AdvanceInput } from './supplier-advance-contract';

type Tx = Prisma.TransactionClient;
type Auth = AuthenticatedUserContext;
type Context = { auth: Auth; correlationId?: string };
const view = 'finance.advance.view', confirm = 'finance.advance.confirm', manage = 'finance.advance.manage', request = 'finance.advance.request';
const person = { select: { id: true, displayName: true } } as const;
const include = {
  supplier: { select: { id: true, supplierCode: true, supplierName: true } }, purchaseOrder: { select: { id: true, poNumber: true } },
  requestedBy: person, confirmedBy: person,
  payment: { select: { id: true, paymentNumber: true, state: true, paymentDate: true, supplierAllocations: { orderBy: { createdAt: 'asc' },
    select: { allocatedAmount: true, supplierInvoice: { select: { id: true, supplierInvoiceNumber: true, supplierReference: true } } } } } },
  events: { orderBy: { version: 'asc' }, select: { id: true, version: true, action: true, amount: true, occurredOn: true, note: true, evidence: true, recordedAt: true, actor: person,
    supplierInvoice: { select: { supplierInvoiceNumber: true } } } },
} satisfies Prisma.SupplierAdvanceInclude;
type Row = Prisma.SupplierAdvanceGetPayload<{ include: typeof include }>;
const zero = new Prisma.Decimal(0);
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict = (code: string, detail: string): never => { throw new ConflictException({ code, detail }); };
const denied = (code: string, detail: string): never => { throw new ForbiddenException({ code, detail }); };
const missing = (): never => { throw new NotFoundException({ code: 'SUPPLIER_ADVANCE_NOT_FOUND' }); };
const deducted = (row: Row) => (row.payment?.supplierAllocations ?? []).reduce((sum, item) => sum.plus(item.allocatedAmount), zero);
const present = (row: Row) => {
  const paid = row.payment?.state === 'APPROVED', used = paid ? deducted(row) : zero;
  return { ...row, paid, deductedAmount: used, remainingAmount: paid ? row.amount.minus(used).minus(row.refundedAmount) : zero };
};

@Injectable()
export class SupplierAdvanceService {
  constructor(private readonly prisma: PrismaService, private readonly access: ProjectAccessService, private readonly audit: AuditService,
    private readonly payments: PaymentService, private readonly documents: DocumentsService) {}

  private async within<T>(auth: Auth, required: readonly string[], work: (tx: Tx, auth: Auth) => Promise<T>) {
    try {
      return await withXpAuthorityRead(this.prisma, auth, async ({ tx, auth: live }) => {
        if (![view, ...required].every(code => live.permissions.includes(code))) throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
        return work(tx, live);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2034' || error.code === 'P2002' ||
          error.code === 'P2010' && ['40001', '40P01'].includes(String(error.meta?.code)))) {
        return conflict('SUPPLIER_ADVANCE_RETRY', 'Another change happened at the same time. Reload and retry the same request.');
      }
      throw error;
    }
  }
  private async visible(tx: Tx, auth: Auth, row: Row) {
    const events = await visibleEvidenceEvents(this.documents, tx, auth, row.projectId, { entityType: 'PROJECT', entityId: row.projectId }, row.events);
    return { ...row, events };
  }

  private async find(tx: Tx, auth: Auth, id: string) {
    const row = await tx.supplierAdvance.findFirst({ where: { id, companyId: auth.companyId }, include });
    if (!row) return missing();
    await this.access.assertAccess(auth, row.projectId, tx);
    return this.visible(tx, auth, row);
  }
  private async replayed(tx: Tx, auth: Auth, requestKey: string, bodyDigest: string) {
    const event = await tx.supplierAdvanceEvent.findUnique({ where: { companyId_actorUserId_requestKey: { companyId: auth.companyId, actorUserId: auth.userId, requestKey } } });
    if (!event) return null;
    if (event.bodyDigest !== bodyDigest) return conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different deposit action.');
    return present(await this.find(tx, auth, event.advanceId));
  }

  async projects(auth: Auth) {
    return this.within(auth, [], async (tx, live) => tx.project.findMany({ where: await this.access.scopeWhere(live, tx),
      select: { id: true, projectCode: true, projectName: true }, orderBy: { projectCode: 'asc' } }));
  }
  async list(auth: Auth, projectId: string) {
    return this.within(auth, [], async (tx, live) => {
      await this.access.assertAccess(live, projectId, tx);
      const scope = { companyId: live.companyId, projectId };
      const rows = await tx.supplierAdvance.findMany({ where: scope, include, orderBy: { createdAt: 'desc' }, take: 200 });
      const suppliers = [...new Set(rows.map(row => row.supplierId))];
      const bills = live.permissions.includes(manage) && suppliers.length ? await tx.supplierInvoice.findMany({ where: { ...scope, supplierId: { in: suppliers }, state: 'APPROVED' },
        select: { id: true, supplierId: true, supplierInvoiceNumber: true, supplierReference: true, invoiceDate: true, totalAmount: true,
          paymentAllocations: { where: { payment: { state: { in: ['DRAFT', 'SUBMITTED', 'APPROVED'] } } }, select: { allocatedAmount: true } } },
        orderBy: [{ invoiceDate: 'asc' }, { id: 'asc' }], take: 1000 }) : [];
      const canRequest = live.permissions.includes(request);
      return { advances: await Promise.all(rows.map(async row => present(await this.visible(tx, live, row)))),
        bills: bills.map(({ paymentAllocations, ...bill }) => ({ ...bill, availableAmount: paymentAllocations.reduce((left, item) => left.minus(item.allocatedAmount), bill.totalAmount) }))
          .filter(bill => bill.availableAmount.gt(0)),
        suppliers: canRequest ? await tx.supplier.findMany({ where: { companyId: live.companyId, isActive: true }, select: { id: true, supplierCode: true, supplierName: true }, orderBy: { supplierCode: 'asc' } }) : [],
        purchaseOrders: canRequest ? await tx.purchaseOrder.findMany({ where: { ...scope, ...this.openOrder }, select: { id: true, supplierId: true, poNumber: true }, orderBy: { poNumber: 'asc' } }) : [] };
    });
  }
  private readonly openOrder = { scopeKind: 'SINGLE_PROJECT', cancelledAt: null, approvalInstance: { is: { approvalState: 'APPROVED' } } } satisfies Prisma.PurchaseOrderWhereInput;

  async create(context: Context, projectId: string, input: AdvanceInput) {
    const bodyDigest = digest(['REQUEST', projectId, input]);
    return this.within(context.auth, [request], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return prior;
      await this.access.assertAccess(auth, projectId, tx);
      const supplier = await tx.supplier.findFirst({ where: { id: input.supplierId, companyId: auth.companyId, isActive: true }, select: { id: true } });
      if (!supplier) invalid('supplierId', 'Choose an active supplier.');
      if (input.purchaseOrderId && !await tx.purchaseOrder.findFirst({ where: { id: input.purchaseOrderId, companyId: auth.companyId, projectId, supplierId: input.supplierId, ...this.openOrder }, select: { id: true } })) {
        invalid('purchaseOrderId', 'Choose an approved purchase order for this supplier and project.');
      }
      const files = await this.evidence(tx, auth, projectId, input.evidence);
      const { baseCurrencyCode } = await tx.company.findUniqueOrThrow({ where: { id: auth.companyId }, select: { baseCurrencyCode: true } });
      const { requestKey, evidence: _evidence, ...facts } = input;
      // An approved purchase order already carries the agreement; without one it must be confirmed first.
      const row = await tx.supplierAdvance.create({ data: { ...facts, companyId: auth.companyId, projectId, currencyCode: baseCurrencyCode,
        state: input.purchaseOrderId ? 'CONFIRMED' : 'REQUESTED', requestedByUserId: auth.userId } });
      await this.record(tx, { ...context, auth }, row, 'REQUEST', requestKey, bodyDigest, { amount: row.amount, evidence: files });
      return present(await this.find(tx, auth, row.id));
    });
  }

  async command(context: Context, id: string, action: AdvanceAction, input: AdvanceCommand) {
    const permission = advanceActions[action], bodyDigest = digest([action, id, input]);
    const required = [...(permission ? [permission] : []), ...(action === 'PAY' ? ['finance.payment.view', 'finance.payment.create'] : [])];
    return this.within(context.auth, required, async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return prior;
      await tx.$queryRaw`SELECT id FROM supplier_advances WHERE id=${id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
      const row = await this.find(tx, auth, id), live = present(row), ctx = { ...context, auth };
      if (row.version !== input.expectedVersion) return conflict('SUPPLIER_ADVANCE_STALE', 'This deposit has changed. Reload and review it.');
      const data: Prisma.SupplierAdvanceUncheckedUpdateInput = { version: { increment: 1 } };
      const event: { amount?: Prisma.Decimal; paymentId?: string; supplierInvoiceId?: string; occurredOn?: Date; evidence?: Prisma.InputJsonArray } = {};
      const wrong = () => conflict('SUPPLIER_ADVANCE_STEP_INVALID', 'This deposit cannot take that step now.');
      const open = row.payment !== null && ['DRAFT', 'SUBMITTED', 'APPROVED'].includes(row.payment.state);
      if (action === 'CONFIRM') {
        if (row.state !== 'REQUESTED') wrong();
        if (row.requestedBy.id === auth.userId) denied('SUPPLIER_ADVANCE_SELF_CONFIRM', 'You cannot confirm a deposit you requested.');
        Object.assign(data, { state: 'CONFIRMED', confirmedByUserId: auth.userId });
      } else if (action === 'CANCEL') {
        if (row.requestedBy.id !== auth.userId && !auth.permissions.includes(confirm)) denied('SUPPLIER_ADVANCE_CANCEL_DENIED', 'Only the requester or the confirming manager can close this deposit.');
        if (row.state === 'CANCELLED' || open) wrong();
        Object.assign(data, { state: 'CANCELLED', closeReason: input.reason });
      } else if (action === 'PAY') {
        if (row.state !== 'CONFIRMED' || open) wrong();
        const payment = await this.payments.createWithin(tx, ctx, row.projectId, { direction: 'OUTBOUND', supplierId: row.supplierId, amount: row.amount, paymentDate: input.date!,
          paymentMethod: input.paymentMethod, reference: 'Supplier deposit' + (row.purchaseOrder ? ' ' + row.purchaseOrder.poNumber : ''), createKey: 'advance:' + id + ':' + row.version });
        data.paymentId = event.paymentId = payment.id;
        event.amount = row.amount;
      } else {
        if (!live.paid) wrong();
        event.paymentId = row.paymentId!;
        await tx.$queryRaw`SELECT id FROM payments WHERE id=${row.paymentId}::uuid FOR UPDATE`;
        if (action === 'APPLY') Object.assign(event, await this.apply(tx, row, live.remainingAmount, input));
        if (action === 'REFUND_DUE' || action === 'REFUND') {
          if (live.remainingAmount.lte(0)) return conflict('SUPPLIER_ADVANCE_BALANCE_EXCEEDED', 'Nothing is left of this deposit.');
          if (action === 'REFUND_DUE') data.refundDueReason = input.reason;
          else {
            if (input.amount!.gt(live.remainingAmount)) return conflict('SUPPLIER_ADVANCE_BALANCE_EXCEEDED', 'Only THB ' + live.remainingAmount.toFixed(2) + ' is left of this deposit.');
            if (input.date! < row.payment!.paymentDate) invalid('date', 'Cannot be before the deposit was paid.');
            data.refundedAmount = { increment: input.amount! };
            Object.assign(event, { amount: input.amount, occurredOn: input.date, evidence: await this.evidence(tx, auth, row.projectId, input.evidence) });
          }
        }
      }
      const next = await tx.supplierAdvance.update({ where: { id }, data });
      await this.record(tx, ctx, next, action, input.requestKey, bodyDigest, { ...event, note: input.reason ?? input.note });
      return present(await this.find(tx, auth, id));
    });
  }

  private async apply(tx: Tx, row: Row, remaining: Prisma.Decimal, input: AdvanceCommand) {
    const supplierInvoiceId = input.invoiceId!, payment = await tx.payment.findUniqueOrThrow({ where: { id: row.paymentId! } });
    await tx.$queryRaw`SELECT id FROM supplier_invoices WHERE id=${supplierInvoiceId}::uuid AND company_id=${row.companyId}::uuid FOR UPDATE`;
    const bill = await tx.supplierInvoice.findFirst({ where: { id: supplierInvoiceId, companyId: row.companyId, projectId: row.projectId, supplierId: row.supplierId, state: 'APPROVED' }, select: { totalAmount: true,
      paymentAllocations: { where: { payment: { state: { in: ['DRAFT', 'SUBMITTED', 'APPROVED'] } } }, select: { paymentId: true, allocatedAmount: true } } } });
    if (!bill) return invalid('invoiceId', 'Choose an approved bill from the same supplier and project.');
    if (bill.paymentAllocations.some(item => item.paymentId === payment.id)) return conflict('SUPPLIER_ADVANCE_STEP_INVALID', 'This deposit is already deducted from that bill.');
    const available = bill.paymentAllocations.reduce((left, item) => left.minus(item.allocatedAmount), bill.totalAmount), most = Prisma.Decimal.min(available, remaining);
    if (most.lte(0)) return conflict('SUPPLIER_ADVANCE_BALANCE_EXCEEDED', 'Nothing is left to deduct from this deposit or bill.');
    // First-bill deposits always deduct as much as possible; instalments follow the agreed amount.
    if (row.recovery === 'FIRST_BILL' && input.amount) invalid('amount', 'The full amount possible is deducted automatically.');
    if (row.recovery === 'INSTALMENTS' && !input.amount) invalid('amount', 'Enter the instalment to deduct.');
    const amount = input.amount ?? most;
    if (amount.gt(most)) return conflict('SUPPLIER_ADVANCE_BALANCE_EXCEEDED', 'At most THB ' + most.toFixed(2) + ' can be deducted.');
    await this.payments.assertTargetCapacity(tx, payment, 'SUPPLIER_INVOICE', supplierInvoiceId, amount, payment.id);
    await tx.supplierPaymentAllocation.create({ data: { paymentId: payment.id, supplierInvoiceId, allocatedAmount: amount } });
    return { amount, supplierInvoiceId };
  }
  private async evidence(tx: Tx, auth: Auth, projectId: string, rows: readonly AdvanceEvidence[]): Promise<Prisma.InputJsonArray> {
    const ids = [...new Set(rows.map(row => row.documentId))];
    const visible = await openableEvidence(this.documents, tx, auth, projectId, { entityType: 'PROJECT', entityId: projectId }, ids);
    if (visible.size !== ids.length) invalid('evidence', 'Every document must be active, accessible and belong to this project.');
    const files = await tx.document.findMany({ where: { id: { in: ids }, companyId: auth.companyId, isActive: true, links: { some: { entityType: 'PROJECT', entityId: projectId } } },
      select: { id: true, fileName: true, checksum: true } });
    if (files.length !== ids.length) invalid('evidence', 'Every document must be active and belong to this project.');
    return rows.map(row => { const file = files.find(f => f.id === row.documentId)!; return { ...row, fileName: file.fileName, checksum: file.checksum }; });
  }
  private async record(tx: Tx, context: Context, row: { id: string; companyId: string; projectId: string; version: number; state: string }, action: string, requestKey: string, bodyDigest: string,
    facts: { amount?: Prisma.Decimal; paymentId?: string; supplierInvoiceId?: string; occurredOn?: Date; note?: string | null; evidence?: Prisma.InputJsonArray }) {
    const { evidence = [], ...rest } = facts;
    await tx.supplierAdvanceEvent.create({ data: { ...rest, companyId: row.companyId, projectId: row.projectId, advanceId: row.id, version: row.version, state: row.state,
      actorUserId: context.auth.userId, requestKey, bodyDigest, action, evidence } });
    await this.audit.record({ ...context, entityType: 'SUPPLIER_ADVANCE', entityId: row.id, action, newValues: { state: row.state, version: row.version, amount: facts.amount?.toFixed(2) ?? null,
      paymentId: facts.paymentId ?? null, supplierInvoiceId: facts.supplierInvoiceId ?? null, note: facts.note ?? null, evidence } }, tx);
  }
}
