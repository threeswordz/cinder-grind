import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { DocumentsService } from '../documents/documents.service';
import { visibleEvidenceEvents } from './finance-evidence-access';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { person, projectEvidence, stepConflict as conflict, stepDenied as denied, stepDigest, stepMissing, withinStep, type StepContext, type StepTx as Tx, type StoredEvidence } from './finance-step';
import { chequeInvalid as invalid } from './payment-cheque-contract';
import { paymentPlanActions, type PaymentPlanAction, type PaymentPlanCommand, type PaymentPlanInput } from './payment-plan-contract';
import { PaymentService } from './payment.service';

type Auth = AuthenticatedUserContext;
const right = (name: string) => 'finance.payment_plan.' + name, view = right('view');
const include = {
  supplierInvoice: { select: { id: true, supplierId: true, supplierInvoiceNumber: true, supplierReference: true, totalAmount: true, supplier: { select: { supplierName: true } } } },
  certification: { select: { id: true, certificationNumber: true, agreement: { select: { agreementNumber: true, subcontractorId: true, subcontractor: { select: { subcontractorName: true } } } } } },
  preparedBy: person, confirmedBy: person, recordedBy: person, approvedBy: person,
  instalments: { orderBy: { number: 'asc' }, select: { id: true, number: true, amount: true, dueDate: true, payment: { select: { id: true, paymentNumber: true, state: true, paymentDate: true } } } },
  events: { orderBy: { version: 'asc' }, select: { id: true, action: true, note: true, evidence: true, recordedAt: true, actor: person } },
} satisfies Prisma.PaymentPlanInclude;
const billSelect = { id: true, supplierInvoiceNumber: true, supplierReference: true, invoiceDate: true, totalAmount: true, supplier: { select: { supplierName: true } },
  paymentAllocations: { where: { payment: { state: { in: ['DRAFT', 'SUBMITTED', 'APPROVED'] } } }, select: { allocatedAmount: true, payment: { select: { state: true } } } } } satisfies Prisma.SupplierInvoiceSelect;
const certificateSelect = { id: true, certificationNumber: true, netCertifiedAmount: true, agreement: { select: { agreementNumber: true, subcontractor: { select: { subcontractorName: true } } } },
  paymentAllocations: billSelect.paymentAllocations } satisfies Prisma.SubcontractCertificationSelect;
// A supplier bill and a subcontractor certificate follow the same plan.
type Owed = { kind: 'SUPPLIER' | 'SUBCONTRACT'; id: string; number: string; reference: string; party: string; total: Prisma.Decimal; paymentAllocations: { allocatedAmount: Prisma.Decimal; payment: { state: string } }[] };
const fromBill = (row: Prisma.SupplierInvoiceGetPayload<{ select: typeof billSelect }>): Owed => ({ kind: 'SUPPLIER', id: row.id, number: row.supplierInvoiceNumber, reference: row.supplierReference, party: row.supplier.supplierName, total: row.totalAmount, paymentAllocations: row.paymentAllocations });
const fromCertificate = (row: Prisma.SubcontractCertificationGetPayload<{ select: typeof certificateSelect }>): Owed => ({ kind: 'SUBCONTRACT', id: row.id, number: row.certificationNumber, reference: row.agreement.agreementNumber,
  party: row.agreement.subcontractor.subcontractorName, total: row.netCertifiedAmount ?? new Prisma.Decimal(0), paymentAllocations: row.paymentAllocations });
const present = ({ supplierInvoice: s, certification: c, ...row }: Prisma.PaymentPlanGetPayload<{ include: typeof include }>) => ({ ...row, bill: s ? { kind: 'SUPPLIER' as const, id: s.id, number: s.supplierInvoiceNumber, reference: s.supplierReference, party: s.supplier.supplierName, partyId: s.supplierId }
  : { kind: 'SUBCONTRACT' as const, id: c!.id, number: c!.certificationNumber, reference: c!.agreement.agreementNumber, party: c!.agreement.subcontractor.subcontractorName, partyId: c!.agreement.subcontractorId } });
const unpaid = (bill: Owed) => bill.paymentAllocations.reduce((left, item) => left.minus(item.allocatedAmount), bill.total);
const pending = (bill: Owed) => bill.paymentAllocations.some(item => item.payment.state !== 'APPROVED');

@Injectable()
export class PaymentPlanService {
  constructor(private readonly prisma: PrismaService, private readonly access: ProjectAccessService, private readonly audit: AuditService, private readonly payments: PaymentService, private readonly documents: DocumentsService) {}

  private async visible(tx: Tx, auth: Auth, row: Prisma.PaymentPlanGetPayload<{ include: typeof include }>) {
    const events = await visibleEvidenceEvents(this.documents, tx, auth, row.projectId, { entityType: 'PROJECT', entityId: row.projectId }, row.events);
    return { ...row, events };
  }

  private async find(tx: Tx, auth: Auth, id: string) {
    const row = await tx.paymentPlan.findFirst({ where: { id, companyId: auth.companyId }, include });
    if (!row) return stepMissing('PAYMENT_PLAN_NOT_FOUND');
    await this.access.assertAccess(auth, row.projectId, tx);
    return present(await this.visible(tx, auth, row));
  }
  private async replayed(tx: Tx, auth: Auth, requestKey: string, bodyDigest: string) {
    const event = await tx.paymentPlanEvent.findUnique({ where: { companyId_actorUserId_requestKey: { companyId: auth.companyId, actorUserId: auth.userId, requestKey } } });
    if (!event) return null;
    if (event.bodyDigest !== bodyDigest) return conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different plan action.');
    return this.find(tx, auth, event.planId);
  }
  /** The plan must cover exactly what is still owed, with no other payment on its way. */
  private async assertCovers(tx: Tx, auth: Auth, projectId: string, kind: Owed['kind'], id: string, total: Prisma.Decimal) {
    const scope = { id, companyId: auth.companyId, projectId, state: 'APPROVED' };
    let bill: Owed | null = null;
    if (kind === 'SUPPLIER') {
      await tx.$queryRaw`SELECT id FROM supplier_invoices WHERE id=${id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
      const row = await tx.supplierInvoice.findFirst({ where: scope, select: billSelect });
      bill = row && fromBill(row);
    } else {
      await tx.$queryRaw`SELECT id FROM subcontract_certifications WHERE id=${id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
      const row = await tx.subcontractCertification.findFirst({ where: { ...scope, reversedAt: null, currencyCode: 'THB' }, select: certificateSelect });
      bill = row && fromCertificate(row);
    }
    if (!bill) return kind === 'SUPPLIER' ? invalid('supplierInvoiceId', 'Choose an approved bill in this project.') : invalid('certificationId', 'Choose an approved certificate in this project.');
    if (pending(bill)) return conflict('PAYMENT_PLAN_PAYMENT_PENDING', 'Another payment for this bill is still open. Take the bill off its draft, or have it approved or rejected first.');
    if (!unpaid(bill).equals(total)) return conflict('PAYMENT_PLAN_TOTAL_MISMATCH', 'The instalments must add up to the unpaid THB ' + unpaid(bill).toFixed(2) + '.');
  }

  async projects(auth: Auth) {
    return withinStep(this.prisma, auth, [view], async (tx, live) => tx.project.findMany({ where: await this.access.scopeWhere(live, tx),
      select: { id: true, projectCode: true, projectName: true }, orderBy: { projectCode: 'asc' } }));
  }
  async list(auth: Auth, projectId: string) {
    return withinStep(this.prisma, auth, [view], async (tx, live) => {
      await this.access.assertAccess(live, projectId, tx);
      const scope = { companyId: live.companyId, projectId }, plans = await tx.paymentPlan.findMany({ where: scope, include, orderBy: { createdAt: 'desc' }, take: 200 });
      const bills = live.permissions.includes(right('manage')) ? await tx.supplierInvoice.findMany({ where: { ...scope, state: 'APPROVED', paymentPlans: { none: { state: { not: 'CANCELLED' } } } }, select: billSelect,
        orderBy: [{ invoiceDate: 'asc' }, { id: 'asc' }], take: 1000 }) : [];
      const certificates = live.permissions.includes(right('manage')) ? await tx.subcontractCertification.findMany({ where: { ...scope, state: 'APPROVED', reversedAt: null, currencyCode: 'THB', paymentPlans: { none: { state: { not: 'CANCELLED' } } } }, select: certificateSelect,
        orderBy: [{ approvedAt: 'asc' }, { id: 'asc' }], take: 1000 }) : [];
      return { plans: await Promise.all(plans.map(async row => present(await this.visible(tx, live, row)))), bills: [...bills.map(fromBill), ...certificates.map(fromCertificate)].filter(bill => !pending(bill) && unpaid(bill).gt(0)).map(bill => ({ kind: bill.kind, id: bill.id, number: bill.number, reference: bill.reference, party: bill.party, unpaidAmount: unpaid(bill) })) };
    });
  }

  async create(context: StepContext, projectId: string, input: PaymentPlanInput) {
    const bodyDigest = stepDigest(['PREPARE', projectId, input]);
    return withinStep(this.prisma, context.auth, [view, right('manage')], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return prior;
      await this.access.assertAccess(auth, projectId, tx);
      const amount = input.instalments.reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0));
      const target = input.supplierInvoiceId ? { supplierInvoiceId: input.supplierInvoiceId } : { certificationId: input.certificationId! };
      await this.assertCovers(tx, auth, projectId, input.supplierInvoiceId ? 'SUPPLIER' : 'SUBCONTRACT', (input.supplierInvoiceId ?? input.certificationId)!, amount);
      if (await tx.paymentPlan.count({ where: { ...target, state: { not: 'CANCELLED' } } })) return conflict('PAYMENT_PLAN_EXISTS', 'This bill or certificate already has an instalment plan.');
      const evidence = await projectEvidence(this.documents, tx, auth, projectId, input.evidence), scope = { companyId: auth.companyId, projectId };
      const row = await tx.paymentPlan.create({ data: { ...scope, ...target, amount, conditions: input.conditions, preparedByUserId: auth.userId } });
      await tx.paymentPlanInstalment.createMany({ data: input.instalments.map((item, i) => ({ ...scope, planId: row.id, number: i + 1, ...item })) });
      await this.record(tx, { ...context, auth }, row, 'PREPARE', input.requestKey, bodyDigest, null, evidence);
      return this.find(tx, auth, row.id);
    });
  }

  async command(context: StepContext, id: string, action: PaymentPlanAction, input: PaymentPlanCommand) {
    const permission = paymentPlanActions[action], bodyDigest = stepDigest([action, id, input]);
    return withinStep(this.prisma, context.auth, [view, ...(permission ? [right(permission)] : []), ...(action === 'PAY' ? ['finance.payment.view', 'finance.payment.create'] : [])], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return prior;
      await tx.$queryRaw`SELECT id FROM payment_plans WHERE id=${id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
      const row = await this.find(tx, auth, id), ctx = { ...context, auth }, me = auth.userId;
      if (row.version !== input.expectedVersion) return conflict('PAYMENT_PLAN_STALE', 'This plan has changed. Reload and review it.');
      const from = { CONFIRM: 'PREPARED', RECORD: 'CONFIRMED', APPROVE: 'RECORDED', PAY: 'APPROVED', CANCEL: row.state }[action];
      if (row.state !== from || row.state === 'CANCELLED') return conflict('PAYMENT_PLAN_STEP_INVALID', 'This plan cannot take that step now.');
      // A plan left on a reversed certificate, from before reversal required cancelling it first, can only be closed.
      if (action !== 'CANCEL' && row.bill.kind === 'SUBCONTRACT' && await tx.subcontractCertification.count({ where: { id: row.bill.id, reversedAt: { not: null } } })) {
        return conflict('PAYMENT_PLAN_CERTIFICATE_REVERSED', 'The certificate of this plan was reversed. Cancel the plan.');
      }
      const data: Prisma.PaymentPlanUncheckedUpdateInput = { version: { increment: 1 } };
      let note = input.reason ?? input.note;
      if (action === 'CONFIRM') {
        if (row.preparedBy.id === me) denied('PAYMENT_PLAN_SELF_DECISION', 'Someone else must confirm the plan you prepared.');
        Object.assign(data, { state: 'CONFIRMED', confirmedByUserId: me });
      } else if (action === 'RECORD') {
        if (row.confirmedBy!.id === me) denied('PAYMENT_PLAN_SELF_DECISION', 'Someone else must record the plan you confirmed.');
        Object.assign(data, { state: 'RECORDED', recordedByUserId: me });
      } else if (action === 'APPROVE') {
        if ([row.preparedBy.id, row.confirmedBy!.id, row.recordedBy!.id].includes(me)) denied('PAYMENT_PLAN_SELF_DECISION', 'Someone who has not worked on this plan must approve it.');
        // The bill may have changed since the plan was prepared.
        await this.assertCovers(tx, auth, row.projectId, row.bill.kind, row.bill.id, row.amount);
        Object.assign(data, { state: 'APPROVED', approvedByUserId: me });
      } else if (action === 'CANCEL') {
        if (row.preparedBy.id !== me && !auth.permissions.includes(right('confirm')) && !auth.permissions.includes(right('approve'))) denied('PAYMENT_PLAN_CANCEL_DENIED', 'Only the preparer, the confirming manager or the approver can close this plan.');
        if (row.instalments.some(item => ['DRAFT', 'SUBMITTED'].includes(item.payment?.state ?? ''))) return conflict('PAYMENT_PLAN_PAYMENT_PENDING', 'An instalment payment is still open. Submit it to be approved or rejected first.');
        Object.assign(data, { state: 'CANCELLED', closeReason: input.reason });
      } else {
        const item = row.instalments.find(part => part.id === input.instalmentId), bill = row.bill, supplier = bill.kind === 'SUPPLIER';
        if (!item) return invalid('instalmentId', 'Choose an instalment of this plan.');
        if (item.payment && ['DRAFT', 'SUBMITTED', 'APPROVED'].includes(item.payment.state)) return conflict('PAYMENT_PLAN_STEP_INVALID', 'This instalment already has a payment.');
        const visible = await this.payments.createWithin(tx, ctx, row.projectId, { direction: 'OUTBOUND', ...(supplier ? { supplierId: bill.partyId } : { subcontractorId: bill.partyId }), amount: item.amount, paymentDate: input.date!, paymentMethod: input.paymentMethod,
          reference: (bill.number + ' instalment ' + item.number + '/' + row.instalments.length), createKey: 'plan:' + item.id + ':' + row.version });
        const payment = await tx.payment.findUniqueOrThrow({ where: { id: visible.id } });
        await this.payments.assertTargetCapacity(tx, payment, supplier ? 'SUPPLIER_INVOICE' : 'SUBCONTRACT_CERTIFICATION', bill.id, item.amount, payment.id);
        if (!supplier) await tx.subcontractPaymentAllocation.create({ data: { paymentId: payment.id, subcontractCertificationId: bill.id, allocatedAmount: item.amount } });
        else await tx.supplierPaymentAllocation.create({ data: { paymentId: payment.id, supplierInvoiceId: bill.id, allocatedAmount: item.amount } });
        await tx.paymentPlanInstalment.update({ where: { id: item.id }, data: { paymentId: payment.id } });
        note = ['Instalment ' + item.number, payment.paymentNumber, input.note].filter(Boolean).join(' · ');
      }
      const next = await tx.paymentPlan.update({ where: { id }, data });
      await this.record(tx, ctx, next, action, input.requestKey, bodyDigest, note, []);
      return this.find(tx, auth, id);
    });
  }

  private async record(tx: Tx, context: StepContext, row: { id: string; companyId: string; projectId: string; version: number; state: string; amount: Prisma.Decimal }, action: string, requestKey: string, bodyDigest: string,
    note: string | null, evidence: StoredEvidence[]) {
    await tx.paymentPlanEvent.create({ data: { companyId: row.companyId, projectId: row.projectId, planId: row.id, version: row.version, state: row.state, actorUserId: context.auth.userId, requestKey, bodyDigest, action, note, evidence } });
    await this.audit.record({ ...context, entityType: 'PAYMENT_PLAN', entityId: row.id, action, newValues: { state: row.state, version: row.version, amount: row.amount.toFixed(2), note, evidence } }, tx);
  }
}
