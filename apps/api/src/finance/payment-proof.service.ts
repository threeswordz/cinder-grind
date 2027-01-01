import { Injectable } from '@nestjs/common';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { DocumentsService } from '../documents/documents.service';
import { openableEvidence, evidenceIds } from './finance-evidence-access';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import type { Chain } from './finance-event-chain';
import { stepConflict as conflict, stepDigest, stepMissing, withinStep, type StepContext, type StepEvidence, type StepTx as Tx, type StoredEvidence } from './finance-step';
import { chequeInvalid as invalid } from './payment-cheque-contract';
import { PAYMENT_PROOF_ENTITY, paymentProofActions, paymentProofEvents, replayPaymentProof, type PaymentProofAction, type PaymentProofCommand } from './payment-proof-contract';
import { PaymentService } from './payment.service';

type Auth = AuthenticatedUserContext;
const VIEW = 'finance.payment.view', RECORD = 'finance.payment.submit', CANCEL = 'finance.payment.cancel';

@Injectable()
export class PaymentProofService {
  constructor(private readonly prisma: PrismaService, private readonly access: ProjectAccessService, private readonly audit: AuditService, private readonly payments: PaymentService, private readonly documents: DocumentsService) {}

  private async payment(tx: Tx, auth: Auth, id: string) {
    const row = await tx.payment.findFirst({ where: { id, companyId: auth.companyId }, select: { id: true, projectId: true, paymentDirection: true, state: true, amount: true, currencyCode: true,
      supplier: { select: { supplierName: true } }, subcontractor: { select: { subcontractorName: true } }, cheques: { where: { state: { notIn: ['RETURNED', 'CANCELLED'] } }, select: { id: true } } } });
    if (!row) return stepMissing('PAYMENT_NOT_FOUND');
    await this.access.assertAccess(auth, row.projectId, tx);
    return row;
  }

  async read(auth: Auth, paymentId: string) {
    return withinStep(this.prisma, auth, [VIEW], async (tx, live) => {
      const payment = await this.payment(tx, live, paymentId), proof = replayPaymentProof(await paymentProofEvents(tx, live.companyId, paymentId));
      return this.view(tx, live, payment, proof);
    });
  }

  async command(context: StepContext, paymentId: string, action: PaymentProofAction, input: PaymentProofCommand) {
    const bodyDigest = stepDigest([action, paymentId, input]), rule: { from: readonly string[]; to: string } = paymentProofActions[action];
    return withinStep(this.prisma, context.auth, [VIEW, RECORD, ...(action === 'FAIL' ? [CANCEL] : [])], async (tx, auth) => {
      // The same row lock cheques, approval and cancellation take.
      await tx.$queryRaw`SELECT id FROM payments WHERE id=${paymentId}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
      const payment = await this.payment(tx, auth, paymentId), proof = replayPaymentProof(await paymentProofEvents(tx, auth.companyId, paymentId));
      const prior = proof.steps.find(step => step.requestKey === input.requestKey);
      if (prior) {
        if (prior.actorUserId !== auth.userId || prior.bodyDigest !== bodyDigest) conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different payment action.');
        return this.view(tx, auth, payment, proof);
      }
      if (proof.version !== input.expectedVersion || !rule.from.includes(proof.state)) conflict('PAYMENT_PROOF_STALE', 'This payment has changed. Reload and review it.');
      if (payment.state !== 'APPROVED' || payment.paymentDirection !== 'OUTBOUND') conflict('PAYMENT_PROOF_SOURCE_INVALID', 'Only an approved outgoing payment can be recorded as paid.');
      if (payment.cheques.length) conflict('PAYMENT_LIVE_CHEQUE_EXISTS', 'This payment has an active or cleared cheque. Record its progress on the cheque.');
      // Confirming or failing records money already sent, so a later hold does not stop it.
      if (action === 'SEND' || action === 'CASH') await this.payments.assertNoInvoiceHeld(tx, auth.companyId, paymentId);
      if (action === 'CONFIRM' && input.date! < String(proof.steps.at(-1)!.saved.date)) invalid('date', 'Cannot be before the transfer date.');
      const evidence = await this.evidence(tx, auth, payment.projectId, paymentId, input.evidence);
      await this.audit.record({ ...context, auth, entityType: PAYMENT_PROOF_ENTITY, entityId: paymentId, action, newValues: { projectId: payment.projectId, version: proof.version + 1, state: rule.to, previousEventId: proof.steps.at(-1)?.id ?? null,
        note: input.note, date: input.date, reference: input.reference, recipientName: input.recipientName, amount: payment.amount.toFixed(2), currencyCode: payment.currencyCode, evidence, requestKey: input.requestKey, bodyDigest } }, tx);
      const saved = replayPaymentProof(await paymentProofEvents(tx, auth.companyId, paymentId));
      if (saved.version !== proof.version + 1 || saved.state !== rule.to) conflict('PAYMENT_PROOF_STALE', 'This payment has changed. Reload and review it.');
      // Owner decision ACC04.2: confirming the failed transfer alone makes the bill owed again.
      if (action === 'FAIL') await this.payments.cancelApprovedWithin(tx, { ...context, auth }, paymentId, 'Transfer failed: ' + input.note!);
      return this.view(tx, auth, await this.payment(tx, auth, paymentId), saved);
    });
  }

  // The papers must be attached to this payment, not just to its project.
  private async evidence(tx: Tx, auth: Auth, projectId: string, paymentId: string, rows: readonly StepEvidence[]): Promise<StoredEvidence[]> {
    const ids = [...new Set(rows.map(row => row.documentId))];
    const visible = await openableEvidence(this.documents, tx, auth, projectId, { entityType: 'PAYMENT', entityId: paymentId }, ids);
    if (visible.size !== ids.length) invalid('evidence', 'Every document must be active, accessible and attached to this payment.');
    const files = await tx.document.findMany({ where: { id: { in: ids }, companyId: auth.companyId, isActive: true, links: { some: { entityType: 'PAYMENT', entityId: paymentId } } }, select: { id: true, fileName: true, checksum: true } });
    if (files.length !== ids.length) invalid('evidence', 'Every document must be active and attached to this payment.');
    return rows.map(row => { const file = files.find(f => f.id === row.documentId)!; return { ...row, fileName: file.fileName, checksum: file.checksum ?? invalid('evidence', 'Upload ' + file.fileName + ' again; it has no checksum.') }; });
  }

  private async view(tx: Tx, auth: Auth, payment: Awaited<ReturnType<PaymentProofService['payment']>>, proof: Chain) {
    const visible = await openableEvidence(this.documents, tx, auth, payment.projectId, { entityType: 'PAYMENT', entityId: payment.id }, evidenceIds(proof.steps));
    const people = new Map((await tx.user.findMany({ where: { companyId: auth.companyId, id: { in: [...new Set(proof.steps.map(step => step.actorUserId))] } }, select: { id: true, displayName: true } })).map(row => [row.id, row]));
    const open = payment.state === 'APPROVED' && payment.paymentDirection === 'OUTBOUND' && !payment.cheques.length && auth.permissions.includes(RECORD);
    return { paymentId: payment.id, version: proof.version, state: proof.state, amount: payment.amount.toFixed(2), currencyCode: payment.currencyCode, payee: payment.supplier?.supplierName ?? payment.subcontractor?.subcontractorName ?? null,
      actions: !open ? [] : proof.state === 'NONE' ? ['send', 'cash'] : proof.state === 'SENT' ? ['confirm', ...(auth.permissions.includes(CANCEL) ? ['fail'] : [])] : [],
      events: proof.steps.map(step => ({ id: step.id, action: step.action, note: step.note, date: step.saved.date ?? null, reference: step.saved.reference ?? null, recipientName: step.saved.recipientName ?? null, recordedAt: step.occurredAt,
        actor: people.get(step.actorUserId) ?? { id: step.actorUserId, displayName: '—' }, evidence: step.evidence.filter(paper => visible.has(paper.documentId)).map(({ kind, documentId, fileName }) => ({ kind, documentId, fileName })) })) };
  }
}
