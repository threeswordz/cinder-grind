import { createHash, randomUUID } from 'node:crypto';

import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import { DocumentPolicyService, type UploadedDocumentFile } from '../documents/document-policy.service';
import { DocumentStorage } from '../documents/document-storage';
import { checksumUploadedDocumentFile, cleanupUploadedDocumentFile } from '../documents/document-upload-storage';
import { DocumentsService } from '../documents/documents.service';
import { openableEvidence, visibleEvidenceEvents, evidenceIds, redactEvidenceEvents } from './finance-evidence-access';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { chequeInvalid as invalid, chequeToday } from './payment-cheque-contract';
import { lostRace } from './finance-step';
import { pettyCashActions, type CommandInput, type FundInput, type HandoverInput, type PettyCashAction, type PettyCashEvidence, type RequestInput } from './petty-cash-contract';

type Tx = Prisma.TransactionClient;
type Auth = AuthenticatedUserContext;
type Context = { auth: Auth; correlationId?: string };
const code = { view: 'finance.petty_cash.view', central: 'finance.petty_cash.view_central', request: 'finance.petty_cash.request',
  review: 'finance.petty_cash.review', approve: 'finance.petty_cash.approve' } as const;
const person = { select: { id: true, displayName: true } } as const;
const project = { select: { id: true, projectCode: true, projectName: true } } as const;
const fundInclude = { custodian: person, project } satisfies Prisma.PettyCashFundInclude;
// A central fund holds rows of many projects. Each reader gets only those inside their own current Project scope.
const inScope = (scope: Prisma.ProjectWhereInput) => ({ OR: [{ projectId: null }, { project: { is: scope } }] }) satisfies Prisma.PettyCashRequestWhereInput;
const requestInclude = (scope: Prisma.ProjectWhereInput) => ({
  project, requestedBy: person, reviewedBy: person, approvedBy: person,
  coveredExpenses: { where: inScope(scope), select: { id: true, description: true, settledAmount: true, settledOn: true, recipientName: true, receiptMissingReason: true }, orderBy: { settledOn: 'asc' } },
  files: { orderBy: { createdAt: 'asc' }, select: { document: { select: { id: true, fileName: true, isActive: true } } } },
  events: { orderBy: { fundVersion: 'asc' }, select: { id: true, action: true, state: true, note: true, evidence: true, cashDelta: true,
    balanceAfter: true, recordedAt: true, actor: person } },
}) satisfies Prisma.PettyCashRequestInclude;
type Fund = Prisma.PettyCashFundGetPayload<{ include: typeof fundInclude }>;
type Row = Prisma.PettyCashRequestGetPayload<{ include: ReturnType<typeof requestInclude> }>;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict = (name: string, detail: string): never => { throw new ConflictException({ code: name, detail }); };
const denied = (name: string, detail: string): never => { throw new ForbiddenException({ code: name, detail }); };
const missing = (): never => { throw new NotFoundException({ code: 'PETTY_CASH_NOT_FOUND' }); };
const has = (auth: Auth, permission: string) => auth.permissions.includes(permission);

@Injectable()
export class PettyCashService {
  constructor(private readonly prisma: PrismaService, private readonly access: ProjectAccessService, private readonly audit: AuditService,
    private readonly storage: DocumentStorage, private readonly policy: DocumentPolicyService, private readonly documents: DocumentsService) {}

  private async within<T>(auth: Auth, required: readonly string[], work: (tx: Tx, auth: Auth) => Promise<T>) {
    try {
      return await withXpAuthorityRead(this.prisma, auth, async ({ tx, auth: live }) => {
        if (![code.view, ...required].every(permission => has(live, permission))) throw new ForbiddenException({ code: 'PERMISSION_DENIED' });
        return work(tx, live);
      });
    } catch (error) {
      if (lostRace(error)) {
        return conflict('PETTY_CASH_RETRY', 'Another change happened at the same time. Reload and retry the same request.');
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return conflict('PETTY_CASH_DUPLICATE', 'This fund already exists, or it already has an open request of this kind.');
      }
      throw error;
    }
  }
  // Site funds follow Project access. Central funds are visible to their custodian, approvers and named viewers.
  private async fundScope(tx: Tx, auth: Auth): Promise<Prisma.PettyCashFundWhereInput> {
    const scope = await this.access.scopeWhere(auth, tx);
    return { companyId: auth.companyId, OR: [{ kind: 'SITE', project: { is: scope } },
      { kind: { not: 'SITE' }, ...(has(auth, code.central) || has(auth, code.approve) ? {} : { custodianUserId: auth.userId }) }] };
  }
  private async fund(tx: Tx, auth: Auth, id: string): Promise<Fund> {
    return await tx.pettyCashFund.findFirst({ where: { AND: [await this.fundScope(tx, auth), { id }] }, include: fundInclude }) ?? missing();
  }
  private async lock(tx: Tx, auth: Auth, id: string) {
    await tx.$queryRaw`SELECT id FROM petty_cash_funds WHERE id=${id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
    return this.fund(tx, auth, id);
  }
  private async replayed(tx: Tx, auth: Auth, requestKey: string, bodyDigest: string) {
    const event = await tx.pettyCashEvent.findUnique({ where: { companyId_actorUserId_requestKey: { companyId: auth.companyId, actorUserId: auth.userId, requestKey } } });
    if (!event) return false;
    if (event.bodyDigest !== bodyDigest) return conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different petty cash action.');
    return event;
  }
  private async privateEvidence(tx: Tx, auth: Auth, requestId: string, ids: readonly string[]) {
    if (!ids.length) return new Set<string>();
    // No new generic grant: the callers have already checked the fund and claim.
    // A mixed-link document is not a private claim receipt.
    const rows = await tx.document.findMany({ where: { id: { in: [...new Set(ids)] }, companyId: auth.companyId,
      links: { none: {} }, pettyCashFile: { is: { requestId, companyId: auth.companyId } } }, select: { id: true } });
    return new Set(rows.map(row => row.id));
  }
  private async visible(tx: Tx, auth: Auth, row: Row): Promise<Row> {
    const ids = evidenceIds(row.events);
    if (row.projectId) {
      const events = await visibleEvidenceEvents(this.documents, tx, auth, row.projectId, { entityType: 'PROJECT', entityId: row.projectId }, row.events);
      return { ...row, events, files: [] };
    }
    const allowed = await this.privateEvidence(tx, auth, row.id, [...ids, ...row.files.map(file => file.document.id)]);
    return { ...row, events: redactEvidenceEvents(row.events, allowed), files: row.files.filter(file => allowed.has(file.document.id)) };
  }
  private async request(tx: Tx, auth: Auth, id: string): Promise<Row> {
    return tx.pettyCashRequest.findUniqueOrThrow({ where: { id }, include: requestInclude(await this.access.scopeWhere(auth, tx)) });
  }
  // A replay is a read: it needs the fund and Project access held now, not when the request was first sent.
  private async readable(tx: Tx, auth: Auth, id: string): Promise<Row> {
    const found = await tx.pettyCashRequest.findFirst({ where: { id, companyId: auth.companyId }, select: { fundId: true, projectId: true } });
    if (!found) return missing();
    await this.fund(tx, auth, found.fundId);
    if (found.projectId) await this.access.assertAccess(auth, found.projectId, tx);
    return this.visible(tx, auth, await this.request(tx, auth, id));
  }

  async list(auth: Auth) {
    return this.within(auth, [], async (tx, live) => {
      const funds = await tx.pettyCashFund.findMany({ where: await this.fundScope(tx, live), include: { ...fundInclude,
        requests: { where: { state: { in: ['SUBMITTED', 'REVIEWED', 'APPROVED'] }, NOT: { kind: 'LIMIT', state: 'APPROVED' } }, select: { kind: true, state: true } } },
        orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }] });
      return funds.map(({ requests, ...fund }) => ({ ...fund, isCustodian: fund.custodianUserId === live.userId,
        openRequests: requests.length, waitingApproval: requests.filter(r => r.state !== 'APPROVED').length }));
    });
  }
  async detail(auth: Auth, fundId: string) {
    return this.within(auth, [], async (tx, live) => {
      const fund = await this.fund(tx, live, fundId), scope = await this.access.scopeWhere(live, tx);
      const receipts = await tx.pettyCashRequest.aggregate({ where: { fundId, state: 'PAID', topUpId: null }, _sum: { settledAmount: true }, _count: true });
      const main = await tx.pettyCashFund.findFirst({ where: { companyId: live.companyId, kind: 'MAIN' }, select: { custodianUserId: true } });
      const handovers = await tx.pettyCashEvent.findMany({ where: { fundId, action: 'HANDOVER' }, orderBy: { fundVersion: 'desc' }, select: { id: true, note: true, recordedAt: true, actor: person, evidence: true } });
      const visible = new Set((await tx.project.findMany({ where: scope, select: { id: true } })).map(row => row.id));
      return { ...fund, isCustodian: fund.custodianUserId === live.userId, holdsMainFund: main?.custodianUserId === live.userId, handovers, handedToOtherFunds: await this.handedOver(tx, fund, visible),
        receiptsAwaitingTopUp: { count: receipts._count, amount: receipts._sum.settledAmount ?? new Prisma.Decimal(0) },
        requests: await Promise.all((await tx.pettyCashRequest.findMany({ where: { fundId, ...inScope(scope) }, include: requestInclude(scope), orderBy: { createdAt: 'desc' }, take: 200 })).map(row => this.visible(tx, live, row))),
        projects: await tx.project.findMany({ where: fund.projectId ? { AND: [scope, { id: fund.projectId }] } : scope, ...project, orderBy: { projectCode: 'asc' } }) };
    });
  }
  // Cash the main fund has supplied to other funds since its own latest top-up request.
  private async handedOver(tx: Tx, fund: Fund, visible: ReadonlySet<string>) {
    if (fund.kind !== 'MAIN') return null;
    const last = await tx.pettyCashEvent.findFirst({ where: { fundId: fund.id, action: 'SUBMIT', request: { is: { kind: 'TOP_UP', state: { in: ['SUBMITTED', 'APPROVED', 'RECEIVED'] } } } },
      orderBy: { fundVersion: 'desc' }, select: { fundVersion: true } });
    const rows = await tx.pettyCashEvent.findMany({ where: { fundId: fund.id, action: 'TRANSFER', fundVersion: { gt: last?.fundVersion ?? 0 } }, orderBy: { fundVersion: 'desc' },
      select: { id: true, cashDelta: true, recordedAt: true, transferRequest: { select: { settledOn: true, fund: { select: { kind: true, project, custodian: person } } } } } });
    // The amounts are the main fund's own cash; another fund's project is named only to someone who may see it.
    const transfers = rows.map(row => row.transferRequest?.fund.project && !visible.has(row.transferRequest.fund.project.id)
      ? { ...row, transferRequest: { ...row.transferRequest, fund: { ...row.transferRequest.fund, project: null } } } : row);
    return { amount: rows.reduce((sum, row) => sum.minus(row.cashDelta), new Prisma.Decimal(0)), transfers };
  }
  async custodians(auth: Auth, projectId: string | null) {
    return this.within(auth, [code.approve], async (tx, live) => {
      if (projectId) await this.access.assertAccess(live, projectId, tx);
      return { custodians: await tx.user.findMany({ where: this.eligible(live, projectId), ...person, orderBy: { displayName: 'asc' } }),
        projects: await tx.project.findMany({ where: await this.access.scopeWhere(live, tx), ...project, orderBy: { projectCode: 'asc' } }) };
    });
  }
  // An assignment that has ended, or not yet started, does not count.
  private eligible(auth: Auth, projectId: string | null): Prisma.UserWhereInput {
    const today = new Date(chequeToday());
    return { companyId: auth.companyId, isActive: true, employee: { is: { companyId: auth.companyId, isActive: true,
      ...(projectId ? { projectMembers: { some: { projectId, isActive: true, AND: [{ OR: [{ startDate: null }, { startDate: { lte: today } }] }, { OR: [{ endDate: null }, { endDate: { gte: today } }] }] } } } : {}) } } };
  }

  async open(context: Context, input: FundInput) {
    const bodyDigest = digest(['OPEN', input]);
    return this.within(context.auth, [code.approve], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return this.fund(tx, auth, prior.fundId);
      if (input.projectId) await this.access.assertAccess(auth, input.projectId, tx);
      if (!await tx.user.findFirst({ where: { AND: [this.eligible(auth, input.projectId), { id: input.custodianUserId }] }, select: { id: true } })) {
        invalid('custodianUserId', 'Choose an active employee. A site fund holder must be assigned to that project.');
      }
      const { requestKey, ...facts } = input;
      const row = await tx.pettyCashFund.create({ data: { ...facts, companyId: auth.companyId } });
      await this.record(tx, { ...context, auth }, row, null, 'OPEN', requestKey, bodyDigest, new Prisma.Decimal(0), null, []);
      return this.fund(tx, auth, row.id);
    });
  }

  async submit(context: Context, fundId: string, input: RequestInput) {
    const bodyDigest = digest(['SUBMIT', fundId, input]);
    return this.within(context.auth, [], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return this.readable(tx, auth, prior.requestId!);
      const fund = await this.lock(tx, auth, fundId), custodian = fund.custodianUserId === auth.userId;
      // Khaimook proposes site limits; every other request comes from the fund's own custodian.
      const siteLimit = input.kind === 'LIMIT' && fund.kind === 'SITE';
      if (!(siteLimit ? has(auth, code.review) : custodian && has(auth, code.request))) {
        return denied('PETTY_CASH_REQUESTER_INVALID', siteLimit ? 'The project manager proposes a site fund limit.' : 'Only the person holding this fund can make this request.');
      }
      if (input.kind !== 'LIMIT' && !fund.limitAmount) return conflict('PETTY_CASH_LIMIT_MISSING', 'This fund cannot be used until its limit is approved.');
      if (input.kind === 'EXPENSE') {
        if (fund.projectId && fund.projectId !== input.projectId) invalid('projectId', 'A site fund pays only for its own project.');
        if (input.projectId) await this.access.assertAccess(auth, input.projectId, tx);
        else if (fund.kind !== 'MAIN') invalid('projectId', 'Only the main fund can pay a cost without a project.');
        else if (input.evidence.length) invalid('evidence', 'Send the claim first, then add its documents.');
      }
      if (input.kind === 'TOP_UP') this.withinLimit(fund, input.amount);
      if (input.kind === 'RETURN') {
        // The main fund's surplus goes into the company bank account.
        if (input.amount.gt(fund.balance)) return conflict('PETTY_CASH_INSUFFICIENT', 'The fund does not hold this much cash.');
      }
      const evidence = await this.evidence(tx, auth, { projectId: input.projectId, requestId: null }, input.evidence);
      const row = await tx.pettyCashRequest.create({ data: { companyId: auth.companyId, fundId, kind: input.kind, projectId: input.projectId, amount: input.amount,
        description: input.description, needsReview: input.kind === 'EXPENSE' && fund.kind === 'SITE' && !has(auth, code.review), requestedByUserId: auth.userId } });
      if (input.kind === 'TOP_UP') await tx.pettyCashRequest.updateMany({ where: { fundId, kind: 'EXPENSE', state: 'PAID', topUpId: null }, data: { topUpId: row.id } });
      await this.move(tx, { ...context, auth }, fund, row, 'SUBMIT', input.requestKey, bodyDigest, null, null, evidence);
      return this.visible(tx, auth, await this.request(tx, auth, row.id));
    });
  }

  async command(context: Context, id: string, action: PettyCashAction, input: CommandInput) {
    const rule = pettyCashActions[action], bodyDigest = digest([action, id, input]);
    return this.within(context.auth, rule.permission ? [rule.permission] : [], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return this.readable(tx, auth, prior.requestId!);
      const found = await tx.pettyCashRequest.findFirst({ where: { id, companyId: auth.companyId }, select: { fundId: true } });
      if (!found) return missing();
      const fund = await this.lock(tx, auth, found.fundId), current = await this.request(tx, auth, id), returning = current.kind === 'RETURN';
      if (current.projectId) await this.access.assertAccess(auth, current.projectId, tx);
      if (current.version !== input.expectedVersion || !(rule.from as readonly string[]).includes(current.state) ||
          action === 'REVIEW' && !current.needsReview || action === 'APPROVE' && returning || action === 'RECEIVE' && current.state !== (returning ? 'SUBMITTED' : 'APPROVED') || action === 'PAY' && current.kind !== 'EXPENSE' || action === 'RECEIVE' && current.kind !== 'TOP_UP' && !returning ||
          action === 'CANCEL' && current.kind === 'LIMIT' && current.state === 'APPROVED') {
        return conflict('PETTY_CASH_STALE', 'This request has changed or does not take this step. Reload and review it.');
      }
      if (returning && action === 'RECEIVE') await this.mainHolder(tx, auth, fund, current);
      else this.authorize(auth, fund, current, action);
      const now = new Date();
      let delta = new Prisma.Decimal(0), evidence: Prisma.InputJsonArray = [];
      const data: Prisma.PettyCashRequestUncheckedUpdateInput = { state: rule.to, version: { increment: 1 } };
      if (action === 'REVIEW') data.reviewedByUserId = auth.userId;
      if (action === 'REJECT' || action === 'CANCEL') data.closeReason = input.reason;
      if (action === 'APPROVE') Object.assign(data, { approvedByUserId: auth.userId, approvedAt: now });
      if (current.kind === 'TOP_UP' && (action === 'APPROVE' || action === 'RECEIVE')) this.withinLimit(fund, current.amount);
      if (action === 'PAY' || action === 'RECEIVE') {
        if (input.date!.toISOString().slice(0, 10) < chequeToday(current.approvedAt ?? current.createdAt)) invalid('date', returning ? 'Cannot be before the request date.' : 'Cannot be before the approval date.');
        const amount = input.amount ?? current.amount;
        if (action === 'PAY') {
          if (amount.gt(current.amount)) invalid('amount', 'Cannot be more than the approved amount.');
          if (amount.gt(fund.balance)) return conflict('PETTY_CASH_INSUFFICIENT', 'The fund does not hold enough cash. Request a top-up first.');
          evidence = await this.evidence(tx, auth, { projectId: current.projectId, requestId: id }, input.evidence);
          Object.assign(data, { recipientName: input.recipientName, receiptMissingReason: input.receiptMissingReason });
        }
        if (returning) {
          if (amount.gt(fund.balance)) return conflict('PETTY_CASH_INSUFFICIENT', 'The fund no longer holds this much cash. Reject this return and ask for a new one.');
          Object.assign(data, { approvedByUserId: auth.userId, approvedAt: now });
        }
        delta = action === 'PAY' || returning ? amount.negated() : amount;
        Object.assign(data, { settledAmount: amount, settledOn: input.date });
      }
      const row = await tx.pettyCashRequest.update({ where: { id }, data });
      // A refused top-up releases its receipts for the next one.
      if (current.kind === 'TOP_UP' && data.closeReason) await tx.pettyCashRequest.updateMany({ where: { fundId: fund.id, topUpId: id }, data: { topUpId: null } });
      await this.move(tx, { ...context, auth }, fund, row, action, input.requestKey, bodyDigest, delta, input.reason ?? input.note, evidence);
      if (action === 'RECEIVE' && fund.kind !== 'MAIN') await this.supply(tx, { ...context, auth }, row, bodyDigest);
      return this.visible(tx, auth, await this.request(tx, auth, id));
    });
  }

  private async mainHolder(tx: Tx, auth: Auth, fund: Fund, row: Row) {
    // Owner exception ACC07.6 for the main fund; the bank statement is the independent check of the deposit.
    if (fund.kind === 'MAIN') return fund.custodianUserId === auth.userId && has(auth, code.approve) ? undefined : denied('PETTY_CASH_CUSTODIAN_ONLY', 'Only the person holding the main fund can record cash paid into the bank.');
    if (row.requestedByUserId === auth.userId) denied('PETTY_CASH_SELF_APPROVAL', 'Someone else must confirm cash that you return.');
    if (!await tx.pettyCashFund.count({ where: { companyId: auth.companyId, kind: 'MAIN', custodianUserId: auth.userId } })) denied('PETTY_CASH_CUSTODIAN_ONLY', 'Only the person holding the main fund can confirm returned cash.');
  }
  /** An empty fund with nothing open gets a new holder; the cash itself always goes back through the main fund. */
  async handover(context: Context, fundId: string, input: HandoverInput) {
    const bodyDigest = digest(['HANDOVER', fundId, input]);
    return this.within(context.auth, [code.approve], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return this.fund(tx, auth, prior.fundId);
      const fund = await this.lock(tx, auth, fundId);
      if (fund.projectId) await this.access.assertAccess(auth, fund.projectId, tx);
      if (fund.version !== input.expectedVersion) return conflict('PETTY_CASH_STALE', 'This fund has changed. Reload and review it.');
      if (fund.custodianUserId === input.custodianUserId) invalid('custodianUserId', 'Choose a different person.');
      if (!await tx.user.findFirst({ where: { AND: [this.eligible(auth, fund.projectId), { id: input.custodianUserId }] }, select: { id: true } })) {
        invalid('custodianUserId', 'Choose an active employee. A site fund holder must be assigned to that project.');
      }
      if (!fund.balance.isZero()) return conflict('PETTY_CASH_HANDOVER_CASH', 'The fund must be empty before it changes hands. It still holds THB ' + fund.balance.toFixed(2) + '.');
      if (await tx.pettyCashRequest.count({ where: { fundId, state: { in: ['SUBMITTED', 'REVIEWED', 'APPROVED'] }, NOT: { kind: 'LIMIT', state: 'APPROVED' } } })) {
        return conflict('PETTY_CASH_HANDOVER_OPEN', 'Finish or close every open request of this fund first.');
      }
      const next = await tx.pettyCashFund.update({ where: { id: fundId }, data: { custodianUserId: input.custodianUserId, version: { increment: 1 } }, include: fundInclude });
      await this.record(tx, { ...context, auth }, next, null, 'HANDOVER', input.requestKey, bodyDigest, new Prisma.Decimal(0), input.reason,
        [{ kind: 'HOLDER', fromUserId: fund.custodian.id, from: fund.custodian.displayName, toUserId: next.custodian.id, to: next.custodian.displayName }]);
      return next;
    });
  }

  // Owner decision 26 December 2026: other funds are topped up from the main fund. The other fund is always locked first.
  private async supply(tx: Tx, context: Context, row: { id: string; kind: string; amount: Prisma.Decimal }, bodyDigest: string) {
    await tx.$queryRaw`SELECT id FROM petty_cash_funds WHERE company_id=${context.auth.companyId}::uuid AND kind='MAIN' FOR UPDATE`;
    const main = await tx.pettyCashFund.findFirst({ where: { companyId: context.auth.companyId, kind: 'MAIN' } });
    const change = row.kind === 'RETURN' ? row.amount : row.amount.negated();
    if (row.kind === 'RETURN') {
      if (!main || main.balance.plus(change).gt(main.limitAmount ?? 0)) return conflict('PETTY_CASH_LIMIT_EXCEEDED', 'This would take the main fund above its limit. Raise the limit or return less.');
    } else if (!main || main.balance.lt(row.amount)) return conflict('PETTY_CASH_MAIN_INSUFFICIENT', 'The main fund does not hold enough cash for this top-up.');
    const next = await tx.pettyCashFund.update({ where: { id: main.id }, data: { version: { increment: 1 }, balance: { increment: change } } });
    await this.record(tx, context, next, null, 'TRANSFER', randomUUID(), bodyDigest, change, null, [], row.id);
  }

  // Receipts for a main-fund claim without a project stay outside every general document screen.
  async upload(context: Context, id: string, documentTypeId: string, file: UploadedDocumentFile) {
    try {
      const normalized = this.policy.validate(file), checksum = await checksumUploadedDocumentFile(file);
      const check = (tx: Tx, auth: Auth) => this.fileTarget(tx, auth, id, documentTypeId);
      await this.within(context.auth, [code.request, 'documents.document.upload'], check);
      const stored = file.path ? await this.storage.putFile(file.path) : await this.storage.put(file.buffer!);
      try {
        return await this.within(context.auth, [code.request, 'documents.document.upload'], async (tx, auth) => {
          await check(tx, auth);
          const document = await tx.document.create({ data: { companyId: auth.companyId, documentTypeId, ...normalized, ...stored, fileSizeBytes: file.size,
            uploadedByUserId: auth.userId, checksum }, select: { id: true, fileName: true, isActive: true } });
          await tx.pettyCashFile.create({ data: { documentId: document.id, companyId: auth.companyId, requestId: id } });
          await this.audit.record({ ...context, auth, entityType: 'DOCUMENT', entityId: document.id, action: 'CREATE', newValues: { ...document, checksum, pettyCashRequestId: id } }, tx);
          return document;
        });
      } catch (error) { await this.storage.remove(stored.storageKey); throw error; }
    } finally { await cleanupUploadedDocumentFile(file); }
  }
  private async fileTarget(tx: Tx, auth: Auth, id: string, documentTypeId: string) {
    const row = await tx.pettyCashRequest.findFirst({ where: { id, companyId: auth.companyId } });
    if (!row) return missing();
    const fund = await this.fund(tx, auth, row.fundId);
    if (fund.custodianUserId !== auth.userId) return denied('PETTY_CASH_CUSTODIAN_ONLY', 'Only the person holding this fund can add its documents.');
    if (row.kind !== 'EXPENSE' || row.projectId || !['SUBMITTED', 'APPROVED'].includes(row.state)) return conflict('PETTY_CASH_FILE_INVALID', 'Documents can be added here only to an open claim without a project.');
    if (!await tx.documentType.findFirst({ where: { id: documentTypeId, companyId: auth.companyId, isActive: true }, select: { id: true } })) invalid('documentTypeId', 'Choose an active document type.');
  }
  async download(auth: Auth, id: string, documentId: string) {
    const file = await this.within(auth, ['documents.document.view'], async (tx, live) => {
      const row = await tx.pettyCashFile.findFirst({ where: { documentId, requestId: id, companyId: live.companyId }, select: { document: true, request: { select: { fundId: true } } } });
      if (!row) return missing();
      await this.fund(tx, live, row.request.fundId);
      if (!(await this.privateEvidence(tx, live, id, [documentId])).has(documentId)) return missing();
      return row.document;
    });
    const bytes = await this.storage.read(file.storageKey);
    if (bytes.length !== file.fileSizeBytes || createHash('sha256').update(bytes).digest('hex') !== file.checksum) throw new UnprocessableEntityException({ code: 'PETTY_CASH_EVIDENCE_INTEGRITY_FAILED' });
    return { fileName: file.fileName, mimeType: file.mimeType, bytes };
  }

  private authorize(auth: Auth, fund: Fund, row: Row, action: PettyCashAction) {
    const own = row.requestedByUserId === auth.userId, custodian = fund.custodianUserId === auth.userId;
    if ((action === 'PAY' || action === 'RECEIVE') && !custodian) denied('PETTY_CASH_CUSTODIAN_ONLY', 'Only the person holding this fund can record this.');
    if (action === 'CANCEL' && !own) denied('PETTY_CASH_REQUESTER_ONLY', 'Only the person who made the request can cancel it.');
    if (action === 'REVIEW' && own) denied('PETTY_CASH_SELF_REVIEW', 'You cannot review your own request.');
    if (action === 'APPROVE') {
      if (row.needsReview && row.state !== 'REVIEWED') conflict('PETTY_CASH_REVIEW_REQUIRED', 'The project manager must review this claim first.');
      // Owner exception ACC07.6: the main fund's holder approves their own requests; nobody else does.
      if (own && !(fund.kind === 'MAIN' && custodian)) denied('PETTY_CASH_SELF_APPROVAL', 'You cannot approve your own request.');
      if (row.reviewedByUserId === auth.userId) denied('PETTY_CASH_REVIEWER_APPROVAL', 'The reviewer cannot also approve this claim.');
    }
    if (action === 'REJECT') {
      const allowed = has(auth, code.approve) || row.needsReview && row.state === 'SUBMITTED' && has(auth, code.review);
      if (!allowed || own) denied('PETTY_CASH_REJECT_DENIED', 'Only the current reviewer or approver can reject this request.');
    }
  }
  private withinLimit(fund: Fund, amount: Prisma.Decimal) {
    if (fund.balance.plus(amount).gt(fund.limitAmount ?? 0)) {
      conflict('PETTY_CASH_LIMIT_EXCEEDED', 'This top-up would take the fund above its limit of THB ' + (fund.limitAmount ?? new Prisma.Decimal(0)).toFixed(2) + '.');
    }
  }
  private async evidence(tx: Tx, auth: Auth, owner: { projectId: string | null; requestId: string | null }, rows: readonly PettyCashEvidence[]): Promise<Prisma.InputJsonArray> {
    const ids = [...new Set(rows.map(row => row.documentId))];
    const allowed = owner.projectId
      ? await openableEvidence(this.documents, tx, auth, owner.projectId, { entityType: 'PROJECT', entityId: owner.projectId }, ids)
      : owner.requestId ? await this.privateEvidence(tx, auth, owner.requestId, ids) : new Set<string>();
    if (allowed.size !== ids.length) invalid('evidence', 'Every document must be active, accessible and belong to the same project or claim.');
    const files = ids.length ? await tx.document.findMany({ where: { id: { in: ids }, companyId: auth.companyId, isActive: true,
      ...(owner.projectId ? { links: { some: { entityType: 'PROJECT', entityId: owner.projectId } } } : { pettyCashFile: { is: { requestId: owner.requestId ?? randomUUID() } } }) }, select: { id: true, fileName: true, checksum: true } }) : [];
    if (files.length !== ids.length) invalid('evidence', 'Every document must be active and belong to the same project or claim.');
    await this.assertReceiptUnused(tx, auth.companyId, rows.map(row => ({ kind: row.kind, checksum: files.find(f => f.id === row.documentId)!.checksum })));
    return rows.map(row => { const file = files.find(f => f.id === row.documentId)!; return { ...row, fileName: file.fileName, checksum: file.checksum }; });
  }
  // ACC05.1: one receipt is claimed once. Both flows run serializable, so two claims at the same instant cannot both pass.
  private async assertReceiptUnused(tx: Tx, companyId: string, rows: ReadonlyArray<{ kind: string; checksum: string | null }>) {
    const checksums = rows.flatMap(row => row.checksum ?? []);
    if (!checksums.length) return;
    let used = await tx.employeeReimbursement.count({ where: { companyId, receiptChecksum: { in: checksums }, state: { notIn: ['REJECTED', 'CANCELLED'] } } }) > 0;
    for (const { kind, checksum } of rows) {
      if (used || kind !== 'RECIPIENT_RECEIPT' || !checksum) continue;
      used = (await tx.$queryRaw<unknown[]>`SELECT 1 FROM petty_cash_events e JOIN petty_cash_requests q ON q.id=e.request_id
        WHERE e.company_id=${companyId}::uuid AND q.state NOT IN ('REJECTED','CANCELLED') AND e.evidence @> ${JSON.stringify([{ kind, checksum }])}::jsonb LIMIT 1`).length > 0;
    }
    if (used) conflict('REIMBURSEMENT_RECEIPT_USED', 'This receipt is already used in another reimbursement or petty cash claim.');
  }
  private async move(tx: Tx, context: Context, fund: Fund, row: { id: string; kind: string; state: string; version: number; amount: Prisma.Decimal },
    action: string, requestKey: string, bodyDigest: string, delta: Prisma.Decimal | null, note: string | null, evidence: Prisma.InputJsonArray) {
    const cash = delta ?? new Prisma.Decimal(0);
    const next = await tx.pettyCashFund.update({ where: { id: fund.id }, data: { version: { increment: 1 }, balance: { increment: cash },
      ...(row.kind === 'LIMIT' && action === 'APPROVE' ? { limitAmount: row.amount } : {}) } });
    await this.record(tx, context, next, row, action, requestKey, bodyDigest, cash, note, evidence);
  }
  private async record(tx: Tx, context: Context, fund: { id: string; companyId: string; version: number; balance: Prisma.Decimal; limitAmount: Prisma.Decimal | null },
    row: { id: string; kind: string; state: string; version: number; amount: Prisma.Decimal } | null, action: string, requestKey: string, bodyDigest: string,
    cashDelta: Prisma.Decimal, note: string | null, evidence: Prisma.InputJsonArray, transferRequestId: string | null = null) {
    await tx.pettyCashEvent.create({ data: { transferRequestId, companyId: fund.companyId, fundId: fund.id, fundVersion: fund.version, requestId: row?.id ?? null,
      requestVersion: row?.version ?? null, actorUserId: context.auth.userId, requestKey, bodyDigest, action, state: row?.state ?? 'OPEN', cashDelta,
      balanceAfter: fund.balance, note, evidence } });
    await this.audit.record({ ...context, entityType: row ? 'PETTY_CASH_REQUEST' : 'PETTY_CASH_FUND', entityId: row?.id ?? fund.id, action,
      newValues: { fundId: fund.id, ...(transferRequestId ? { transferRequestId } : {}), kind: row?.kind ?? null, state: row?.state ?? 'OPEN', amount: row?.amount.toFixed(2) ?? null, cashDelta: cashDelta.toFixed(2),
        balance: fund.balance.toFixed(2), limit: fund.limitAmount?.toFixed(2) ?? null, note, evidence } }, tx);
  }
}
