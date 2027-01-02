import {
  ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import { DocumentsService } from '../documents/documents.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import {
  applySiteChange, replaySiteChange, siteChangeConflicted, siteChangeResult, SITE_CHANGE_ACTIONS, SITE_CHANGE_ENTITY, SITE_CHANGE_PREPARE,
  SITE_CHANGE_PREPARER, SITE_CHANGE_REVIEW,
  STAGE_ROLE, type SiteChangeContent, type SiteChangeEvent, type SiteChangeEvidence, type SiteChangeInput, type SiteChangeState,
} from './site-change-contract';

type Context = { auth: AuthenticatedUserContext; correlationId?: string };
type Tx = Prisma.TransactionClient;
/** The last request of the previous page: open or finished, when submitted (microseconds), and its number. */
type Page = { open: number; at: string; id: string };
const REQUIRED = ['projects.project.view', 'documents.document.view'];
const LIST_LIMIT = 500;
const eventSelect = { id: true, entityId: true, action: true, actorUserId: true, occurredAt: true, newValues: true } as const;

const conflict = (code: string, detail: string): never => { throw new ConflictException({ code, detail }); };
const denied = (code: string, detail: string): never => { throw new ForbiddenException({ code, detail }); };
const stale = () => conflict('SITE_CHANGE_STALE', 'This request changed. Refresh and check it again.');

@Injectable()
export class SiteChangeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly documents: DocumentsService,
    private readonly audit: AuditService,
  ) {}

  /** One Project: everything. No Project: only what waits for this person. */
  list(request: AuthenticatedUserContext, projectId?: string, after?: Page) {
    return this.run(request, async (tx, auth) => {
      this.assertViewer(auth);
      if (projectId) await this.access.assertAccess(auth, projectId, tx);
      const projects = await tx.project.findMany({
        where: projectId ? { id: projectId, companyId: auth.companyId }
          : { AND: [await this.access.scopeWhere(auth, tx), { companyId: auth.companyId, isActive: true }] },
        select: { id: true, projectCode: true, projectName: true, isActive: true },
      });
      const byId = new Map(projects.map((row) => [row.id, row]));
      const roots = projects.length ? await this.roots(tx, auth, [...byId.keys()], !projectId, after) : [];
      const last = roots[LIST_LIMIT - 1];
      const states = await this.states(tx, auth, roots.slice(0, LIST_LIMIT).map((row) => row.id));
      const shown = states.filter((state) => projectId ||
        this.canDecide(auth, state) || (state.status === 'RETURNED' && this.isPreparer(auth) && state.preparerIds.includes(auth.userId)));
      const users = new Map((await tx.user.findMany({
        where: {
          companyId: auth.companyId,
          id: { in: [...new Set(shown.flatMap((s) => [...s.preparerIds, ...s.decisions.map((d) => d.userId)]))] },
        },
        select: { id: true, displayName: true },
      })).map((row) => [row.id, row.displayName]));
      const files = await this.visibleFiles(tx, auth, shown);
      return {
        canSubmit: Boolean(projectId && byId.get(projectId)?.isActive && this.isPreparer(auth)),
        truncated: roots.length > LIST_LIMIT,
        // Everything of one Project stays readable, page by page.
        next: projectId && roots.length > LIST_LIMIT ? last!.open + '.' + last!.at + '.' + last!.id : null,
        requests: shown.map((state) => {
          // Only documents this person may open: no number, checksum or count of any other.
          const shownContent = ({ evidence, ...content }: SiteChangeContent) => ({
            content, files: evidence.flatMap((row) => files.has(row.id) ? [{ id: row.id, fileName: files.get(row.id)! }] : []),
          });
          const { preparerIds: _preparers, versions, decisions, content, ...rest } = state;
          const project = byId.get(state.projectId)!;
          return {
            ...rest,
            ...shownContent(content),
            project: { id: project.id, projectCode: project.projectCode, projectName: project.projectName },
            versions: versions.map((row) => ({ version: row.version, at: row.at, by: users.get(row.userId) ?? null, ...shownContent(row.content) })),
            decisions: decisions.map((row) => ({
              version: row.version, stage: row.stage, decision: row.decision, note: row.note,
              at: row.at, by: users.get(row.userId) ?? null,
            })),
            canDecide: project.isActive && this.canDecide(auth, state),
            canRevise: project.isActive && state.status === 'RETURNED' && this.isPreparer(auth),
            canWithdraw: this.isPreparer(auth) && (state.status === 'PENDING' || state.status === 'RETURNED'),
          };
        }),
      };
    });
  }

  /**
   * Which requests to show, chosen before the limit applies. Waiting work comes
   * oldest first, so neither newer nor finished requests can push it out. In one
   * Project, open requests come before finished ones.
   */
  private roots(tx: Tx, auth: AuthenticatedUserContext, projectIds: string[], waitingOnly: boolean, after?: Page) {
    const stages = auth.permissions.includes(SITE_CHANGE_REVIEW)
      ? Object.entries(STAGE_ROLE).filter(([, role]) => auth.roleCodes.includes(role)).map(([stage]) => stage) : [];
    const at = Prisma.sql`(extract(epoch FROM root.occurred_at) * 1000000)::bigint`;
    const open = Prisma.sql`latest.new_values->'result'->>'status' IN ('PENDING', 'RETURNED')`;
    const mine = Prisma.sql`EXISTS (
      SELECT 1 FROM audit_logs own
      WHERE own.company_id = root.company_id AND own.entity_type = root.entity_type AND own.entity_id = root.entity_id
        AND own.actor_user_id = ${auth.userId}::uuid AND own.action IN ('SUBMIT', 'REVISE'))`;
    // The same people siteChangeConflicted refuses: any preparer, and whoever decided on this version.
    const decided = Prisma.sql`EXISTS (
      SELECT 1 FROM audit_logs own
      WHERE own.company_id = root.company_id AND own.entity_type = root.entity_type AND own.entity_id = root.entity_id
        AND own.actor_user_id = ${auth.userId}::uuid AND own.action = 'DECIDE'
        AND own.new_values->'result'->>'version' = latest.new_values->'result'->>'version')`;
    const waiting = Prisma.sql`(
      (latest.new_values->'result'->>'status' = 'RETURNED' AND ${this.isPreparer(auth)} AND ${mine})
      OR (latest.new_values->'result'->>'status' = 'PENDING'
        AND latest.new_values->'result'->'waiting' ?| ${stages}::text[] AND NOT ${mine} AND NOT ${decided}))`;
    // Keep both event lookups correlated to the request's full audit index key.
    // Generic prepared plans otherwise underestimate the JSON predicates and can
    // rescan a company's entire event set for every root (and again for every leaf).
    // OFFSET 0 prevents flattening these lookups; it does not limit their results.
    // Finished requests never reopen, so a request that changes between two pages moves
    // later in this order: it may be seen twice, never missed.
    return tx.$queryRaw<{ id: string; open: number; at: string }[]>`
      SELECT root.entity_id::text AS id, (${open})::int AS open, ${at}::text AS at
      FROM audit_logs root
      JOIN LATERAL (
        SELECT event.id, event.company_id, event.entity_type, event.entity_id, event.action, event.occurred_at, event.new_values
        FROM audit_logs event
        WHERE event.company_id = root.company_id AND event.entity_type = root.entity_type AND event.entity_id = root.entity_id
        OFFSET 0
      ) latest ON TRUE
      WHERE root.company_id = ${auth.companyId}::uuid AND root.entity_type = ${SITE_CHANGE_ENTITY}
        AND root.action = 'SUBMIT' AND root.new_values->>'projectId' = ANY(${projectIds}::text[])
        AND latest.action = ANY(${[...SITE_CHANGE_ACTIONS]}::text[])
        AND NOT EXISTS (
          SELECT 1 FROM audit_logs later
          WHERE later.company_id = latest.company_id AND later.entity_type = latest.entity_type
            AND later.entity_id = latest.entity_id AND later.new_values->>'previousEventId' = latest.id::text
          OFFSET 0)
        ${waitingOnly ? Prisma.sql`AND ${waiting}` : Prisma.empty}
        ${after ? Prisma.sql`AND ((${open})::int, ${at}, root.entity_id) < (${after.open}::int, ${after.at}::bigint, ${after.id}::uuid)` : Prisma.empty}
      ORDER BY ${waitingOnly ? Prisma.sql`latest.occurred_at, latest.id`
        : Prisma.sql`(${open}) DESC, root.occurred_at DESC, root.entity_id DESC`}
      LIMIT ${LIST_LIMIT + 1}`;
  }

  submit(context: Context, projectId: string, requestId: string, input: SiteChangeInput) {
    return this.run(context.auth, async (tx, auth) => {
      await this.assertPreparer(tx, auth, projectId);
      await this.lock(tx, auth, requestId);
      const events = await this.events(tx, auth, [requestId]);
      const { documentIds, ...content } = input;
      const evidence = await this.evidence(tx, auth, projectId, documentIds);
      if (events.length) {
        // The same person sending the same form again gets the first result.
        const state = this.replay(requestId, events);
        const first = state.versions[0]!;
        if (state.projectId === projectId && first.userId === auth.userId &&
          this.same(first.content, { ...content, evidence })) return this.receipt(state);
        return conflict('SITE_CHANGE_REQUEST_REUSED', 'This request number is already used.');
      }
      return this.append({ ...context, auth }, tx, requestId, [], 'SUBMIT', { projectId, content: { ...content, evidence } });
    });
  }

  revise(context: Context, id: string, expectedEventId: string, input: SiteChangeInput) {
    return this.change(context, id, expectedEventId, async (tx, auth, state) => {
      await this.assertPreparer(tx, auth, state.projectId);
      if (state.status !== 'RETURNED') stale();
      const { documentIds, ...content } = input;
      return ['REVISE', { content: { ...content, evidence: await this.evidence(tx, auth, state.projectId, documentIds) } }];
    });
  }

  withdraw(context: Context, id: string, expectedEventId: string, note: string) {
    return this.change(context, id, expectedEventId, async (tx, auth, state) => {
      await this.assertPreparer(tx, auth, state.projectId, false);
      if (state.status !== 'PENDING' && state.status !== 'RETURNED') stale();
      return ['WITHDRAW', { note }];
    });
  }

  decide(context: Context, id: string, expectedEventId: string, decision: 'APPROVE' | 'RETURN', note: string | null) {
    return this.change(context, id, expectedEventId, async (tx, auth, state) => {
      this.assertAction(auth, SITE_CHANGE_REVIEW);
      if (state.status !== 'PENDING') return stale();
      const stage = this.stageFor(auth, state);
      if (!stage) return denied('SITE_CHANGE_ROLE_REQUIRED', 'This request is waiting for a different role.');
      if (siteChangeConflicted(state, auth.userId)) {
        return denied('SITE_CHANGE_INDEPENDENT_REVIEW_REQUIRED', 'Someone who has not acted on this request must decide.');
      }
      await this.assertActiveProject(tx, auth, state.projectId);
      // Decide on the same drawings and photos that were submitted.
      // Returning stays possible when one has since been archived.
      if (decision === 'APPROVE') {
        const now = await this.evidence(tx, auth, state.projectId, state.content.evidence.map((row) => row.id));
        if (!this.same(now, state.content.evidence)) {
          return conflict('SITE_CHANGE_EVIDENCE_CHANGED', 'An attached document changed. Return the request instead.');
        }
      }
      return ['DECIDE', { stage, decision, note }];
    });
  }

  private change(
    context: Context, id: string, expectedEventId: string,
    work: (tx: Tx, auth: AuthenticatedUserContext, state: SiteChangeState) => Promise<[string, Record<string, unknown>]>,
  ) {
    return this.run(context.auth, async (tx, auth) => {
      this.assertViewer(auth);
      await this.lock(tx, auth, id);
      const events = await this.events(tx, auth, [id]);
      if (!events.length) throw this.notFound();
      const state = this.replay(id, events);
      await this.access.assertAccess(auth, state.projectId, tx);
      if (state.latestEventId !== expectedEventId) stale();
      const [action, values] = await work(tx, auth, state);
      return this.append({ ...context, auth }, tx, id, events, action, { projectId: state.projectId, ...values }, state.latestEventId);
    });
  }

  private async append(
    context: Context, tx: Tx, id: string, events: SiteChangeEvent[], action: string,
    values: Record<string, unknown>, previousEventId: string | null = null,
  ) {
    // The rules decide the result first; the saved event states it.
    const before = events.length ? this.replay(id, events) : null;
    const result = siteChangeResult(applySiteChange(id, before, {
      id, action, actorUserId: context.auth.userId, occurredAt: new Date(), newValues: values,
    }, values));
    await this.audit.record({
      ...context, entityType: SITE_CHANGE_ENTITY, entityId: id, action, newValues: { ...values, previousEventId, result },
    }, tx);
    // Read back through the same rules every reader uses, or save nothing.
    const saved = await this.events(tx, context.auth, [id]);
    if (saved.length !== events.length + 1) stale();
    return this.receipt(this.replay(id, saved));
  }

  private receipt(state: SiteChangeState) {
    return {
      id: state.id, projectId: state.projectId, latestEventId: state.latestEventId,
      version: state.version, status: state.status, waiting: state.waiting,
    };
  }

  private async run<T>(request: AuthenticatedUserContext, work: (tx: Tx, auth: AuthenticatedUserContext) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await withXpAuthorityRead(this.prisma, request, ({ tx, auth }) => work(tx, auth));
      } catch (error) {
        const clash = error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2034' || (error.code === 'P2010' && ['40001', '40P01'].includes(String(error.meta?.code))));
        if (!clash) throw error;
        if (attempt === 3) return stale();
      }
    }
  }

  private lock(tx: Tx, auth: AuthenticatedUserContext, id: string) {
    return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'site-change:' + auth.companyId + ':' + id}, 0))`;
  }

  private events(tx: Tx, auth: AuthenticatedUserContext, ids: string[]) {
    return tx.auditLog.findMany({
      where: { companyId: auth.companyId, entityType: SITE_CHANGE_ENTITY, entityId: { in: ids }, action: { in: [...SITE_CHANGE_ACTIONS] } },
      select: eventSelect,
    });
  }

  private async states(tx: Tx, auth: AuthenticatedUserContext, ids: string[]) {
    if (!ids.length) return [];
    const grouped = new Map<string, SiteChangeEvent[]>(ids.map((id) => [id, []]));
    for (const event of await this.events(tx, auth, ids)) grouped.get(event.entityId)!.push(event);
    return ids.map((id) => this.replay(id, grouped.get(id)!));
  }

  private replay(id: string, events: readonly SiteChangeEvent[]) {
    try { return replaySiteChange(id, events); }
    catch { return conflict('SITE_CHANGE_HISTORY_INVALID', 'The saved history of this request is not valid.'); }
  }

  private same(left: unknown, right: unknown) {
    const ordered = (value: unknown): unknown => Array.isArray(value) ? value.map(ordered)
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, ordered(v)])) : value;
    return JSON.stringify(ordered(left)) === JSON.stringify(ordered(right));
  }

  private isPreparer(auth: AuthenticatedUserContext) {
    return auth.roleCodes.includes(SITE_CHANGE_PREPARER) && auth.permissions.includes(SITE_CHANGE_PREPARE);
  }

  /** Seeing a request never includes acting on it, whatever the role. Checked again on the live session. */
  private assertAction(auth: AuthenticatedUserContext, permission: string) {
    if (!auth.permissions.includes(permission)) denied('SITE_CHANGE_ACTION_DENIED', 'You can view change requests, but not take this action.');
  }

  private stageFor(auth: AuthenticatedUserContext, state: SiteChangeState) {
    return state.waiting.find((stage) => auth.roleCodes.includes(STAGE_ROLE[stage]));
  }

  private canDecide(auth: AuthenticatedUserContext, state: SiteChangeState) {
    return auth.permissions.includes(SITE_CHANGE_REVIEW) && state.status === 'PENDING' && Boolean(this.stageFor(auth, state)) && !siteChangeConflicted(state, auth.userId);
  }

  // Requests hold prices, so site roles without a part in the workflow cannot read them.
  private assertViewer(auth: AuthenticatedUserContext) {
    if (!REQUIRED.every((code) => auth.permissions.includes(code)) ||
      ![SITE_CHANGE_PREPARER, ...Object.values(STAGE_ROLE)].some((role) => auth.roleCodes.includes(role))) {
      denied('SITE_CHANGE_VIEW_DENIED', 'You do not have access to change requests.');
    }
  }

  private async assertPreparer(tx: Tx, auth: AuthenticatedUserContext, projectId: string, mustBeActive = true) {
    this.assertViewer(auth);
    this.assertAction(auth, SITE_CHANGE_PREPARE);
    if (!this.isPreparer(auth)) denied('SITE_CHANGE_MANAGER_REQUIRED', 'Only the Project Manager can prepare a change request.');
    await this.access.assertAccess(auth, projectId, tx);
    if (mustBeActive) await this.assertActiveProject(tx, auth, projectId);
  }

  private async assertActiveProject(tx: Tx, auth: AuthenticatedUserContext, projectId: string) {
    const project = await tx.project.findFirst({ where: { id: projectId, companyId: auth.companyId, isActive: true }, select: { id: true } });
    if (!project) conflict('SITE_CHANGE_PROJECT_ARCHIVED', 'An archived Project cannot take this action.');
  }

  private documentRows(tx: Tx, auth: AuthenticatedUserContext, projectIds: string[], ids: string[]) {
    return tx.document.findMany({
      where: { id: { in: ids }, companyId: auth.companyId, isActive: true, links: { some: { entityType: 'PROJECT', entityId: { in: projectIds } } } },
      select: { id: true, fileName: true, checksum: true, links: { select: { entityType: true, entityId: true } } },
    });
  }

  private async evidence(tx: Tx, auth: AuthenticatedUserContext, projectId: string, ids: string[]): Promise<SiteChangeEvidence[]> {
    const rows = await this.documents.filterSourceDocuments(auth, projectId, await this.documentRows(tx, auth, [projectId], ids), tx);
    if (rows.length !== ids.length || rows.some((row) => !row.checksum)) {
      throw new UnprocessableEntityException({
        code: 'SITE_CHANGE_DOCUMENT_UNAVAILABLE', detail: 'Choose current documents of this Project that you can open.',
      });
    }
    return rows.map((row) => ({ id: row.id, checksum: row.checksum! })).sort((a, b) => a.id < b.id ? -1 : 1);
  }

  private async visibleFiles(tx: Tx, auth: AuthenticatedUserContext, states: SiteChangeState[]) {
    const names = new Map<string, string>();
    for (const projectId of new Set(states.map((state) => state.projectId))) {
      const ids = states.filter((state) => state.projectId === projectId).flatMap((state) =>
        state.versions.flatMap((version) => version.content.evidence.map((row) => row.id)));
      const rows = await this.documentRows(tx, auth, [projectId], [...new Set(ids)]);
      for (const row of await this.documents.filterSourceDocuments(auth, projectId, rows, tx)) names.set(row.id, row.fileName);
    }
    return names;
  }

  private notFound() {
    return new NotFoundException({ code: 'SITE_CHANGE_NOT_FOUND', detail: 'Change request not found.' });
  }
}
