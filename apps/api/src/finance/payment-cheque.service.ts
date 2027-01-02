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
import { chequeActions, chequeInvalid, type ChequeAction, type ChequeCommand, type ChequePrepare } from './payment-cheque-contract';
import { assertPaymentNotSent } from './payment-proof-contract';
import { PaymentService } from './payment.service';

type Tx = Prisma.TransactionClient;
type Context = { auth: AuthenticatedUserContext; correlationId?: string };
const view = ['finance.payment.view', 'finance.cheque.view'] as const;
const include = {
  payment: { select: { id: true, paymentNumber: true, state: true, supplierId: true, subcontractorId: true } },
  preparedBy: { select: { id: true, displayName: true } },
  replaces: { select: { id: true, chequeNumber: true, state: true } },
  replacedBy: { select: { id: true, chequeNumber: true, state: true } },
  events: { orderBy: { version: 'asc' }, select: { id: true, version: true, action: true, state: true, note: true, evidence: true,
    recordedAt: true, actor: { select: { id: true, displayName: true } } } },
} satisfies Prisma.PaymentChequeInclude;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict = (code: string, detail: string): never => { throw new ConflictException({ code, detail }); };
const missing = (): never => { throw new NotFoundException({ code: 'PAYMENT_CHEQUE_NOT_FOUND' }); };

@Injectable()
export class PaymentChequeService {
  constructor(private readonly prisma: PrismaService, private readonly access: ProjectAccessService,
    private readonly audit: AuditService, private readonly payments: PaymentService, private readonly documents: DocumentsService) {}

  private async within<T>(auth: AuthenticatedUserContext, required: readonly string[], work: (tx: Tx, auth: AuthenticatedUserContext) => Promise<T>) {
    try {
      return await withXpAuthorityRead(this.prisma, auth, async ({ tx, auth: live }) => {
        if (![...view, ...required].every(code => live.permissions.includes(code))) throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
        return work(tx, live);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2034' ||
          error.code === 'P2010' && ['40001', '40P01'].includes(String(error.meta?.code)))) {
        return conflict('PAYMENT_CHEQUE_RETRY', 'Another change happened at the same time. Reload and retry the same request.');
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return conflict('PAYMENT_CHEQUE_DUPLICATE', 'This cheque number, payment or replaced cheque is already in use. Reload before continuing.');
      }
      throw error;
    }
  }
  private async lock(tx: Tx, auth: AuthenticatedUserContext, paymentId: string) {
    await tx.$queryRaw`SELECT id FROM payments WHERE id=${paymentId}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
  }
  private async visible(tx: Tx, auth: AuthenticatedUserContext, row: Prisma.PaymentChequeGetPayload<{ include: typeof include }>) {
    const events = await visibleEvidenceEvents(this.documents, tx, auth, row.projectId, { entityType: 'PAYMENT', entityId: row.paymentId }, row.events);
    return { ...row, events };
  }

  private async find(tx: Tx, auth: AuthenticatedUserContext, id: string) {
    const row = await tx.paymentCheque.findFirst({ where: { id, companyId: auth.companyId }, include });
    if (!row) return missing();
    await this.access.assertAccess(auth, row.projectId, tx);
    return this.visible(tx, auth, row);
  }
  // Exact retries return the current record; a reused key with other content is refused.
  private async replayed(tx: Tx, auth: AuthenticatedUserContext, requestKey: string, bodyDigest: string) {
    const event = await tx.paymentChequeEvent.findUnique({ where: { companyId_actorUserId_requestKey: {
      companyId: auth.companyId, actorUserId: auth.userId, requestKey } } });
    if (!event) return null;
    if (event.bodyDigest !== bodyDigest) return conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different cheque action.');
    return this.find(tx, auth, event.chequeId);
  }

  async list(auth: AuthenticatedUserContext, projectId: string, after?: string) {
    return this.within(auth, [], async (tx, live) => {
      await this.access.assertAccess(live, projectId, tx);
      const rows = await tx.paymentCheque.findMany({ where: { companyId: live.companyId, projectId, ...(after ? { id: { gt: after } } : {}) },
        include, orderBy: { id: 'asc' }, take: 101 });
      return { items: await Promise.all(rows.slice(0, 100).map(row => this.visible(tx, live, row))), nextCursor: rows.length > 100 ? rows[99]!.id : null };
    });
  }
  async forPayment(auth: AuthenticatedUserContext, paymentId: string) {
    return this.within(auth, [], async (tx, live) => {
      const payment = await tx.payment.findFirst({ where: { id: paymentId, companyId: live.companyId },
        select: { projectId: true, supplierId: true, subcontractorId: true } });
      if (!payment) return missing();
      await this.access.assertAccess(live, payment.projectId, tx);
      const scope = { companyId: live.companyId, projectId: payment.projectId };
      return { cheques: await Promise.all((await tx.paymentCheque.findMany({ where: { ...scope, paymentId }, include, orderBy: { createdAt: 'desc' } })).map(row => this.visible(tx, live, row))),
        // Failed cheques to the same payee that a new cheque may replace.
        reissuable: await tx.paymentCheque.findMany({ where: { ...scope, paymentId: { not: paymentId }, state: { in: ['RETURNED', 'CANCELLED'] },
          replacedBy: { none: {} }, payment: { supplierId: payment.supplierId, subcontractorId: payment.subcontractorId } },
          select: { id: true, chequeNumber: true, bankName: true, amount: true, state: true }, orderBy: { createdAt: 'desc' }, take: 100 }) };
    });
  }

  async prepare(context: Context, paymentId: string, input: ChequePrepare) {
    const bodyDigest = digest(['PREPARE', paymentId, input]);
    return this.within(context.auth, ['finance.cheque.track'], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return prior;
      await this.lock(tx, auth, paymentId);
      const payment = await tx.payment.findFirst({ where: { id: paymentId, companyId: auth.companyId }, include: {
        supplier: { select: { supplierName: true } }, subcontractor: { select: { subcontractorName: true } },
        cheques: { where: { state: { notIn: ['RETURNED', 'CANCELLED'] } }, select: { id: true } } } });
      if (!payment) return missing();
      await this.access.assertAccess(auth, payment.projectId, tx);
      const payeeName = payment.supplier?.supplierName ?? payment.subcontractor?.subcontractorName;
      if (payment.state !== 'APPROVED' || payment.paymentDirection !== 'OUTBOUND' || !payeeName) {
        return conflict('PAYMENT_CHEQUE_SOURCE_INVALID', 'Only an approved outgoing payment can have a cheque.');
      }
      await assertPaymentNotSent(tx, auth.companyId, paymentId);
      await this.payments.assertNoInvoiceHeld(tx, auth.companyId, paymentId);
      if (payment.cheques.length) return conflict('PAYMENT_CHEQUE_EXISTS', 'This payment already has an active cheque.');
      if (input.replacesChequeId) {
        const old = await this.find(tx, auth, input.replacesChequeId);
        if (old.projectId !== payment.projectId || !['RETURNED', 'CANCELLED'].includes(old.state) || old.replacedBy.length ||
            old.payment.supplierId !== payment.supplierId || old.payment.subcontractorId !== payment.subcontractorId) {
          return conflict('PAYMENT_CHEQUE_REISSUE_INVALID', 'Choose a returned or cancelled cheque to the same payee that has not been replaced.');
        }
      }
      // Payee and amount always come from the approved Payment, never the caller.
      const { requestKey, note, ...facts } = input;
      const row = await tx.paymentCheque.create({ data: { ...facts, companyId: auth.companyId, projectId: payment.projectId, paymentId,
        payeeName, amount: payment.amount, currencyCode: payment.currencyCode, preparedByUserId: auth.userId } });
      await this.record(tx, { ...context, auth }, row, 'PREPARE', requestKey, bodyDigest, note, []);
      return this.find(tx, auth, row.id);
    });
  }

  async command(context: Context, id: string, action: ChequeAction, input: ChequeCommand) {
    const rule = chequeActions[action], failed = action === 'RETURN' || action === 'CANCEL', bodyDigest = digest([action, id, input]);
    return this.within(context.auth, [rule.permission, ...(failed ? ['finance.payment.cancel'] : [])], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return prior;
      await this.lock(tx, auth, (await this.find(tx, auth, id)).paymentId);
      const current = await this.find(tx, auth, id);
      if (current.version !== input.expectedVersion || !(rule.from as readonly string[]).includes(current.state)) {
        return conflict('PAYMENT_CHEQUE_STALE', 'The cheque has changed. Reload and review it before acting.');
      }
      if (action === 'SIGN' && current.preparedByUserId === auth.userId) {
        throw new ForbiddenException({ code: 'PAYMENT_CHEQUE_SIGNER_IS_PREPARER', detail: 'The person who prepared the cheque cannot sign it.' });
      }
      if (action === 'CLEAR' && (input.date! < current.chequeDate || input.date! < current.deliveredOn!)) {
        chequeInvalid('date', 'Clearance cannot be before the cheque date or delivery date.');
      }
      // Clearance, return and cancellation record what already happened, so a hold does not stop them.
      if (action === 'SIGN' || action === 'DELIVER') await this.payments.assertNoInvoiceHeld(tx, auth.companyId, current.paymentId);
      const evidence = await this.evidence(tx, auth, current.projectId, current.paymentId, input);
      const row = await tx.paymentCheque.update({ where: { id }, data: { state: rule.to, version: { increment: 1 },
        ...(action === 'DELIVER' ? { recipientName: input.recipientName, deliveredOn: input.date } : {}),
        ...(action === 'CLEAR' ? { clearedOn: input.date } : {}), ...(failed ? { closeReason: input.reason } : {}) } });
      await this.record(tx, { ...context, auth }, row, action, input.requestKey, bodyDigest, input.reason ?? input.note, evidence);
      // Owner decision ACC04.2: Porn's confirmation alone restores the payable.
      if (failed) await this.payments.cancelApprovedWithin(tx, { ...context, auth }, current.paymentId,
        'Cheque ' + current.chequeNumber + (action === 'RETURN' ? ' returned: ' : ' cancelled: ') + input.reason!);
      return this.find(tx, auth, id);
    });
  }

  private async evidence(tx: Tx, auth: AuthenticatedUserContext, projectId: string, paymentId: string, input: ChequeCommand) {
    const ids = [...new Set(input.evidence.map(row => row.documentId))];
    const visible = await openableEvidence(this.documents, tx, auth, projectId, { entityType: 'PAYMENT', entityId: paymentId }, ids);
    if (visible.size !== ids.length) chequeInvalid('evidence', 'Every document must be active, accessible and attached to this payment.');
    const documents = ids.length ? await tx.document.findMany({ where: { id: { in: ids }, companyId: auth.companyId, isActive: true,
      links: { some: { entityType: 'PAYMENT', entityId: paymentId } } }, select: { id: true, fileName: true, checksum: true } }) : [];
    if (documents.length !== ids.length) chequeInvalid('evidence', 'Every document must be active and attached to this payment.');
    return input.evidence.map(row => { const file = documents.find(d => d.id === row.documentId)!;
      return { ...row, fileName: file.fileName, checksum: file.checksum }; });
  }
  private async record(tx: Tx, context: Context, row: { id: string; companyId: string; projectId: string; paymentId: string; state: string; version: number; chequeNumber: string },
    action: string, requestKey: string, bodyDigest: string, note: string | null, evidence: Prisma.InputJsonArray) {
    const { id: chequeId, companyId, projectId, state, version } = row;
    await tx.paymentChequeEvent.create({ data: { companyId, projectId, chequeId, actorUserId: context.auth.userId, requestKey, bodyDigest,
      version, action, state, note, evidence } });
    await this.audit.record({ ...context, entityType: 'PAYMENT_CHEQUE', entityId: chequeId, action,
      newValues: { paymentId: row.paymentId, chequeNumber: row.chequeNumber, state, version, note, evidence } }, tx);
  }
}
