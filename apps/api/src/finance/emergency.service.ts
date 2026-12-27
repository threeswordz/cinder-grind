import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { emergencyActions, type EmergencyAction, type EmergencyCommand, type IncidentInput } from './emergency-contract';
import { person, projectEvidence, stepConflict as conflict, stepDenied as denied, stepDigest, stepMissing, withinStep, type StepContext, type StepTx as Tx, type StoredEvidence } from './finance-step';
import { chequeInvalid as invalid, chequeToday } from './payment-cheque-contract';

type Auth = AuthenticatedUserContext;
const right = (name: string) => 'finance.emergency.' + name, view = right('view');
const include = { authorisedBy: person, spends: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { recordedBy: person } },
  events: { orderBy: { version: 'asc' }, select: { id: true, spendId: true, action: true, note: true, evidence: true, recordedAt: true, actor: person } } } satisfies Prisma.EmergencyIncidentInclude;
type Row = Prisma.EmergencyIncidentGetPayload<{ include: typeof include }>;
const spent = (rows: Row['spends']) => rows.reduce((sum, row) => row.state === 'RECORDED' ? sum.plus(row.amount) : sum, new Prisma.Decimal(0));

/** Records and reviews emergency spending. It pays nothing, orders nothing and changes no budget. */
@Injectable()
export class EmergencyService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly access: ProjectAccessService) {}

  private async find(tx: Tx, auth: Auth, id: string): Promise<Row> {
    const row = await tx.emergencyIncident.findFirst({ where: { id, companyId: auth.companyId }, include }) ?? stepMissing('EMERGENCY_NOT_FOUND');
    await this.access.assertAccess(auth, row.projectId, tx);
    return row;
  }
  private shown(row: Row) {
    return { ...row, spent: spent(row.spends).toFixed(2), remaining: row.limitAmount.minus(spent(row.spends)).toFixed(2) };
  }
  private async replayed(tx: Tx, auth: Auth, requestKey: string, bodyDigest: string) {
    const event = await tx.emergencyEvent.findUnique({ where: { companyId_actorUserId_requestKey: { companyId: auth.companyId, actorUserId: auth.userId, requestKey } } });
    if (!event) return null;
    if (event.bodyDigest !== bodyDigest) return conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different action.');
    return this.shown(await this.find(tx, auth, event.incidentId));
  }

  async projects(auth: Auth) {
    return withinStep(this.prisma, auth, [view], async (tx, live) => tx.project.findMany({ where: await this.access.scopeWhere(live, tx),
      select: { id: true, projectCode: true, projectName: true }, orderBy: { projectCode: 'asc' } }));
  }
  async list(auth: Auth, projectId: string) {
    return withinStep(this.prisma, auth, [view], async (tx, live) => {
      await this.access.assertAccess(live, projectId, tx);
      return (await tx.emergencyIncident.findMany({ where: { companyId: live.companyId, projectId }, include, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 200 })).map(row => this.shown(row));
    });
  }
  async create(context: StepContext, projectId: string, input: IncidentInput) {
    const bodyDigest = stepDigest(['AUTHORISE', projectId, input]);
    return withinStep(this.prisma, context.auth, [view, right('authorize')], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return prior;
      await this.access.assertAccess(auth, projectId, tx);
      const { requestKey, ...facts } = input;
      const row = await tx.emergencyIncident.create({ data: { ...facts, companyId: auth.companyId, projectId, authorisedByUserId: auth.userId } });
      await this.record(tx, { ...context, auth }, row, null, 'AUTHORISE', requestKey, bodyDigest, 'Limit ' + input.limitAmount.toFixed(2), []);
      return this.shown(await this.find(tx, auth, row.id));
    });
  }

  async command(context: StepContext, id: string, action: EmergencyAction, input: EmergencyCommand) {
    const rule = emergencyActions[action], bodyDigest = stepDigest([action, id, input]);
    return withinStep(this.prisma, context.auth, [view], async (tx, auth) => {
      const holds = (name: string) => auth.permissions.includes(right(name));
      if (!rule.rights.some(holds)) denied('PERMISSION_DENIED', 'You may not take this step.');
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return prior;
      await tx.$queryRaw`SELECT id FROM emergency_incidents WHERE id=${id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
      const row = await this.find(tx, auth, id);
      if (row.version !== input.expectedVersion) return conflict('EMERGENCY_STALE', 'This record has changed. Reload and review it.');
      if (!rule.from.split('|').includes(row.state)) return conflict('EMERGENCY_STEP_INVALID', 'This incident cannot take that step now.');

      // A return belongs to whoever is due to check next, so it carries that check's rules.
      const check = action === 'CHECK_WORK' || action === 'RETURN' && row.state === 'CLOSED' ? 'work' : action === 'CHECK_FINANCE' || action === 'RETURN' ? 'finance' : null;
      if (check) {
        if (!holds('review_' + check)) denied('PERMISSION_DENIED', 'You may not take this step.');
        const checkedWork = [...row.events].reverse().find(event => event.action === 'CHECK_WORK')?.actor.id;
        if (row.spends.some(item => item.recordedBy.id === auth.userId) || check === 'finance' && (row.authorisedBy.id === auth.userId || checkedWork === auth.userId))
          denied('EMERGENCY_SELF_REVIEW', 'Someone else must check this incident.');
      }

      let spend: Prisma.EmergencySpendGetPayload<object> | null = null, papers: StoredEvidence[] = [], note = input.note;
      if (input.spend) {
        if (row.authorisedBy.id === auth.userId) denied('EMERGENCY_SELF_SPEND', 'The person who set the limit cannot record spending against it.');
        if (input.spend.spentOn.toISOString().slice(0, 10) < chequeToday(row.createdAt)) invalid('spentOn', 'The limit must be set before the money is spent.');
        if (input.spend.amount.gt(row.limitAmount.minus(spent(row.spends)))) invalid('amount', 'More than the limit for this incident still allows.');
        papers = await projectEvidence(tx, auth.companyId, row.projectId, input.evidence);
        const proofChecksum = papers.find(paper => paper.kind === 'PROOF')!.checksum;
        if (await tx.emergencySpend.count({ where: { companyId: auth.companyId, proofChecksum, state: 'RECORDED' } })) return conflict('EMERGENCY_PROOF_USED', 'This paper already proves other spending.');
        spend = await tx.emergencySpend.create({ data: { ...input.spend, companyId: auth.companyId, incidentId: id, proofChecksum, recordedByUserId: auth.userId } });
        note = input.spend.amount.toFixed(2) + ' · ' + input.spend.description;
      } else if (input.spendId) {
        const chosen = row.spends.find(item => item.id === input.spendId) ?? stepMissing('EMERGENCY_SPEND_NOT_FOUND');
        if (chosen.state !== 'RECORDED') return conflict('EMERGENCY_STEP_INVALID', 'This spending was already withdrawn.');
        spend = await tx.emergencySpend.update({ where: { id: chosen.id }, data: { state: 'WITHDRAWN' } });
        note = chosen.amount.toFixed(2) + ' · ' + input.note;
      }
      const next = await tx.emergencyIncident.update({ where: { id }, data: { version: { increment: 1 }, state: rule.to } });
      await this.record(tx, { ...context, auth }, next, spend, action, input.requestKey, bodyDigest, note, papers);
      return this.shown(await this.find(tx, auth, id));
    });
  }
  private async record(tx: Tx, context: StepContext, row: Prisma.EmergencyIncidentGetPayload<object>, spend: Prisma.EmergencySpendGetPayload<object> | null, action: string, requestKey: string, bodyDigest: string, note: string | null, evidence: StoredEvidence[]) {
    const shared = { spendId: spend?.id ?? null, spendState: spend?.state ?? null, state: row.state, version: row.version, note, evidence };
    await tx.emergencyEvent.create({ data: { ...shared, companyId: row.companyId, incidentId: row.id, actorUserId: context.auth.userId, requestKey, bodyDigest, action } });
    await this.audit.record({ ...context, entityType: 'EMERGENCY_INCIDENT', entityId: row.id, action, newValues: { ...shared, projectId: row.projectId, incidentType: row.incidentType, limit: row.limitAmount.toFixed(2), amount: spend?.amount.toFixed(2) ?? null } }, tx);
  }
}
