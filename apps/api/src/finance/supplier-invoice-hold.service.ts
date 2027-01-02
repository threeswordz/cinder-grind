import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { DocumentsService } from '../documents/documents.service';
import { openableEvidence, evidenceIds } from './finance-evidence-access';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { projectEvidence, stepConflict as conflict, stepDenied as denied, stepDigest, stepMissing, withinStep, type StepContext, type StepTx as Tx } from './finance-step';
import { chequeInvalid as invalid } from './payment-cheque-contract';
import { comparison, INVOICE_HOLD_ENTITY, invoiceHoldActions, invoiceHoldEvents, replayInvoiceHold, type InvoiceHold, type InvoiceHoldAction, type InvoiceHoldCommand } from './supplier-invoice-hold-contract';

type Auth = AuthenticatedUserContext;
const VIEW = 'finance.supplier_invoice.view', ACCOUNTING = 'finance.supplier_invoice.edit', PURCHASING = 'procurement.po.edit';
const LIMIT = 300;
const include = {
  supplier: { select: { supplierCode: true, supplierName: true } },
  items: { orderBy: { lineNo: 'asc' }, select: { lineNo: true, description: true, amount: true,
    purchaseOrderLine: { select: { quantity: true, unitPrice: true, amount: true, uomCodeSnapshot: true, purchaseOrder: { select: { id: true, poNumber: true } } } },
    goodsReceiptItem: { select: { quantity: true, uomCodeSnapshot: true, purchaseOrderLine: { select: { unitPrice: true, uomCodeSnapshot: true } }, goodsReceipt: { select: { id: true, receiptNumber: true } } } } } },
} satisfies Prisma.SupplierInvoiceInclude;
type Invoice = Prisma.SupplierInvoiceGetPayload<{ include: typeof include }>;

const pinOf = (invoice: Invoice, hold: InvoiceHold) => stepDigest([invoice.id, invoice.state, invoice.totalAmount.toFixed(2), comparison(invoice.items), hold.version]);

@Injectable()
export class SupplierInvoiceHoldService {
  constructor(private readonly prisma: PrismaService, private readonly access: ProjectAccessService, private readonly audit: AuditService, private readonly documents: DocumentsService) {}

  async projects(auth: Auth) {
    return withinStep(this.prisma, auth, [VIEW], async (tx, live) => tx.project.findMany({ where: await this.access.scopeWhere(live, tx),
      select: { id: true, projectCode: true, projectName: true }, orderBy: { projectCode: 'asc' } }));
  }

  async list(auth: Auth, projectId: string) {
    return withinStep(this.prisma, auth, [VIEW], async (tx, live) => {
      await this.access.assertAccess(live, projectId, tx);
      // Open holds come first, oldest first, so finished ones can never push them out of the list.
      const chosen = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT i.id::text AS id FROM supplier_invoices i
        JOIN LATERAL (SELECT a.new_values->>'state' AS state, a.occurred_at FROM audit_logs a
          WHERE a.company_id=i.company_id AND a.entity_type=${INVOICE_HOLD_ENTITY} AND a.entity_id=i.id
          ORDER BY (a.new_values->>'version')::int DESC LIMIT 1) h ON true
        WHERE i.company_id=${live.companyId}::uuid AND i.project_id=${projectId}::uuid
        ORDER BY (h.state='RELEASED'), CASE WHEN h.state='RELEASED' THEN NULL ELSE h.occurred_at END, h.occurred_at DESC, i.id LIMIT ${LIMIT + 1}`;
      const ids = chosen.slice(0, LIMIT).map(row => row.id);
      const [invoices, events, open] = await Promise.all([
        tx.supplierInvoice.findMany({ where: { id: { in: ids }, companyId: live.companyId, projectId }, include }),
        invoiceHoldEvents(tx, live.companyId, ids),
        tx.supplierInvoice.findMany({ where: { companyId: live.companyId, projectId, state: { in: ['DRAFT', 'SUBMITTED', 'APPROVED'] } },
          select: { id: true, supplierInvoiceNumber: true, supplierReference: true, totalAmount: true, supplier: { select: { supplierName: true } } }, orderBy: [{ invoiceDate: 'desc' }, { id: 'asc' }], take: 1001 }),
      ]);
      const people = new Map((await tx.user.findMany({ where: { companyId: live.companyId, id: { in: [...new Set(events.flatMap(event => event.actorUserId ?? []))] } }, select: { id: true, displayName: true } })).map(row => [row.id, row]));
      const holds = await Promise.all(ids.map(async id => {
        const invoice = invoices.find(row => row.id === id)!, hold = replayInvoiceHold(events.filter(event => event.entityId === id));
        return this.view(tx, invoice, hold, live, people);
      }));
      const held = new Set(holds.filter(row => row.state !== 'RELEASED').map(row => row.invoiceId));
      return { canHold: live.permissions.includes(ACCOUNTING), truncated: chosen.length > LIMIT || open.length > 1000, holds,
        invoices: open.slice(0, 1000).filter(row => !held.has(row.id)).map(row => ({ id: row.id, number: row.supplierInvoiceNumber, reference: row.supplierReference, supplier: row.supplier.supplierName, amount: row.totalAmount.toFixed(2),
          version: holds.find(hold => hold.invoiceId === row.id)?.version ?? 0 })) };
    });
  }

  async command(context: StepContext, invoiceId: string, action: InvoiceHoldAction, input: InvoiceHoldCommand) {
    const bodyDigest = stepDigest([action, invoiceId, input]);
    return withinStep(this.prisma, context.auth, [VIEW, action === 'CORRECT' ? PURCHASING : ACCOUNTING], async (tx, auth) => {
      // The same row lock payment and invoice approval take.
      await tx.$queryRaw`SELECT id FROM supplier_invoices WHERE id=${invoiceId}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
      const invoice = await tx.supplierInvoice.findFirst({ where: { id: invoiceId, companyId: auth.companyId }, include });
      if (!invoice) return stepMissing('SUPPLIER_INVOICE_NOT_FOUND');
      await this.access.assertAccess(auth, invoice.projectId, tx);
      const hold = replayInvoiceHold(await invoiceHoldEvents(tx, auth.companyId, [invoiceId]));
      const prior = hold.steps.find(step => step.requestKey === input.requestKey);
      if (prior) {
        if (prior.actorUserId !== auth.userId || prior.bodyDigest !== bodyDigest) conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different hold action.');
        return this.receipt(invoiceId, hold);
      }
      if (hold.version !== input.expectedVersion) conflict('INVOICE_HOLD_STALE', 'This hold has changed. Reload and review it.');
      const rule: { from: readonly string[]; to: string } = invoiceHoldActions[action];
      if (!rule.from.includes(hold.state)) conflict('INVOICE_HOLD_STEP_INVALID', 'This invoice cannot take that step now.');
      if (action === 'HOLD' && !['DRAFT', 'SUBMITTED', 'APPROVED'].includes(invoice.state)) conflict('INVOICE_HOLD_CLOSED', 'A rejected or cancelled invoice cannot be put on hold.');
      const latest = hold.steps.at(-1);
      if (action === 'RELEASE') {
        if (latest!.actorUserId === auth.userId) denied('INVOICE_HOLD_SELF_RELEASE', 'Someone other than the person who recorded the correction must recheck it.');
        if (input.reviewPin !== pinOf(invoice, hold)) conflict('INVOICE_HOLD_STALE', 'The invoice, order or receipt has changed. Reload and review it.');
        const now = await projectEvidence(this.documents, tx, auth, invoice.projectId, latest!.evidence.map(({ kind, documentId }) => ({ kind, documentId })));
        if (now.some((row, index) => row.checksum !== latest!.evidence[index]!.checksum)) invalid('evidence', 'A correction document has changed. Return the correction instead.');
      }
      const evidence = await projectEvidence(this.documents, tx, auth, invoice.projectId, input.evidence);
      // Changes no value. A payment step already waiting for this row then conflicts instead of missing the new hold.
      if (action === 'HOLD') await tx.$executeRaw`UPDATE supplier_invoices SET updated_at=updated_at WHERE id=${invoiceId}::uuid AND company_id=${auth.companyId}::uuid`;
      await this.audit.record({ ...context, auth, entityType: INVOICE_HOLD_ENTITY, entityId: invoiceId, action, newValues: {
        projectId: invoice.projectId, version: hold.version + 1, state: rule.to, previousEventId: latest?.id ?? null, note: input.note, differences: input.differences, evidence,
        requestKey: input.requestKey, bodyDigest, invoiceState: invoice.state, invoiceTotal: invoice.totalAmount.toFixed(2), lines: comparison(invoice.items) } }, tx);
      // Read back through the rules every reader uses, or save nothing.
      const saved = replayInvoiceHold(await invoiceHoldEvents(tx, auth.companyId, [invoiceId]));
      if (saved.version !== hold.version + 1 || saved.state !== rule.to) conflict('INVOICE_HOLD_STALE', 'This hold has changed. Reload and review it.');
      return this.receipt(invoiceId, saved);
    });
  }

  private receipt(invoiceId: string, hold: InvoiceHold) { return { invoiceId, version: hold.version, state: hold.state }; }

  private async view(tx: Tx, invoice: Invoice, hold: InvoiceHold, auth: Auth, people: Map<string, { id: string; displayName: string }>) {
    const visible = await openableEvidence(this.documents, tx, auth, invoice.projectId, { entityType: 'PROJECT', entityId: invoice.projectId }, evidenceIds(hold.steps));
    const accounting = auth.permissions.includes(ACCOUNTING), corrected = hold.state === 'CORRECTED';
    return { ...this.receipt(invoice.id, hold), projectId: invoice.projectId, number: invoice.supplierInvoiceNumber, reference: invoice.supplierReference, supplier: invoice.supplier.supplierName, invoiceState: invoice.state,
      amount: invoice.totalAmount.toFixed(2), lines: comparison(invoice.items), reviewPin: pinOf(invoice, hold), differences: hold.steps.filter(step => step.action === 'HOLD').at(-1)!.differences,
      actions: [...(hold.state === 'HELD' && auth.permissions.includes(PURCHASING) ? ['correct'] : []), ...(corrected && accounting && hold.steps.at(-1)!.actorUserId !== auth.userId ? ['release'] : []), ...(corrected && accounting ? ['return'] : [])],
      events: hold.steps.map(step => ({ id: step.id, action: step.action, note: step.note, recordedAt: step.occurredAt, actor: people.get(step.actorUserId) ?? { id: step.actorUserId, displayName: '—' },
        evidence: step.evidence.filter(paper => visible.has(paper.documentId)).map(({ kind, documentId, fileName }) => ({ kind, documentId, fileName })) })) };
  }
}
