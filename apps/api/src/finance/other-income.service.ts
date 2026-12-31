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
import { incomeActions, proofKind, type IncomeAction, type IncomeCommand, type IncomeInput } from './other-income-contract';

type Auth = AuthenticatedUserContext;
const right = (name: string) => 'finance.other_income.' + name, view = right('view');
const include = { preparedBy: person, approvedBy: person,
  events: { orderBy: { version: 'asc' }, select: { id: true, action: true, note: true, evidence: true, recordedAt: true, actor: person } } } satisfies Prisma.OtherIncomeInclude;

@Injectable()
export class OtherIncomeService {
  constructor(private readonly prisma: PrismaService, private readonly access: ProjectAccessService, private readonly audit: AuditService, private readonly documents: DocumentsService) {}

  private async visible(tx: Tx, auth: Auth, row: Prisma.OtherIncomeGetPayload<{ include: typeof include }>) {
    const events = await visibleEvidenceEvents(this.documents, tx, auth, row.projectId, { entityType: 'PROJECT', entityId: row.projectId }, row.events);
    return { ...row, events, proofChecksum: events.some(event => event.evidence.some(paper => paper !== null && typeof paper === 'object' && !Array.isArray(paper) && paper.checksum === row.proofChecksum)) ? row.proofChecksum : null };
  }

  private async find(tx: Tx, auth: Auth, id: string) {
    const row = await tx.otherIncome.findFirst({ where: { id, companyId: auth.companyId }, include });
    if (!row) return stepMissing('OTHER_INCOME_NOT_FOUND');
    await this.access.assertAccess(auth, row.projectId, tx);
    return this.visible(tx, auth, row);
  }
  private async replayed(tx: Tx, auth: Auth, requestKey: string, bodyDigest: string) {
    const event = await tx.otherIncomeEvent.findUnique({ where: { companyId_actorUserId_requestKey: { companyId: auth.companyId, actorUserId: auth.userId, requestKey } } });
    if (!event) return null;
    if (event.bodyDigest !== bodyDigest) return conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different action.');
    return this.find(tx, auth, event.incomeId);
  }

  async projects(auth: Auth) {
    return withinStep(this.prisma, auth, [view], async (tx, live) => tx.project.findMany({ where: await this.access.scopeWhere(live, tx),
      select: { id: true, projectCode: true, projectName: true }, orderBy: { projectCode: 'asc' } }));
  }
  async list(auth: Auth, projectId: string) {
    return withinStep(this.prisma, auth, [view], async (tx, live) => {
      await this.access.assertAccess(live, projectId, tx);
      return Promise.all((await tx.otherIncome.findMany({ where: { companyId: live.companyId, projectId }, include, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] })).map(row => this.visible(tx, live, row)));
    });
  }

  async create(context: StepContext, projectId: string, input: IncomeInput) {
    const bodyDigest = stepDigest(['SUBMIT', projectId, input]);
    return withinStep(this.prisma, context.auth, [view, right('prepare')], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return prior;
      await this.access.assertAccess(auth, projectId, tx);
      const papers = await projectEvidence(this.documents, tx, auth, projectId, input.evidence), { requestKey, evidence: _evidence, ...facts } = input;
      const row = await tx.otherIncome.create({ data: { ...facts, companyId: auth.companyId, projectId, preparedByUserId: auth.userId } });
      await this.record(tx, { ...context, auth }, row, 'SUBMIT', requestKey, bodyDigest, null, papers);
      return this.find(tx, auth, row.id);
    });
  }

  async command(context: StepContext, id: string, action: IncomeAction, input: IncomeCommand) {
    const rule = incomeActions[action], bodyDigest = stepDigest([action, id, input]);
    return withinStep(this.prisma, context.auth, [view, right(rule.right)], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return prior;
      await tx.$queryRaw`SELECT id FROM other_incomes WHERE id=${id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
      const row = await this.find(tx, auth, id), receipt = input.receipt;
      if (row.version !== input.expectedVersion) return conflict('OTHER_INCOME_STALE', 'This record has changed. Reload and review it.');
      if (!rule.from.split('|').includes(row.state) || action === 'RETURN' && row.receivedMethod === 'CASH') return conflict('OTHER_INCOME_STEP_INVALID', 'This record cannot take that step now.');
      if (rule.right === 'approve' && row.preparedBy.id === auth.userId) denied('OTHER_INCOME_SELF_DECISION', 'Someone else must decide income you recorded.');
      if (receipt && receipt.withheld.gte(row.amount)) invalid('withheld', 'Must be less than the agreed amount.');
      const papers = await projectEvidence(this.documents, tx, auth, row.projectId, input.evidence);
      const proofChecksum = receipt ? papers.find(paper => paper.kind === proofKind(receipt.method))!.checksum : null;
      if (proofChecksum && await tx.otherIncome.count({ where: { companyId: auth.companyId, proofChecksum } })) return conflict('OTHER_INCOME_PROOF_USED', 'This paper already proves another receipt.');
      const next = await tx.otherIncome.update({ where: { id }, data: { state: rule.to, version: { increment: 1 }, ...(action === 'APPROVE' ? { approvedByUserId: auth.userId } : {}), ...(rule.to === 'REJECTED' || rule.to === 'CANCELLED' ? { closeReason: input.reason } : {}),
        ...(receipt ? { receivedMethod: receipt.method, receivedOn: receipt.date, receivedReference: receipt.reference, withheldAmount: receipt.withheld, proofChecksum } : {}),
        // Money that went back leaves the approved income owed again.
        ...(action === 'RETURN' ? { receivedMethod: null, receivedOn: null, receivedReference: null, withheldAmount: null, proofChecksum: null } : {}) } });
      const note = receipt ? [receipt.method, receipt.reference, receipt.date.toISOString().slice(0, 10), receipt.withheld.isZero() ? null : 'Tax withheld ' + receipt.withheld.toFixed(2), input.note].filter(Boolean).join(' · ') : input.reason ?? input.note;
      await this.record(tx, { ...context, auth }, next, action, input.requestKey, bodyDigest, note, papers);
      return this.find(tx, auth, id);
    });
  }

  private async record(tx: Tx, context: StepContext, row: Prisma.OtherIncomeGetPayload<object>, action: string, requestKey: string, bodyDigest: string, note: string | null, evidence: StoredEvidence[]) {
    await tx.otherIncomeEvent.create({ data: { companyId: row.companyId, projectId: row.projectId, incomeId: row.id, version: row.version, state: row.state, actorUserId: context.auth.userId, requestKey, bodyDigest, action, note, evidence } });
    await this.audit.record({ ...context, entityType: 'OTHER_INCOME', entityId: row.id, action, newValues: { projectId: row.projectId, kind: row.kind, state: row.state, version: row.version, amount: row.amount.toFixed(2), withheld: row.withheldAmount?.toFixed(2) ?? null, note, evidence } }, tx);
  }
}
