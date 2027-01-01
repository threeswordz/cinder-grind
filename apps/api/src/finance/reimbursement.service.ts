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
import { reimbursementActions, type ReimbursementAction, type ReimbursementCommand, type ReimbursementInput } from './reimbursement-contract';

type Auth = AuthenticatedUserContext;
const right = (name: string) => 'finance.reimbursement.' + name, view = right('view');
const has = (auth: Auth, name: string) => auth.permissions.includes(right(name));
/** Colleagues' claims are visible only to the people who handle them. */
export const seesColleagueClaims = (auth: Auth) => ['review', 'approve', 'pay'].some(name => has(auth, name));
const include = { claimant: person, reviewedBy: person, approvedBy: person,
  events: { orderBy: { version: 'asc' }, select: { id: true, action: true, note: true, evidence: true, recordedAt: true, actor: person } } } satisfies Prisma.EmployeeReimbursementInclude;
const stale = () => conflict('REIMBURSEMENT_RECEIPT_USED', 'This receipt is already used in another reimbursement or petty cash claim.');

@Injectable()
export class ReimbursementService {
  constructor(private readonly prisma: PrismaService, private readonly access: ProjectAccessService, private readonly audit: AuditService, private readonly documents: DocumentsService) {}

  private scope(auth: Auth) {
    return { companyId: auth.companyId, ...(seesColleagueClaims(auth) ? {} : { claimantUserId: auth.userId }) };
  }
  private async visible(tx: Tx, auth: Auth, row: Prisma.EmployeeReimbursementGetPayload<{ include: typeof include }>) {
    const events = await visibleEvidenceEvents(this.documents, tx, auth, row.projectId, { entityType: 'PROJECT', entityId: row.projectId }, row.events);
    return { ...row, events, receiptChecksum: events.some(event => event.evidence.some(paper => paper !== null && typeof paper === 'object' && !Array.isArray(paper) && paper.checksum === row.receiptChecksum)) ? row.receiptChecksum : null };
  }

  private async find(tx: Tx, auth: Auth, id: string) {
    const row = await tx.employeeReimbursement.findFirst({ where: { id, ...this.scope(auth) }, include });
    if (!row) return stepMissing('REIMBURSEMENT_NOT_FOUND');
    await this.access.assertAccess(auth, row.projectId, tx);
    return this.visible(tx, auth, row);
  }
  private async replayed(tx: Tx, auth: Auth, requestKey: string, bodyDigest: string) {
    const event = await tx.employeeReimbursementEvent.findUnique({ where: { companyId_actorUserId_requestKey: { companyId: auth.companyId, actorUserId: auth.userId, requestKey } } });
    if (!event) return null;
    if (event.bodyDigest !== bodyDigest) return conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different claim action.');
    return this.find(tx, auth, event.reimbursementId);
  }

  async projects(auth: Auth) {
    return withinStep(this.prisma, auth, [view], async (tx, live) => tx.project.findMany({ where: await this.access.scopeWhere(live, tx),
      select: { id: true, projectCode: true, projectName: true }, orderBy: { projectCode: 'asc' } }));
  }
  async list(auth: Auth, projectId: string) {
    return withinStep(this.prisma, auth, [view], async (tx, live) => {
      await this.access.assertAccess(live, projectId, tx);
      return Promise.all((await tx.employeeReimbursement.findMany({ where: { ...this.scope(live), projectId }, include, orderBy: { createdAt: 'desc' }, take: 200 })).map(row => this.visible(tx, live, row)));
    });
  }

  async create(context: StepContext, projectId: string, input: ReimbursementInput) {
    const bodyDigest = stepDigest(['SUBMIT', projectId, input]);
    return withinStep(this.prisma, context.auth, [view], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return prior;
      await this.access.assertAccess(auth, projectId, tx);
      const evidence = await projectEvidence(this.documents, tx, auth, projectId, input.evidence), receiptChecksum = evidence.find(row => row.kind === 'RECEIPT')!.checksum;
      const used = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM employee_reimbursements r WHERE r.company_id=${auth.companyId}::uuid AND r.receipt_checksum=${receiptChecksum} AND r.state NOT IN ('REJECTED','CANCELLED')
        UNION ALL SELECT 1 FROM petty_cash_events e JOIN petty_cash_requests q ON q.id=e.request_id WHERE e.company_id=${auth.companyId}::uuid AND q.state NOT IN ('REJECTED','CANCELLED')
          AND e.evidence @> ${JSON.stringify([{ checksum: receiptChecksum }])}::jsonb LIMIT 1`;
      if (used.length) return stale();
      const { requestKey, evidence: _evidence, ...facts } = input;
      // The claimant does not choose the route: it follows their granted rights, and without one the site check applies.
      const row = await tx.employeeReimbursement.create({ data: { ...facts, companyId: auth.companyId, projectId, claimantUserId: auth.userId, receiptChecksum, needsReview: !has(auth, 'direct') && !has(auth, 'review') } });
      await this.record(tx, { ...context, auth }, row, 'SUBMIT', requestKey, bodyDigest, null, evidence);
      return this.find(tx, auth, row.id);
    });
  }

  async command(context: StepContext, id: string, action: ReimbursementAction, input: ReimbursementCommand) {
    const rule = reimbursementActions[action], bodyDigest = stepDigest([action, id, input]);
    const needed = action === 'REVIEW' ? ['review'] : action === 'APPROVE' ? ['approve'] : action === 'PAY' || action === 'FAIL' ? ['pay'] : [];
    return withinStep(this.prisma, context.auth, [view, ...needed.map(right)], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return prior;
      await tx.$queryRaw`SELECT id FROM employee_reimbursements WHERE id=${id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
      const row = await this.find(tx, auth, id), own = row.claimant.id === auth.userId;
      if (row.version !== input.expectedVersion) return conflict('REIMBURSEMENT_STALE', 'This claim has changed. Reload and review it.');
      const checking = row.state === 'SUBMITTED' && row.needsReview;
      if (!(rule.from as readonly string[]).includes(row.state) || action === 'REVIEW' && !row.needsReview || action === 'APPROVE' && checking || ['RECEIVE', 'FAIL'].includes(action) && row.paymentMethod !== 'TRANSFER') {
        return conflict('REIMBURSEMENT_STEP_INVALID', 'This claim cannot take that step now.');
      }
      if (['CANCEL', 'RECEIVE'].includes(action) && !own) denied('REIMBURSEMENT_CLAIMANT_ONLY', 'Only the claimant can do this.');
      if (['REVIEW', 'APPROVE', 'REJECT'].includes(action) && own) denied('REIMBURSEMENT_SELF_DECISION', 'Someone else must decide your own claim.');
      // Owner decision D5: whatever else the claimant may do, someone else records the money paid to them.
      if (action === 'PAY' && own) denied('REIMBURSEMENT_SELF_PAYMENT', 'Someone else must record the payment of your own claim.');
      if (action === 'APPROVE' && row.reviewedBy?.id === auth.userId) denied('REIMBURSEMENT_SELF_DECISION', 'Someone other than the reviewer must approve this claim.');
      if (action === 'REJECT' && !has(auth, checking ? 'review' : 'approve')) denied('PERMISSION_DENIED', 'You cannot reject this claim at this step.');
      if (action === 'PAY' && input.date! < row.spentOn) invalid('date', 'Cannot be before the expense.');
      const evidence = await projectEvidence(this.documents, tx, auth, row.projectId, input.evidence);
      const next = await tx.employeeReimbursement.update({ where: { id }, data: { state: rule.to, version: { increment: 1 },
        ...(action === 'REVIEW' ? { reviewedByUserId: auth.userId } : {}), ...(action === 'APPROVE' ? { approvedByUserId: auth.userId } : {}),
        ...(action === 'REJECT' || action === 'CANCEL' ? { closeReason: input.reason } : {}),
        ...(action === 'PAY' ? { paymentMethod: input.method, paidOn: input.date, paymentReference: input.reference } : {}),
        // A failed transfer leaves the approved claim owed again.
        ...(action === 'FAIL' ? { paymentMethod: null, paidOn: null, paymentReference: null } : {}) } });
      const note = action === 'PAY' ? [input.method === 'CASH' ? 'Cash' : 'Transfer ' + input.reference, input.date!.toISOString().slice(0, 10), input.note].filter(Boolean).join(' · ') : input.reason ?? input.note;
      await this.record(tx, { ...context, auth }, next, action, input.requestKey, bodyDigest, note, evidence);
      return this.find(tx, auth, id);
    });
  }

  private async record(tx: Tx, context: StepContext, row: { id: string; companyId: string; projectId: string; version: number; state: string; amount: Prisma.Decimal }, action: string, requestKey: string, bodyDigest: string,
    note: string | null, evidence: StoredEvidence[]) {
    await tx.employeeReimbursementEvent.create({ data: { companyId: row.companyId, projectId: row.projectId, reimbursementId: row.id, version: row.version, state: row.state, actorUserId: context.auth.userId, requestKey, bodyDigest, action, note, evidence } });
    await this.audit.record({ ...context, entityType: 'EMPLOYEE_REIMBURSEMENT', entityId: row.id, action, newValues: { state: row.state, version: row.version, amount: row.amount.toFixed(2), note, evidence } }, tx);
  }
}
