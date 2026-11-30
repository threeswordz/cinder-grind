import {transferActor} from '../inventory/transfer-custody-actor';
import { physicalActor } from '../subcontracts/subcontract-physical-actor';
import {receivingActor} from '../inventory/receiving-actor';
import {createHash} from 'node:crypto';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { DocumentPolicyService, UploadedDocumentFile } from './document-policy.service';
import {
  cleanupUploadedDocumentFile,
  checksumUploadedDocumentFile,
} from './document-upload-storage';
import { DocumentStorage } from './document-storage';
import { DOCUMENT_SOURCE_VIEW_PERMISSIONS, documentSourcePermissions, isHrPrivateDocumentSource, isXpRootDocumentSource } from './document-source-permissions';
import { COST_FULL_VIEW, PROJECT_SUMMARY_VIEW, QUANTITY_VIEW } from '../budget/budget-disclosure';

type DocumentSourceLink = { entityType: string; entityId: string };

type AuditContext = {
  auth: AuthenticatedUserContext;
  correlationId?: string;
};

type DocumentTypeCreate = {
  documentTypeCode: string;
  documentTypeName: string;
};

type DocumentTypeUpdate = {
  documentTypeCode?: string;
  documentTypeName?: string;
};

@Injectable()
export class DocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly audit: AuditService,
    private readonly storage: DocumentStorage,
    private readonly policy: DocumentPolicyService,
  ) {}

  async projects(auth: AuthenticatedUserContext) {
    const scope = await this.access.scopeWhere(auth);
    return this.prisma.project.findMany({
      where: { ...scope, isActive: true },
      select: { id: true, projectCode: true, projectName: true },
      orderBy: [{ projectName: 'asc' }, { projectCode: 'asc' }],
    });
  }

  listDocumentTypes(auth: AuthenticatedUserContext) {
    return this.prisma.documentType.findMany({
      where: { companyId: auth.companyId },
      orderBy: [{ documentTypeName: 'asc' }, { documentTypeCode: 'asc' }],
    });
  }

  typeOptions(auth: AuthenticatedUserContext) {
    return this.prisma.documentType.findMany({
      where: { companyId: auth.companyId, isActive: true },
      select: {
        id: true,
        documentTypeCode: true,
        documentTypeName: true,
      },
      orderBy: [{ documentTypeName: 'asc' }, { documentTypeCode: 'asc' }],
    });
  }

  async createDocumentType(context: AuditContext, data: DocumentTypeCreate) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const row = await tx.documentType.create({
          data: { companyId: context.auth.companyId, ...data },
        });
        await this.audit.record(
          {
            ...context,
            entityType: 'DOCUMENT_TYPE',
            entityId: row.id,
            action: 'CREATE',
            newValues: row,
          },
          tx,
        );
        return row;
      });
    } catch (error) {
      this.throwDuplicate(error, 'Document Type code is already in use.');
      throw error;
    }
  }

  async updateDocumentType(
    context: AuditContext,
    id: string,
    data: DocumentTypeUpdate,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const before = await tx.documentType.findFirst({
          where: { id, companyId: context.auth.companyId },
        });
        if (!before) throw this.typeNotFound();

        const row = await tx.documentType.update({ where: { id }, data });
        await this.audit.record(
          {
            ...context,
            entityType: 'DOCUMENT_TYPE',
            entityId: id,
            action: 'UPDATE',
            oldValues: before,
            newValues: row,
          },
          tx,
        );
        return row;
      });
    } catch (error) {
      this.throwDuplicate(error, 'Document Type code is already in use.');
      throw error;
    }
  }

  async setDocumentTypeActive(
    context: AuditContext,
    id: string,
    isActive: boolean,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.documentType.findFirst({
        where: { id, companyId: context.auth.companyId },
      });
      if (!before) throw this.typeNotFound();

      const row = await tx.documentType.update({
        where: { id },
        data: { isActive },
      });
      await this.audit.record(
        {
          ...context,
          entityType: 'DOCUMENT_TYPE',
          entityId: id,
          action: isActive ? 'REACTIVATE' : 'ARCHIVE',
          oldValues: before,
          newValues: row,
        },
        tx,
      );
      return row;
    });
  }

  async listProjectDocuments(
    auth: AuthenticatedUserContext,
    projectId: string,
  ) {
    await this.access.assertAccess(auth, projectId);

    const rows = await this.prisma.document.findMany({
      where: {
        companyId: auth.companyId,
        links: {
          some: {
            entityType: 'PROJECT',
            entityId: projectId,
          },
        },
      },
      include: {
        links: { select: { entityType: true, entityId: true } },
        documentType: {
          select: {
            id: true,
            documentTypeCode: true,
            documentTypeName: true,
          },
        },
        uploadedBy: {
          select: { id: true, displayName: true },
        },
      },
      orderBy: [{ uploadedAt: 'desc' }, { fileName: 'asc' }],
    });

    const visible = await this.filterSourceDocuments(auth, projectId, rows);
    return visible.map((row) => this.toDocumentDto(row));
  }

  // A Project link is necessary, but cannot grant access to a protected source.
  // Batch scope reads across the returned documents; never expose hidden rows,
  // counts, storage keys or bytes before all linked source checks complete.
  async filterSourceDocuments<T extends { links: DocumentSourceLink[] }>(
    auth: AuthenticatedUserContext,
    projectId: string,
    rows: T[],
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<T[]> {
    // An unclassified old Project/WBS upload is never assumed price-free.
    // Quantity or aggregate-summary grants add no access to it. Owning-record
    // authority remains independently required for classified business sources.
    // DEC-054: legacy BOQ/revision grants never authorize unclassified
    // Project/WBS bytes for quantity-only or aggregate-summary readers.
    // The explicit full Cost capability (not old mixed grants) is the only
    // applicable exception. Classified Finance documents retain their
    // separate owning-source authorization below.
    const restrictUnclassified = [QUANTITY_VIEW,PROJECT_SUMMARY_VIEW].some(p=>auth.permissions.includes(p)) &&
      !auth.permissions.includes(COST_FULL_VIEW);
    const permitted = rows.filter((row) =>
      // An HR-private association always defeats every generic alias,
      // including a separately forged PROJECT, WBS or transaction link.
      row.links.every(link => !isHrPrivateDocumentSource(link.entityType) && !isXpRootDocumentSource(link.entityType)) &&
      (!restrictUnclassified || row.links.some((link) => Boolean(DOCUMENT_SOURCE_VIEW_PERMISSIONS[link.entityType]))) &&
      row.links.every((link) => {
        return documentSourcePermissions(link.entityType).every((permission) => auth.permissions.includes(permission));
      }));
    const protectedRows = permitted.filter((row) => row.links.some(
      (link) => Boolean(DOCUMENT_SOURCE_VIEW_PERMISSIONS[link.entityType]),
    ));
    if (!protectedRows.length) return permitted;

    const transferIds = [...new Set(protectedRows.flatMap((row) => row.links
      .filter((link) => link.entityType === 'STOCK_TRANSFER')
      .map((link) => link.entityId)))];
    const transfers = transferIds.length ? await db.stockTransfer.findMany({
      where: { id: { in: transferIds }, companyId: auth.companyId },
      select: { id: true, items: { select: { sourceProjectId: true, destinationProjectId: true } } },
    }) : [];
    const linkedProjectIds = [...new Set([
      ...protectedRows.flatMap((row) => row.links
        .filter((link) => link.entityType === 'PROJECT')
        .map((link) => link.entityId)),
      ...transfers.flatMap((transfer) => transfer.items.flatMap(
        (item) => [item.sourceProjectId, item.destinationProjectId],
      )),
    ])];
    const projects = await db.project.findMany({
      where: { AND: [await this.access.scopeWhere(auth, db), { id: { in: linkedProjectIds } }] },
      select: { id: true },
    });
    const projectIds = new Set(projects.map((row) => row.id));
    const accessibleTransfers = new Set(transfers.filter((transfer) =>
      transfer.items.length > 0 &&
      transfer.items.some((item) => item.sourceProjectId === projectId || item.destinationProjectId === projectId) &&
      transfer.items.every((item) => projectIds.has(item.sourceProjectId) && projectIds.has(item.destinationProjectId)),
    ).map((transfer) => transfer.id));

    // Bind PO evidence to the actual owning order, not a claimed source link.
    const purchaseOrderIds = [...new Set(protectedRows.flatMap(row => row.links
      .filter(link => link.entityType === 'PURCHASE_ORDER').map(link => link.entityId)))];
    const purchaseOrders = purchaseOrderIds.length ? await db.purchaseOrder.findMany({
      where: { id: { in: purchaseOrderIds }, companyId: auth.companyId, projectId, scopeKind: 'SINGLE_PROJECT' },
      select: { id: true },
    }) : [];
    const accessiblePurchaseOrders = new Set(purchaseOrders.map(row => row.id));

    const requestIds = [...new Set(protectedRows.flatMap(row => row.links
      .filter(link => link.entityType === 'MATERIAL_REQUEST').map(link => link.entityId)))];
    const requests = requestIds.length ? await db.materialRequest.findMany({
      where: { id: { in: requestIds }, companyId: auth.companyId, projectId }, select: { id: true },
    }) : [];
    const accessibleRequests = new Set(requests.map(row => row.id));

    const deliveryIds=[...new Set(protectedRows.flatMap(row=>row.links.filter(link=>link.entityType==='RECEIVING_DELIVERY').map(link=>link.entityId)))];
    if(deliveryIds.length)await receivingActor(auth,db);
    const deliveries=deliveryIds.length?await db.receivingDelivery.findMany({where:{id:{in:deliveryIds},companyId:auth.companyId,projectId,xpRootId:null},select:{id:true}}):[];
    const accessibleDeliveries=new Set(deliveries.map(row=>row.id));

    const receiptIds = [...new Set(protectedRows.flatMap(row => row.links.filter(link => link.entityType === 'TRANSFER_RECEIPT').map(link => link.entityId)))];
    if (receiptIds.length) await transferActor(auth, db, ['inventory.transfer.receipt_view']);
    const receipts = receiptIds.length ? await db.transferReceipt.findMany({ where: { id: { in: receiptIds }, projectId, custody: { companyId: auth.companyId } }, select: { id: true } }) : [];
    const accessibleReceipts = new Set(receipts.map(row => row.id));

    const claimIds = [...new Set(protectedRows.flatMap(row => row.links.filter(link => link.entityType === 'SUBCONTRACT_CLAIM').map(link => link.entityId)))];
    const claims = claimIds.length ? await db.subcontractClaim.findMany({ where: { id: { in: claimIds }, companyId: auth.companyId, projectId }, select: { id: true } }) : [];
    const accessibleClaims = new Set(claims.map(row => row.id));
    const physicalClaims = claimIds.length ? await db.subcontractPhysicalClaim.findMany({ where: { claimId: { in: claimIds }, companyId: auth.companyId, projectId }, select: { claimId: true } }) : [];
    if (physicalClaims.length) await physicalActor(auth, db, ['subcontracts.claim.view', 'documents.document.view']);

    return permitted.filter((row) => {
      const protectedSource = row.links.some((link) => Boolean(DOCUMENT_SOURCE_VIEW_PERMISSIONS[link.entityType]));
      return row.links.every((link) => {
        if (protectedSource && link.entityType === 'PROJECT') return projectIds.has(link.entityId);
        if (link.entityType === 'STOCK_TRANSFER') return accessibleTransfers.has(link.entityId);
        if (link.entityType === 'PURCHASE_ORDER') return projectIds.has(projectId) && accessiblePurchaseOrders.has(link.entityId);
        if (link.entityType === 'MATERIAL_REQUEST') return accessibleRequests.has(link.entityId);
        if (link.entityType === 'TRANSFER_RECEIPT') return accessibleReceipts.has(link.entityId);
        if (link.entityType === 'RECEIVING_DELIVERY') return accessibleDeliveries.has(link.entityId);
        if (link.entityType === 'SUBCONTRACT_CLAIM') return accessibleClaims.has(link.entityId);
        return true;
      });
    });
  }

  async uploadProjectDocument(
    context: AuditContext,
    projectId: string,
    documentTypeId: string,
    file: UploadedDocumentFile,
    sourceTarget?: DocumentSourceLink,
  ) {
    try {
      await this.access.assertAccess(context.auth, projectId);
      const normalized = this.policy.validate(file);

    const type = await this.prisma.documentType.findFirst({
      where: {
        id: documentTypeId,
        companyId: context.auth.companyId,
        isActive: true,
      },
      select: { id: true },
    });
    if (!type) {
      throw new UnprocessableEntityException({
        code: 'DOCUMENT_TYPE_INVALID',
        detail: 'Document Type must be active and belong to the current company.',
      });
    }

      const checksum = await checksumUploadedDocumentFile(file);
      const stored = file.path
        ? await this.storage.putFile(file.path)
        : await this.storage.put(file.buffer!);

    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const document = await tx.document.create({
          data: {
            companyId: context.auth.companyId,
            documentTypeId,
            fileName: normalized.fileName,
            storageProvider: stored.storageProvider,
            storageKey: stored.storageKey,
            mimeType: normalized.mimeType,
            fileSizeBytes: file.size,
            uploadedByUserId: context.auth.userId,
            checksum,
          },
          include: {
            documentType: {
              select: {
                id: true,
                documentTypeCode: true,
                documentTypeName: true,
              },
            },
            uploadedBy: {
              select: { id: true, displayName: true },
            },
          },
        });

        const link = await tx.documentLink.create({
          data: {
            documentId: document.id,
            entityType: 'PROJECT',
            entityId: projectId,
            linkedByUserId: context.auth.userId,
          },
        });

        await this.audit.record(
          {
            ...context,
            entityType: 'DOCUMENT',
            entityId: document.id,
            action: 'CREATE',
            newValues: this.toDocumentDto(document),
          },
          tx,
        );
        await this.audit.record(
          {
            ...context,
            entityType: 'DOCUMENT_LINK',
            entityId: link.id,
            action: 'CREATE',
            newValues: {
              documentId: document.id,
              entityType: 'PROJECT',
              entityId: projectId,
            },
          },
          tx,
        );

        // Commit the source association with the Project association. Otherwise
        // a reader could observe a temporarily unrestricted Project-only file,
        // or a failed source-link insert could leave it permanently exposed.
        if (sourceTarget) {
          const sourceLink = await tx.documentLink.create({
            data: {
              documentId: document.id,
              ...sourceTarget,
              linkedByUserId: context.auth.userId,
            },
          });
          await this.audit.record({
            ...context,
            entityType: 'DOCUMENT_LINK',
            entityId: sourceLink.id,
            action: 'CREATE',
            newValues: { documentId: document.id, ...sourceTarget, projectId },
          }, tx);
        }

        return document;
      });

      return this.toDocumentDto(row);
      } catch (error) {
        await this.storage.remove(stored.storageKey);
        throw error;
      }
    } finally {
      await cleanupUploadedDocumentFile(file);
    }
  }

  async downloadProjectDocument(
    auth: AuthenticatedUserContext,
    projectId: string,
    documentId: string,
    db: Prisma.TransactionClient = this.prisma,
  ) {
    await this.access.assertAccess(auth, projectId, db);
    const row = await db.document.findFirst({
      where: {
        id: documentId,
        companyId: auth.companyId,
        links: {
          some: { entityType: 'PROJECT', entityId: projectId },
        },
      },
      select: {
        id: true,
        fileName: true,
        mimeType: true,
        fileSizeBytes: true,
        storageKey: true,
        checksum: true,
        links: { select: { entityType: true, entityId: true } },
      },
    });
    if (!row) throw this.documentNotFound();
    if (!(await this.filterSourceDocuments(auth, projectId, [row], db)).length) {
      throw this.documentNotFound();
    }

    const bytes = await this.storage.read(row.storageKey);
    const physicalEvidence = row.links.some(link => link.entityType === 'SUBCONTRACT_CLAIM') && Boolean(await db.subcontractPhysicalClaim.findFirst({
      where: { claimId: { in: row.links.filter(link => link.entityType === 'SUBCONTRACT_CLAIM').map(link => link.entityId) }, companyId: auth.companyId, projectId }, select: { claimId: true },
    }));
    if ((physicalEvidence || row.links.some(link => ['MATERIAL_REQUEST','RECEIVING_DELIVERY','TRANSFER_RECEIPT'].includes(link.entityType))) &&
        (!row.checksum || bytes.length !== row.fileSizeBytes || createHash('sha256').update(bytes).digest('hex') !== row.checksum)) {
      throw new UnprocessableEntityException({code: physicalEvidence ? 'PHYSICAL_EVIDENCE_INTEGRITY_FAILED' : row.links.some(link=>link.entityType==='TRANSFER_RECEIPT')?'TRANSFER_EVIDENCE_INTEGRITY_FAILED':row.links.some(link=>link.entityType==='RECEIVING_DELIVERY')?'RECEIVING_EVIDENCE_INTEGRITY_FAILED':'MATERIAL_REQUEST_EVIDENCE_INTEGRITY_FAILED'});
    }

    return {
      id: row.id,
      fileName: row.fileName,
      mimeType: row.mimeType,
      fileSizeBytes: row.fileSizeBytes,
      bytes,
    };
  }

  async setProjectDocumentActive(
    context: AuditContext,
    projectId: string,
    documentId: string,
    isActive: boolean,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.access.assertAccess(context.auth, projectId, tx);

      const before = await tx.document.findFirst({
        where: {
          id: documentId,
          companyId: context.auth.companyId,
          links: {
            some: { entityType: 'PROJECT', entityId: projectId },
          },
        },
        include: { links: { select: { entityType: true, entityId: true } } },
      });
      if (!before) throw this.documentNotFound();
      if (!(await this.filterSourceDocuments(context.auth, projectId, [before], tx)).length) {
        throw this.documentNotFound();
      }

      const row = await tx.document.update({
        where: { id: documentId },
        data: { isActive },
        include: {
          documentType: {
            select: {
              id: true,
              documentTypeCode: true,
              documentTypeName: true,
            },
          },
          uploadedBy: {
            select: { id: true, displayName: true },
          },
        },
      });

      await this.audit.record(
        {
          ...context,
          entityType: 'DOCUMENT',
          entityId: documentId,
          action: isActive ? 'REACTIVATE' : 'ARCHIVE',
          oldValues: before,
          newValues: this.toDocumentDto(row),
        },
        tx,
      );

      return this.toDocumentDto(row);
    });
  }

  private toDocumentDto(row: {
    id: string;
    documentTypeId: string;
    fileName: string;
    storageProvider: string;
    mimeType: string;
    fileSizeBytes: number;
    checksum: string | null;
    uploadedAt: Date;
    isActive: boolean;
    documentType: {
      id: string;
      documentTypeCode: string;
      documentTypeName: string;
    };
    uploadedBy: {
      id: string;
      displayName: string;
    };
  }) {
    return {
      id: row.id,
      documentTypeId: row.documentTypeId,
      fileName: row.fileName,
      storageProvider: row.storageProvider,
      mimeType: row.mimeType,
      fileSizeBytes: row.fileSizeBytes,
      checksum: row.checksum,
      uploadedAt: row.uploadedAt,
      isActive: row.isActive,
      documentType: row.documentType,
      uploadedBy: row.uploadedBy,
    };
  }

  private typeNotFound() {
    return new NotFoundException({
      code: 'DOCUMENT_TYPE_NOT_FOUND',
      detail: 'Document Type not found.',
    });
  }

  private documentNotFound() {
    return new NotFoundException({
      code: 'DOCUMENT_NOT_FOUND',
      detail: 'Document not found.',
    });
  }

  private throwDuplicate(error: unknown, detail: string): void {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ConflictException({ code: 'DUPLICATE_CODE', detail });
    }
  }
}
