import { createHash } from 'node:crypto';

import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { DocumentPolicyService, type UploadedDocumentFile } from '../documents/document-policy.service';
import { DocumentStorage } from '../documents/document-storage';
import { checksumUploadedDocumentFile, cleanupUploadedDocumentFile } from '../documents/document-upload-storage';
import { PrismaService } from '../prisma/prisma.service';
import { borrowingActions, borrowingProof, type BorrowingAction, type BorrowingCommand, type BorrowingInput } from './company-borrowing-contract';
import { person, stepConflict as conflict, stepDenied as denied, stepDigest, stepMissing, withinStep, type StepContext, type StepEvidence, type StepTx as Tx, type StoredEvidence } from './finance-step';
import { chequeInvalid as invalid } from './payment-cheque-contract';

type Auth = AuthenticatedUserContext;
const right = (name: string) => 'finance.borrowing.' + name, view = right('view'), OPEN = 'documents.document.view', UPLOAD = 'documents.document.upload';
const include = { preparedBy: person, approvedBy: person, receipts: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { recordedBy: person, decidedBy: person } },
  events: { orderBy: { version: 'asc' }, select: { id: true, receiptId: true, action: true, note: true, evidence: true, recordedAt: true, actor: person } } } satisfies Prisma.CompanyBorrowingInclude;
type Row = Prisma.CompanyBorrowingGetPayload<{ include: typeof include }>;
const counts = (state: string) => state === 'RECORDED' || state === 'CONFIRMED', total = (rows: Row['receipts'], use: (state: string) => boolean) => rows.reduce((sum, row) => use(row.state) ? sum.plus(row.amount) : sum, new Prisma.Decimal(0));

/** Company borrowing belongs to no Project, so its own right decides who sees it and its papers. */
@Injectable()
export class CompanyBorrowingService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly policy: DocumentPolicyService, private readonly storage: DocumentStorage) {}

  private async find(tx: Tx, auth: Auth, id: string): Promise<Row> {
    return await tx.companyBorrowing.findFirst({ where: { id, companyId: auth.companyId }, include }) ?? stepMissing('BORROWING_NOT_FOUND');
  }
  private shown(row: Row) {
    return { ...row, received: total(row.receipts, state => state === 'CONFIRMED').toFixed(2), remaining: row.principal.minus(total(row.receipts, counts)).toFixed(2) };
  }
  private async replayed(tx: Tx, auth: Auth, requestKey: string, bodyDigest: string) {
    const event = await tx.borrowingEvent.findUnique({ where: { companyId_actorUserId_requestKey: { companyId: auth.companyId, actorUserId: auth.userId, requestKey } } });
    if (!event) return null;
    if (event.bodyDigest !== bodyDigest) return conflict('IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different action.');
    return this.shown(await this.find(tx, auth, event.borrowingId));
  }
  /** Only papers kept with borrowing: a Project's files are open to its whole team. */
  private async papers(tx: Tx, companyId: string, rows: readonly StepEvidence[]): Promise<StoredEvidence[]> {
    const ids = [...new Set(rows.map(row => row.documentId))];
    const files = await tx.document.findMany({ where: { id: { in: ids }, companyId, isActive: true, borrowingFile: { isNot: null } }, select: { id: true, fileName: true, checksum: true } });
    if (files.length !== ids.length) invalid('evidence', 'Every document must be uploaded here, with the borrowing papers.');
    return rows.map(row => { const file = files.find(f => f.id === row.documentId)!; return { ...row, fileName: file.fileName, checksum: file.checksum ?? invalid('evidence', 'Upload ' + file.fileName + ' again; it has no checksum.') }; });
  }

  async list(auth: Auth) {
    return withinStep(this.prisma, auth, [view], async (tx, live) => (await tx.companyBorrowing.findMany({ where: { companyId: live.companyId }, include, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] })).map(row => this.shown(row)));
  }
  async create(context: StepContext, input: BorrowingInput) {
    const bodyDigest = stepDigest(['SUBMIT', input]);
    return withinStep(this.prisma, context.auth, [view, right('prepare')], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return prior;
      const papers = await this.papers(tx, auth.companyId, input.evidence), agreementChecksum = papers[0]!.checksum, { requestKey, evidence: _evidence, ...facts } = input;
      if (await tx.companyBorrowing.count({ where: { companyId: auth.companyId, agreementChecksum, state: { in: ['SUBMITTED', 'APPROVED'] } } })) return conflict('BORROWING_AGREEMENT_USED', 'This agreement is already recorded.');
      const row = await tx.companyBorrowing.create({ data: { ...facts, agreementChecksum, companyId: auth.companyId, preparedByUserId: auth.userId } });
      await this.record(tx, { ...context, auth }, row, null, 'SUBMIT', requestKey, bodyDigest, null, papers);
      return this.shown(await this.find(tx, auth, row.id));
    });
  }

  async command(context: StepContext, id: string, action: BorrowingAction, input: BorrowingCommand) {
    const rule = borrowingActions[action], bodyDigest = stepDigest([action, id, input]);
    return withinStep(this.prisma, context.auth, [view, right(rule.right)], async (tx, auth) => {
      const prior = await this.replayed(tx, auth, input.requestKey, bodyDigest);
      if (prior) return prior;
      await tx.$queryRaw`SELECT id FROM company_borrowings WHERE id=${id}::uuid AND company_id=${auth.companyId}::uuid FOR UPDATE`;
      const row = await this.find(tx, auth, id), chosen = rule.receipt ? row.receipts.find(item => item.id === input.receiptId) ?? stepMissing('BORROWING_RECEIPT_NOT_FOUND') : null;
      if (row.version !== input.expectedVersion) return conflict('BORROWING_STALE', 'This record has changed. Reload and review it.');
      if (!rule.from.split('|').includes((chosen ?? row).state) || action === 'RETURN' && chosen!.method === 'CASH') return conflict('BORROWING_STEP_INVALID', 'This record cannot take that step now.');
      if (action === 'CANCEL' && row.receipts.some(item => counts(item.state))) return conflict('BORROWING_HAS_MONEY', 'Money was received under this agreement, so it cannot be withdrawn.');
      if (rule.right === 'approve' && (chosen ? chosen.recordedBy : row.preparedBy).id === auth.userId) denied('BORROWING_SELF_DECISION', 'Someone else must decide what you recorded.');
      const papers = await this.papers(tx, auth.companyId, input.evidence), money = input.money;
      let receipt: Prisma.BorrowingReceiptGetPayload<object> | null = null;
      if (money) {
        if (money.amount.gt(row.principal.minus(total(row.receipts, counts)))) invalid('amount', 'More than the agreement still allows.');
        const proofChecksum = papers.find(paper => paper.kind === borrowingProof(money.method))!.checksum;
        if (await tx.borrowingReceipt.count({ where: { companyId: auth.companyId, proofChecksum, state: { in: ['RECORDED', 'CONFIRMED'] } } })) return conflict('BORROWING_PROOF_USED', 'This paper already proves another receipt.');
        receipt = await tx.borrowingReceipt.create({ data: { ...money, companyId: auth.companyId, borrowingId: id, proofChecksum, recordedByUserId: auth.userId } });
      } else if (chosen) receipt = await tx.borrowingReceipt.update({ where: { id: chosen.id }, data: { state: rule.to, ...(rule.right === 'approve' ? { decidedByUserId: auth.userId } : {}) } });
      const next = await tx.companyBorrowing.update({ where: { id }, data: { version: { increment: 1 }, ...(rule.receipt ? {} : { state: rule.to }), ...(action === 'APPROVE' ? { approvedByUserId: auth.userId } : {}),
        ...(action === 'REJECT' || action === 'CANCEL' ? { closeReason: input.reason } : {}) } });
      const note = [receipt ? receipt.amount.toFixed(2) : null, money ? [money.method, money.reference, money.receivedOn.toISOString().slice(0, 10)].filter(Boolean).join(' · ') : null, input.reason, input.note].filter(Boolean).join(' · ') || null;
      await this.record(tx, { ...context, auth }, next, receipt, action, input.requestKey, bodyDigest, note, papers);
      return this.shown(await this.find(tx, auth, id));
    });
  }
  private async record(tx: Tx, context: StepContext, row: Prisma.CompanyBorrowingGetPayload<object>, receipt: Prisma.BorrowingReceiptGetPayload<object> | null, action: string, requestKey: string, bodyDigest: string, note: string | null, evidence: StoredEvidence[]) {
    const shared = { receiptId: receipt?.id ?? null, receiptState: receipt?.state ?? null, state: row.state, version: row.version, note, evidence };
    await tx.borrowingEvent.create({ data: { ...shared, companyId: row.companyId, borrowingId: row.id, actorUserId: context.auth.userId, requestKey, bodyDigest, action } });
    await this.audit.record({ ...context, entityType: 'COMPANY_BORROWING', entityId: row.id, action, newValues: { ...shared, lenderKind: row.lenderKind, principal: row.principal.toFixed(2), interestBearing: row.interestTerms !== null, amount: receipt?.amount.toFixed(2) ?? null } }, tx);
  }

  async files(auth: Auth) {
    return withinStep(this.prisma, auth, [view, OPEN], (tx, live) => tx.document.findMany({ where: { companyId: live.companyId, isActive: true, borrowingFile: { isNot: null } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], select: { id: true, fileName: true, isActive: true } }));
  }
  async upload(context: StepContext, documentTypeId: string, file: UploadedDocumentFile) {
    try {
      const normalized = this.policy.validate(file), checksum = await checksumUploadedDocumentFile(file);
      const within = <T>(work: (tx: Tx, auth: Auth) => Promise<T>) => withinStep(this.prisma, context.auth, [view, OPEN, UPLOAD], async (tx, auth) => {
        if (![right('prepare'), right('receive')].some(code => auth.permissions.includes(code))) denied('PERMISSION_DENIED', 'Only people who record borrowing can add its papers.');
        if (!await tx.documentType.count({ where: { id: documentTypeId, companyId: auth.companyId, isActive: true } })) invalid('documentTypeId', 'Choose an active document type.');
        return work(tx, auth);
      });
      await within(async () => null);
      const stored = file.path ? await this.storage.putFile(file.path) : await this.storage.put(file.buffer!);
      try {
        return await within(async (tx, auth) => {
          const document = await tx.document.create({ data: { companyId: auth.companyId, documentTypeId, ...normalized, ...stored, fileSizeBytes: file.size, uploadedByUserId: auth.userId, checksum }, select: { id: true, fileName: true, isActive: true } });
          await tx.borrowingFile.create({ data: { documentId: document.id, companyId: auth.companyId } });
          await this.audit.record({ ...context, auth, entityType: 'DOCUMENT', entityId: document.id, action: 'CREATE', newValues: { ...document, checksum, companyBorrowing: true } }, tx);
          return document;
        });
      } catch (error) { await this.storage.remove(stored.storageKey); throw error; }
    } finally { await cleanupUploadedDocumentFile(file); }
  }
  async download(auth: Auth, documentId: string) {
    const file = await withinStep(this.prisma, auth, [view, OPEN], async (tx, live) => await tx.document.findFirst({ where: { id: documentId, companyId: live.companyId, borrowingFile: { isNot: null } } }) ?? stepMissing('BORROWING_FILE_NOT_FOUND'));
    const bytes = await this.storage.read(file.storageKey);
    if (bytes.length !== file.fileSizeBytes || createHash('sha256').update(bytes).digest('hex') !== file.checksum) throw new UnprocessableEntityException({ code: 'BORROWING_FILE_DAMAGED', detail: 'The stored paper has changed, so it was not opened.' });
    return { fileName: file.fileName, mimeType: file.mimeType, bytes };
  }
}
