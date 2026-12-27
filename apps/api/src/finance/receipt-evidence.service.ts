import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { person, stepConflict as conflict, stepDigest, stepMissing, withinStep, type StepContext, type StepEvidence, type StepTx as Tx, type StoredEvidence } from './finance-step';
import { chequeInvalid as invalid } from './payment-cheque-contract';
import { RECEIPT_ENTITY, receiptActions, receiptMissing, replayReceipt, type ReceiptAction, type ReceiptCommand } from './receipt-evidence-contract';
import { replayTaxRecord, taxKinds } from './tax-record-contract';

type Auth = AuthenticatedUserContext;
const VIEW = 'finance.payment.view', RECORD = 'finance.payment.submit', LIMIT = 500, TAX = taxKinds['wht-received'].entity;
const day = (value: Date) => value.toISOString().slice(0, 10);
const include = { project: { select: { projectCode: true } }, customer: { select: { customerName: true, registrationNumber: true, address: true } }, clientAllocations: { select: { allocatedAmount: true, clientInvoice: { select: { clientInvoiceNumber: true } } } } } as const;
type Receipt = Prisma.PaymentGetPayload<{ include: typeof include }>;

/** Collects the papers for money received. It never changes a receipt, a balance or a tax record. */
@Injectable()
export class ReceiptEvidenceService {
  constructor(private readonly prisma: PrismaService, private readonly access: ProjectAccessService, private readonly audit: AuditService) {}

  /** Every approved receipt this person may see that still misses something, oldest first. */
  async list(auth: Auth) {
    return withinStep(this.prisma, auth, [VIEW], async (tx, live) => {
      const scope = await this.access.scopeWhere(live, tx), visible = await tx.project.findMany({ where: scope, select: { id: true } }), all = await tx.project.count({ where: { companyId: live.companyId } });
      const open = await this.incomplete(tx, live.companyId, { projectId: { in: visible.map(row => row.id) } });
      return { allProjects: visible.length === all, count: open.length, items: open.slice(0, LIMIT).map(({ receipt, state, missing }) => ({ ...this.describe(receipt), state, missing })) };
    });
  }
  /** For a caller that already checked the permissions and holds the transaction. */
  async incomplete(tx: Tx, companyId: string, where: Prisma.PaymentWhereInput) {
    const receipts = await tx.payment.findMany({ where: { ...where, companyId, paymentDirection: 'INBOUND', state: 'APPROVED' }, orderBy: [{ paymentDate: 'asc' }, { id: 'asc' }], include });
    const records = await this.records(tx, companyId, receipts.map(row => row.id));
    return receipts.map(receipt => { const { saved, facts } = records(receipt); return { receipt, state: saved.state, missing: receiptMissing(saved.details, saved.evidence, facts) }; }).filter(row => row.missing.length || row.state !== 'COMPLETE');
  }

  async read(auth: Auth, id: string) { return withinStep(this.prisma, auth, [VIEW], async (tx, live) => this.view(tx, live, await this.receipt(tx, live, id))); }

  async command(context: StepContext, id: string, action: ReceiptAction, input: ReceiptCommand) {
    const bodyDigest = stepDigest([action, id, input]);
    return withinStep(this.prisma, context.auth, [VIEW, RECORD], async (tx, auth) => {
      // The tax record of this receipt takes the same lock, so its decision cannot change in between.
      await tx.$queryRaw`SELECT id FROM payments WHERE id=${id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
      const receipt = await this.receipt(tx, auth, id), { saved, facts } = (await this.records(tx, auth.companyId, [id]))(receipt), prior = saved.chain.steps.find(step => step.requestKey === input.requestKey);
      if (prior) return prior.actorUserId === auth.userId && prior.bodyDigest === bodyDigest ? this.view(tx, auth, receipt) : conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different change.');
      if (saved.version !== input.expectedVersion || !(receiptActions[action].from as readonly string[]).includes(saved.state)) conflict('RECEIPT_EVIDENCE_STALE', 'This receipt has changed. Reload and review it.');
      if (receipt.state !== 'APPROVED') conflict('RECEIPT_NOT_APPROVED', 'Only an approved receipt can carry this evidence.');
      const evidence = await this.evidence(tx, auth.companyId, id, input.evidence), missing = action === 'COMPLETE' ? receiptMissing(input.details, evidence, facts) : [];
      if (missing.length) conflict('RECEIPT_EVIDENCE_INCOMPLETE', 'Still missing: ' + missing.join(', ') + '.');
      await this.audit.record({ ...context, auth, entityType: RECEIPT_ENTITY, entityId: id, action, newValues: { projectId: receipt.projectId, amount: receipt.amount.toFixed(2), currencyCode: receipt.currencyCode, version: saved.version + 1, state: receiptActions[action].to,
        previousEventId: saved.chain.steps.at(-1)?.id ?? null, note: input.note, details: input.details, evidence, requestKey: input.requestKey, bodyDigest } }, tx);
      return this.view(tx, auth, receipt);
    });
  }

  private async receipt(tx: Tx, auth: Auth, id: string): Promise<Receipt> {
    const row = await tx.payment.findFirst({ where: { id, companyId: auth.companyId, paymentDirection: 'INBOUND' }, include }) ?? stepMissing('RECEIPT_NOT_FOUND');
    await this.access.assertAccess(auth, row.projectId, tx);
    return row;
  }
  private async records(tx: Tx, companyId: string, ids: string[]) {
    const events = await tx.auditLog.findMany({ where: { companyId, entityType: { in: [RECEIPT_ENTITY, TAX] }, ...(ids.length <= LIMIT ? { entityId: { in: ids } } : {}) }, select: { id: true, entityType: true, entityId: true, action: true, actorUserId: true, occurredAt: true, newValues: true } });
    const groups = new Map<string, typeof events>();
    for (const event of events) { const key = event.entityType + event.entityId, group = groups.get(key); if (group) group.push(event); else groups.set(key, [event]); }
    return (receipt: Receipt) => ({ saved: replayReceipt(groups.get(RECEIPT_ENTITY + receipt.id) ?? []), facts: { taxDecided: replayTaxRecord('wht-received', groups.get(TAX + receipt.id) ?? []).state === 'RECORDED',
      allocated: receipt.clientAllocations.reduce((sum, row) => sum.plus(row.allocatedAmount), new Prisma.Decimal(0)).equals(receipt.amount) } });
  }
  // The papers must be attached to this receipt, not just to its project.
  private async evidence(tx: Tx, companyId: string, id: string, rows: readonly StepEvidence[]): Promise<StoredEvidence[]> {
    if (!rows.length) return [];
    const ids = [...new Set(rows.map(row => row.documentId))], files = await tx.document.findMany({ where: { id: { in: ids }, companyId, isActive: true, links: { some: { entityType: 'PAYMENT', entityId: id } } }, select: { id: true, fileName: true, checksum: true } });
    if (files.length !== ids.length) invalid('evidence', 'Every document must be active and attached to this receipt.');
    return rows.map(row => { const file = files.find(f => f.id === row.documentId)!; return { ...row, fileName: file.fileName, checksum: file.checksum ?? invalid('evidence', 'Upload ' + file.fileName + ' again; it has no checksum.') }; });
  }
  private describe(row: Receipt) {
    return { id: row.id, projectId: row.projectId, projectCode: row.project.projectCode, number: row.paymentNumber, reference: row.reference, date: day(row.paymentDate), amount: row.amount.toFixed(2), party: row.customer?.customerName ?? '—', partyTaxId: row.customer?.registrationNumber ?? null, partyAddress: row.customer?.address ?? null };
  }
  private async view(tx: Tx, auth: Auth, receipt: Receipt) {
    const { saved, facts } = (await this.records(tx, auth.companyId, [receipt.id]))(receipt), steps = saved.chain.steps, people = await tx.user.findMany({ where: { companyId: auth.companyId, id: { in: [...new Set(steps.map(step => step.actorUserId))] } }, ...person });
    return { source: this.describe(receipt), cancelled: receipt.state !== 'APPROVED', state: saved.state, version: saved.version, details: saved.details, evidence: saved.evidence.map(({ kind, documentId, fileName }) => ({ kind, documentId, fileName })), missing: receiptMissing(saved.details, saved.evidence, facts),
      allocations: receipt.clientAllocations.map(row => ({ invoice: row.clientInvoice.clientInvoiceNumber, amount: row.allocatedAmount.toFixed(2) })), actions: receipt.state !== 'APPROVED' || !auth.permissions.includes(RECORD) ? [] : saved.state === 'COMPLETE' ? ['reopen'] : ['save', 'complete'],
      events: steps.map(step => ({ id: step.id, action: step.action, note: step.note, recordedAt: step.occurredAt, actor: people.find(row => row.id === step.actorUserId)?.displayName ?? '—' })) };
  }
}
