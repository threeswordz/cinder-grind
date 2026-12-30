import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';

import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { AdministrationService } from '../administration/administration.service';
import { NumberSequenceService } from '../administration/number-sequence.service';
import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { AuthorizationService } from '../authorization/authorization.service';
import { ProjectScopeService } from '../authorization/project-scope.service';
import { REQUIRED_PERMISSIONS_KEY } from '../authorization/permissions.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { SubcontractsController } from './subcontracts.controller';
import { SubcontractsWorkflowController } from './subcontracts-workflow.controller';
import { SubcontractsService } from './subcontracts.service';

function auth(
  companyId: string,
  userId: string,
  accessAll = false,
): AuthenticatedUserContext {
  return {
    sessionId: randomUUID(),
    userId,
    companyId,
    email: userId + '@example.com',
    displayName: 'Subcontracts User',
    roleCodes: ['SUBCONTRACTS_USER'],
    permissions: [
      'subcontracts.subcontractor.view',
      'subcontracts.subcontractor.manage',
      'subcontracts.subcontractor.archive',
      'subcontracts.agreement.view',
      'subcontracts.agreement.create',
      'subcontracts.agreement.edit',
      ...(accessAll ? ['projects.access_all'] : []),
    ],
    csrfTokenHash: '0'.repeat(64),
  };
}

test('V0.5-B workflow routes retain explicit permission metadata', () => {
  const routes = [
    ['agreementWorkflowOptions', 'subcontracts.agreement.submit'],
    ['workOrderWorkflowOptions', 'subcontracts.work_order.submit'],
    ['versions', 'subcontracts.agreement.view'],
    ['submitAgreement', 'subcontracts.agreement.submit'],
    ['approveAgreement', 'subcontracts.agreement.approve'],
    ['rejectAgreement', 'subcontracts.agreement.reject'],
    ['createRevision', 'subcontracts.agreement.revise'],
    ['updateRevision', 'subcontracts.agreement.revise'],
    ['submitRevision', 'subcontracts.agreement.submit'],
    ['approveRevision', 'subcontracts.agreement.approve'],
    ['rejectRevision', 'subcontracts.agreement.reject'],
    ['cancelAgreement', 'subcontracts.agreement.cancel'],
    ['workOrderOptions', 'subcontracts.work_order.view'],
    ['workOrders', 'subcontracts.work_order.view'],
    ['workOrder', 'subcontracts.work_order.view'],
    ['createWorkOrder', 'subcontracts.work_order.create'],
    ['updateWorkOrder', 'subcontracts.work_order.edit'],
    ['submitWorkOrder', 'subcontracts.work_order.submit'],
    ['approveWorkOrder', 'subcontracts.work_order.approve'],
    ['rejectWorkOrder', 'subcontracts.work_order.reject'],
  ] as const;

  for (const [method, permission] of routes) {
    assert.deepEqual(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        SubcontractsWorkflowController.prototype[method],
      ),
      [permission],
      method + ' must retain its Stage B permission boundary',
    );
  }
});

test('V0.5-A enforces Subcontractor Company scope and agreement Project scope', async () => {
  const prisma = new PrismaService();
  await prisma.$connect();

  try {
    const suffix = randomUUID().slice(0, 8);
    const company = await prisma.company.create({
      data: {
        companyCode: 'SUB-' + suffix,
        companyName: 'Subcontracts Test ' + suffix,
        baseCurrencyCode: 'THB',
      },
    });
    const otherCompany = await prisma.company.create({
      data: {
        companyCode: 'SBX-' + suffix,
        companyName: 'Other Subcontracts Company ' + suffix,
      },
    });
    const customer = await prisma.customer.create({
      data: {
        companyId: company.id,
        customerCode: 'SUB-C-' + suffix,
        customerName: 'Subcontracts Customer',
      },
    });
    const otherCustomer = await prisma.customer.create({
      data: {
        companyId: otherCompany.id,
        customerCode: 'SBX-C-' + suffix,
        customerName: 'Other Customer',
      },
    });
    const supplier = await prisma.supplier.create({
      data: {
        companyId: company.id,
        supplierCode: 'SUB-S-' + suffix,
        supplierName: 'Linked Supplier',
      },
    });
    const otherSupplier = await prisma.supplier.create({
      data: {
        companyId: otherCompany.id,
        supplierCode: 'SBX-S-' + suffix,
        supplierName: 'Other Supplier',
      },
    });
    const employee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'SUB-E-' + suffix,
        employeeName: 'Subcontracts Manager',
      },
    });
    const scopedUser = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: employee.id,
        email: 'sub-' + suffix + '@example.com',
        displayName: 'Subcontracts Manager',
        passwordHash: 'x',
      },
    });
    const allUser = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: (await prisma.employee.create({ data: { companyId: company.id, employeeCode: 'SCOPE-allUser-' + suffix, employeeName: 'Synthetic allUser identity' } })).id,
        email: 'sub-all-' + suffix + '@example.com',
        displayName: 'Subcontracts Administrator',
        passwordHash: 'x',
      },
    });
    const otherCompanyUser = await prisma.user.create({
      data: {
        companyId: otherCompany.id,
        employeeId: (await prisma.employee.create({ data: { companyId: otherCompany.id, employeeCode: 'SCOPE-otherCompanyUser-' + suffix, employeeName: 'Synthetic otherCompanyUser identity' } })).id,
        email: 'sub-other-' + suffix + '@example.com',
        displayName: 'Other Company User',
        passwordHash: 'x',
      },
    });
    const project = await prisma.project.create({
      data: {
        companyId: company.id,
        projectCode: 'SUB-P-' + suffix,
        projectName: 'Assigned Project',
        customerId: customer.id,
        contractValue: '100000',
        plannedStartDate: new Date('2026-10-01T00:00:00.000Z'),
        plannedCompletionDate: new Date('2027-01-31T00:00:00.000Z'),
      },
    });
    const unassigned = await prisma.project.create({
      data: {
        companyId: company.id,
        projectCode: 'SUB-U-' + suffix,
        projectName: 'Unassigned Project',
        customerId: customer.id,
        contractValue: '100000',
        plannedStartDate: new Date('2026-10-01T00:00:00.000Z'),
        plannedCompletionDate: new Date('2027-01-31T00:00:00.000Z'),
      },
    });
    await prisma.project.create({
      data: {
        companyId: otherCompany.id,
        projectCode: 'SBX-P-' + suffix,
        projectName: 'Other Project',
        customerId: otherCustomer.id,
        contractValue: '100000',
        plannedStartDate: new Date('2026-10-01T00:00:00.000Z'),
        plannedCompletionDate: new Date('2027-01-31T00:00:00.000Z'),
      },
    });
    await prisma.projectMember.create({
      data: {
        projectId: project.id,
        employeeId: employee.id,
        projectRole: 'Subcontracts Manager',
      },
    });
    const status = await prisma.statusDefinition.create({
      data: {
        companyId: company.id,
        entityType: 'SUBCONTRACT_AGREEMENT',
        statusCode: 'ACTIVE',
        statusLabel: 'Active',
      },
    });

    const authorization = new AuthorizationService();
    const access = new ProjectAccessService(
      prisma,
      new ProjectScopeService(authorization),
    );
    const service = new SubcontractsService(
      prisma,
      access,
      new AuditService(prisma),
      new NumberSequenceService(prisma),
      authorization,
    );
    const scoped = auth(company.id, scopedUser.id);
    const all = auth(company.id, allUser.id, true);

    const subcontractor = await service.createSubcontractor(
      { auth: scoped },
      {
        subcontractorCode: 'SC-' + suffix,
        subcontractorName: 'Foundation Subcontractor',
        supplierId: supplier.id,
      },
    );
    assert.equal(subcontractor.supplierId, supplier.id);

    const agreementOnly = {
      ...scoped,
      permissions: [
        'subcontracts.agreement.view',
        'subcontracts.agreement.create',
      ],
    };
    const selectorRows = await service.agreementSubcontractors(agreementOnly);
    assert.deepEqual(selectorRows, [
      {
        id: subcontractor.id,
        subcontractorCode: subcontractor.subcontractorCode,
        subcontractorName: subcontractor.subcontractorName,
      },
    ]);
    assert.deepEqual(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        SubcontractsController.prototype.agreementSubcontractors,
      ),
      ['subcontracts.agreement.view'],
      'agreement selector must not require Company-register view permission',
    );

    await assert.rejects(
      () =>
        service.createSubcontractor(
          { auth: scoped },
          {
            subcontractorCode: 'BAD-' + suffix,
            subcontractorName: 'Cross Company',
            supplierId: otherSupplier.id,
          },
        ),
      (error: unknown) => error instanceof UnprocessableEntityException,
    );

    await assert.rejects(
      () =>
        prisma.subcontractor.create({
          data: {
            companyId: company.id,
            subcontractorCode: 'DBX-' + suffix,
            subcontractorName: 'Database Cross Company',
            supplierId: otherSupplier.id,
          },
        }),
      'composite foreign key must deny a cross-Company Supplier link',
    );

    const created = await service.createAgreement(
      { auth: scoped },
      {
        projectId: project.id,
        subcontractorId: subcontractor.id,
        originalValue: '25000.00',
        scopeOfWork: 'Structural steel installation',
        currencyCode: company.baseCurrencyCode,
        operationalStatusId: status.id,
        createKey: 'stage-a-' + suffix,
      },
    );
    assert.match(created.agreementNumber, /^SC\d{4}-\d{3}$/);
    assert.equal(created.approvalState, 'DRAFT');
    assert.equal(created.projectId, project.id);

    await assert.rejects(
      () =>
        prisma.subcontractAgreement.create({
          data: {
            companyId: company.id,
            projectId: project.id,
            subcontractorId: subcontractor.id,
            agreementNumber: 'SC0000-CROSS-' + suffix,
            originalValue: '1.00',
            scopeOfWork: 'Cross-Company creator must fail',
            currencyCode: company.baseCurrencyCode,
            createdByUserId: otherCompanyUser.id,
          },
        }),
      'Agreement creator must belong to the same Company at the database boundary',
    );

    const reservedSequence = await prisma.numberSequence.findUniqueOrThrow({
      where: {
        companyId_sequenceCode: {
          companyId: company.id,
          sequenceCode: 'SUBCONTRACT_AGREEMENT',
        },
      },
    });
    const administration = new AdministrationService(
      prisma,
      new AuditService(prisma),
      new NumberSequenceService(prisma),
    );
    await assert.rejects(
      () =>
        administration.updateNumberSequence(
          { auth: scoped },
          reservedSequence.id,
          { formatTemplate: 'BAD-###', resetRule: 'NONE' },
        ),
      (error: unknown) => error instanceof ConflictException,
    );

    const retry = await service.createAgreement(
      { auth: scoped },
      {
        projectId: project.id,
        subcontractorId: subcontractor.id,
        originalValue: '25000.00',
        scopeOfWork: 'Structural steel installation',
        currencyCode: company.baseCurrencyCode,
        operationalStatusId: status.id,
        createKey: 'stage-a-' + suffix,
      },
    );
    assert.equal(retry.id, created.id);

    const secondUserSameKey = await service.createAgreement(
      { auth: all },
      {
        projectId: project.id,
        subcontractorId: subcontractor.id,
        originalValue: '25000.00',
        scopeOfWork: 'Structural steel installation',
        currencyCode: company.baseCurrencyCode,
        operationalStatusId: status.id,
        createKey: 'stage-a-' + suffix,
      },
    );
    assert.notEqual(secondUserSameKey.id, created.id);
    assert.equal(secondUserSameKey.createdByUserId, allUser.id);
    const secondUserRetry = await service.createAgreement(
      { auth: all },
      {
        projectId: project.id,
        subcontractorId: subcontractor.id,
        originalValue: '25000.00',
        scopeOfWork: 'Structural steel installation',
        currencyCode: company.baseCurrencyCode,
        operationalStatusId: status.id,
        createKey: 'stage-a-' + suffix,
      },
    );
    assert.equal(secondUserRetry.id, secondUserSameKey.id);

    const caseNormalizedRetry = await service.createAgreement(
      { auth: scoped },
      {
        projectId: project.id.toUpperCase(),
        subcontractorId: subcontractor.id.toUpperCase(),
        originalValue: '25000.00',
        scopeOfWork: 'Structural steel installation',
        currencyCode: company.baseCurrencyCode,
        operationalStatusId: status.id.toUpperCase(),
        createKey: 'stage-a-' + suffix,
      },
    );
    assert.equal(caseNormalizedRetry.id, created.id);

    const legacyCreateKey = 'legacy-stage-a-' + suffix;
    const legacyPayloadHash = createHash('sha256')
      .update(
        JSON.stringify([
          project.id.toLowerCase(),
          subcontractor.id.toLowerCase(),
          '25000.00',
          'Legacy agreement replay',
          company.baseCurrencyCode,
          status.id.toLowerCase(),
        ]),
      )
      .digest('hex');
    const legacyAgreement = await prisma.subcontractAgreement.create({
      data: {
        companyId: company.id,
        projectId: project.id,
        subcontractorId: subcontractor.id,
        agreementNumber: 'SC2610-999',
        originalValue: '25000.00',
        scopeOfWork: 'Legacy agreement replay',
        currencyCode: company.baseCurrencyCode,
        operationalStatusId: status.id,
        createKey: legacyCreateKey,
        createPayloadHash: legacyPayloadHash,
        createdByUserId: scopedUser.id,
      },
    });
    const legacyRetry = await service.createAgreement(
      { auth: scoped },
      {
        projectId: project.id,
        subcontractorId: subcontractor.id,
        originalValue: '25000.00',
        scopeOfWork: 'Legacy agreement replay',
        currencyCode: company.baseCurrencyCode,
        operationalStatusId: status.id,
        createKey: legacyCreateKey,
      },
    );
    assert.equal(
      legacyRetry.id,
      legacyAgreement.id,
      'pre-Stage-D create-key retries must accept the legacy payload hash when retention stays at defaults',
    );

    await assert.rejects(
      () =>
        service.createAgreement(
          { auth: scoped },
          {
            projectId: project.id,
            subcontractorId: subcontractor.id,
            originalValue: '26000.00',
            scopeOfWork: 'Changed payload must conflict',
            currencyCode: company.baseCurrencyCode,
            operationalStatusId: status.id,
            createKey: 'stage-a-' + suffix,
          },
        ),
      (error: unknown) => error instanceof ConflictException,
    );

    await service.updateAgreement(
      { auth: scoped },
      created.id,
      {
        originalValue: '27500.00',
        scopeOfWork: 'Edited after creation',
      },
    );
    const originalReplayAfterEdit = await service.createAgreement(
      { auth: scoped },
      {
        projectId: project.id,
        subcontractorId: subcontractor.id,
        originalValue: '25000.00',
        scopeOfWork: 'Structural steel installation',
        currencyCode: company.baseCurrencyCode,
        operationalStatusId: status.id,
        createKey: 'stage-a-' + suffix,
      },
    );
    assert.equal(originalReplayAfterEdit.id, created.id);
    assert.equal(originalReplayAfterEdit.scopeOfWork, 'Edited after creation');
    await assert.rejects(
      () =>
        service.createAgreement(
          { auth: scoped },
          {
            projectId: project.id,
            subcontractorId: subcontractor.id,
            originalValue: '27500.00',
            scopeOfWork: 'Edited after creation',
            currencyCode: company.baseCurrencyCode,
            operationalStatusId: status.id,
            createKey: 'stage-a-' + suffix,
          },
        ),
      (error: unknown) => error instanceof ConflictException,
    );

    const createOnly = {
      ...scoped,
      permissions: ['subcontracts.agreement.create'],
    };
    await assert.rejects(
      () =>
        service.createAgreement(
          { auth: createOnly },
          {
            projectId: project.id,
            subcontractorId: subcontractor.id,
            originalValue: '25000.00',
            scopeOfWork: 'Must not disclose an existing create-key result',
            currencyCode: company.baseCurrencyCode,
            createKey: 'stage-a-' + suffix,
          },
        ),
      (error: unknown) => error instanceof ForbiddenException,
    );

    await assert.rejects(
      () =>
        service.createAgreement(
          { auth: scoped },
          {
            projectId: unassigned.id,
            subcontractorId: subcontractor.id,
            originalValue: '1000.00',
            scopeOfWork: 'Unauthorized Project',
            currencyCode: company.baseCurrencyCode,
          },
        ),
      (error: unknown) => error instanceof ForbiddenException,
    );

    const restricted = await service.createAgreement(
      { auth: all },
      {
        projectId: unassigned.id,
        subcontractorId: subcontractor.id,
        originalValue: '5000.00',
        scopeOfWork: 'Access-all Project',
        currencyCode: company.baseCurrencyCode,
        createKey: 'restricted-' + suffix,
      },
    );
    const scopedSameKey = await service.createAgreement(
      { auth: scoped },
      {
        projectId: project.id,
        subcontractorId: subcontractor.id,
        originalValue: '5000.00',
        scopeOfWork: 'Independent creator-scoped request',
        currencyCode: company.baseCurrencyCode,
        createKey: 'restricted-' + suffix,
      },
    );
    assert.notEqual(scopedSameKey.id, restricted.id);
    assert.equal(scopedSameKey.createdByUserId, scopedUser.id);
    assert.equal(scopedSameKey.projectId, project.id);
    await assert.rejects(
      () => service.getAgreement(scoped, restricted.id),
      (error: unknown) => error instanceof ForbiddenException,
    );

    let releaseArchive!: () => void;
    let archiveLocked!: () => void;
    const releaseArchivePromise = new Promise<void>((resolve) => {
      releaseArchive = resolve;
    });
    const archiveLockedPromise = new Promise<void>((resolve) => {
      archiveLocked = resolve;
    });
    const concurrentArchive = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id"
        FROM "subcontractors"
        WHERE "id" = ${subcontractor.id}::uuid
        FOR UPDATE`;
      archiveLocked();
      await releaseArchivePromise;
      await tx.subcontractor.update({
        where: { id: subcontractor.id },
        data: { isActive: false },
      });
    });
    await archiveLockedPromise;
    let concurrentCreateSettled = false;
    const concurrentCreate = service
      .createAgreement(
        { auth: scoped },
        {
          projectId: project.id,
          subcontractorId: subcontractor.id,
          originalValue: '1200.00',
          scopeOfWork: 'Concurrent archive guard',
          currencyCode: company.baseCurrencyCode,
          createKey: 'archive-race-' + suffix,
        },
      )
      .finally(() => {
        concurrentCreateSettled = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
      concurrentCreateSettled,
      false,
      'agreement creation must wait for the Subcontractor lifecycle lock',
    );
    releaseArchive();
    await concurrentArchive;
    await assert.rejects(
      concurrentCreate,
      (error: unknown) => error instanceof UnprocessableEntityException,
    );
    await service.reactivateSubcontractor({ auth: scoped }, subcontractor.id);

    let releaseProjectArchive!: () => void;
    let projectArchiveLocked!: () => void;
    const releaseProjectArchivePromise = new Promise<void>((resolve) => {
      releaseProjectArchive = resolve;
    });
    const projectArchiveLockedPromise = new Promise<void>((resolve) => {
      projectArchiveLocked = resolve;
    });
    const concurrentProjectArchive = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id"
        FROM "projects"
        WHERE "id" = ${project.id}::uuid
        FOR UPDATE`;
      projectArchiveLocked();
      await releaseProjectArchivePromise;
      await tx.project.update({
        where: { id: project.id },
        data: { isActive: false },
      });
    });
    await projectArchiveLockedPromise;
    let projectCreateSettled = false;
    const concurrentProjectCreate = service
      .createAgreement(
        { auth: scoped },
        {
          projectId: project.id,
          subcontractorId: subcontractor.id,
          originalValue: '1300.00',
          scopeOfWork: 'Concurrent Project archive guard',
          currencyCode: company.baseCurrencyCode,
          createKey: 'project-archive-race-' + suffix,
        },
      )
      .finally(() => {
        projectCreateSettled = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
      projectCreateSettled,
      false,
      'agreement creation must wait for the Project lifecycle lock',
    );
    releaseProjectArchive();
    await concurrentProjectArchive;
    await assert.rejects(
      concurrentProjectCreate,
      (error: unknown) => error instanceof UnprocessableEntityException,
    );
    await prisma.project.update({
      where: { id: project.id },
      data: { isActive: true },
    });

    const rejectAfterConcurrentStatusArchive = async (
      operation: () => Promise<unknown>,
      waitingMessage: string,
    ) => {
      let releaseStatusArchive!: () => void;
      let statusArchiveLocked!: () => void;
      const releaseStatusArchivePromise = new Promise<void>((resolve) => {
        releaseStatusArchive = resolve;
      });
      const statusArchiveLockedPromise = new Promise<void>((resolve) => {
        statusArchiveLocked = resolve;
      });
      const concurrentStatusArchive = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id"
          FROM "status_definitions"
          WHERE "id" = ${status.id}::uuid
          FOR UPDATE`;
        statusArchiveLocked();
        await releaseStatusArchivePromise;
        await tx.statusDefinition.update({
          where: { id: status.id },
          data: { isActive: false },
        });
      });
      await statusArchiveLockedPromise;
      let operationSettled = false;
      const pendingOperation = operation().finally(() => {
        operationSettled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(operationSettled, false, waitingMessage);
      releaseStatusArchive();
      await concurrentStatusArchive;
      await assert.rejects(
        pendingOperation,
        (error: unknown) => error instanceof UnprocessableEntityException,
      );
      await prisma.statusDefinition.update({
        where: { id: status.id },
        data: { isActive: true },
      });
    };

    await rejectAfterConcurrentStatusArchive(
      () =>
        service.createAgreement(
          { auth: scoped },
          {
            projectId: project.id,
            subcontractorId: subcontractor.id,
            originalValue: '1400.00',
            scopeOfWork: 'Concurrent status archive creation guard',
            currencyCode: company.baseCurrencyCode,
            operationalStatusId: status.id,
            createKey: 'status-create-race-' + suffix,
          },
        ),
      'agreement creation must wait for the status lifecycle lock',
    );
    await rejectAfterConcurrentStatusArchive(
      () =>
        service.updateAgreement(
          { auth: scoped },
          created.id,
          { operationalStatusId: status.id },
        ),
      'agreement edit must wait for the status lifecycle lock',
    );

    await service.archiveSubcontractor({ auth: scoped }, subcontractor.id);
    await assert.rejects(
      () =>
        service.createAgreement(
          { auth: scoped },
          {
            projectId: project.id,
            subcontractorId: subcontractor.id,
            originalValue: '1000.00',
            scopeOfWork: 'Inactive reference',
            currencyCode: company.baseCurrencyCode,
          },
        ),
      (error: unknown) => error instanceof UnprocessableEntityException,
    );

    await assert.rejects(
      () =>
        prisma.subcontractAgreement.create({
          data: {
            companyId: company.id,
            projectId: project.id,
            subcontractorId: subcontractor.id,
            agreementNumber: 'SC0000-NOHASH-' + suffix,
            originalValue: '1.00',
            scopeOfWork: 'Invalid missing create payload hash',
            currencyCode: company.baseCurrencyCode,
            createKey: 'missing-hash-' + suffix,
            createPayloadHash: null,
            createdByUserId: scopedUser.id,
          },
        }),
      'A create key must have a non-null valid payload fingerprint',
    );

    await assert.rejects(
      () =>
        prisma.subcontractAgreement.update({
          where: { id: created.id },
          data: { agreementNumber: 'SC0000-999' },
        }),
      'Agreement number must remain immutable below the API boundary',
    );
    await assert.rejects(
      () =>
        prisma.subcontractAgreement.update({
          where: { id: created.id },
          data: { projectId: unassigned.id },
        }),
      'Agreement Project identity must remain immutable below the API boundary',
    );
    await assert.rejects(
      () =>
        prisma.subcontractAgreement.update({
          where: { id: created.id },
          data: { createPayloadHash: '0'.repeat(64) },
        }),
      'Agreement creation-payload fingerprint must remain immutable below the API boundary',
    );

    await assert.rejects(
      () => prisma.subcontractor.delete({ where: { id: subcontractor.id } }),
      'Subcontractor history must be archived, never deleted',
    );
    await assert.rejects(
      () => prisma.subcontractAgreement.delete({ where: { id: created.id } }),
      'Agreement history cannot be deleted',
    );

    const audit = await prisma.auditLog.findMany({
      where: {
        companyId: company.id,
        entityType: {
          in: ['SUBCONTRACTOR', 'SUBCONTRACT_AGREEMENT'],
        },
      },
      select: { action: true },
    });
    assert.ok(audit.some((row) => row.action === 'CREATE'));
    assert.ok(audit.some((row) => row.action === 'CREATE_DRAFT'));
    assert.ok(audit.some((row) => row.action === 'ARCHIVE'));

    const stageAPermissionCodes = [
      'subcontracts.subcontractor.view',
      'subcontracts.subcontractor.manage',
      'subcontracts.subcontractor.archive',
      'subcontracts.agreement.view',
      'subcontracts.agreement.create',
      'subcontracts.agreement.edit',
    ];
    const stageAPermissions = await prisma.permission.findMany({
      where: { permissionCode: { in: stageAPermissionCodes } },
      select: { permissionCode: true },
      orderBy: { permissionCode: 'asc' },
    });
    assert.deepEqual(
      stageAPermissions.map((row) => row.permissionCode),
      [...stageAPermissionCodes].sort(),
      'all six V0.5-A permissions must remain provisioned as later stages add permissions',
    );
  } finally {
    await prisma.$disconnect();
  }
});

// First use of a Company's agreement sequence by several requests at once (#414 8222459141).
test('concurrent first use of the agreement sequence serves every request once, with unique numbers', async (t) => {
  const prisma = new PrismaService(), blocker = new PrismaService();
  await prisma.$connect(); await blocker.$connect();
  try {
    const authorization = new AuthorizationService();
    const service = new SubcontractsService(
      prisma,
      new ProjectAccessService(prisma, new ProjectScopeService(authorization)),
      new AuditService(prisma),
      new NumberSequenceService(prisma),
      authorization,
    );
    const fresh = async () => {
      const suffix = randomUUID().slice(0, 8);
      const company = await prisma.company.create({ data: { companyCode: 'SEQ-' + suffix, companyName: 'Sequence ' + suffix, baseCurrencyCode: 'THB' } });
      const customer = await prisma.customer.create({ data: { companyId: company.id, customerCode: 'C-' + suffix, customerName: 'Customer' } });
      const project = await prisma.project.create({ data: { companyId: company.id, projectCode: 'P-' + suffix, projectName: 'Project', customerId: customer.id, contractValue: '1000', plannedStartDate: new Date('2026-10-01T00:00:00.000Z'), plannedCompletionDate: new Date('2027-01-31T00:00:00.000Z') } });
      const employee = await prisma.employee.create({ data: { companyId: company.id, employeeCode: 'E-' + suffix, employeeName: 'Maker' } });
      const user = await prisma.user.create({ data: { companyId: company.id, employeeId: employee.id, email: 'seq-' + suffix + '@example.com', displayName: 'Maker', passwordHash: 'x' } });
      await prisma.projectMember.create({ data: { projectId: project.id, employeeId: employee.id, projectRole: 'Maker' } });
      const subcontractor = await prisma.subcontractor.create({ data: { companyId: company.id, subcontractorCode: 'S-' + suffix, subcontractorName: 'Subcontractor' } });
      const context = { auth: auth(company.id, user.id) };
      const input = (createKey: string, originalValue = '100.00') => ({ projectId: project.id, subcontractorId: subcontractor.id, originalValue, scopeOfWork: 'Sequence scope', currencyCode: 'THB', createKey });
      return {
        create: (createKey: string, originalValue?: string) => service.createAgreement(context, input(createKey, originalValue)),
        state: async () => ({
          sequence: await prisma.numberSequence.findUnique({ where: { companyId_sequenceCode: { companyId: company.id, sequenceCode: 'SUBCONTRACT_AGREEMENT' } } }),
          rows: await prisma.subcontractAgreement.findMany({ where: { companyId: company.id }, select: { id: true, agreementNumber: true } }),
          audits: await prisma.auditLog.count({ where: { companyId: company.id, entityType: 'SUBCONTRACT_AGREEMENT', action: 'CREATE_DRAFT' } }),
        }),
      };
    };
    // Every insert waits here, so all requests have found no sequence row before any of them writes one.
    const together = async <T>(senders: (() => Promise<T>)[]) => {
      let release = () => {}, ready = () => {};
      const hold = new Promise<void>(resolve => { release = resolve; }), taken = new Promise<void>(resolve => { ready = resolve; });
      const done = blocker.$transaction(async tx => { await tx.$executeRawUnsafe('LOCK TABLE number_sequences IN EXCLUSIVE MODE'); ready(); await hold; }, { timeout: 90_000, maxWait: 10_000 });
      await taken;
      const results = Promise.allSettled(senders.map(send => send()));
      try {
        let waiting = 0;
        for (let attempt = 0; attempt < 60 && waiting < senders.length; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 25));
          const [row] = await blocker.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND relation = 'number_sequences'::regclass`;
          waiting = row!.n;
        }
        assert.equal(waiting, senders.length, 'fixture: every request reached the seed');
      } finally { release(); await done; }
      return results;
    };
    const values = <T>(results: PromiseSettledResult<T>[]) => results.map(result => {
      if (result.status === 'rejected') throw result.reason;
      return result.value;
    });

    await t.test('distinct keys all succeed with one sequence row and consecutive numbers', async () => {
      const f = await fresh();
      const made = values(await together([randomUUID(), randomUUID(), randomUUID()].map(key => () => f.create(key))));
      const after = await f.state();
      assert.deepEqual(made.map(row => row.agreementNumber.slice(-3)).sort(), ['001', '002', '003']);
      assert.equal(after.rows.length, 3);
      assert.equal(after.audits, 3);
      assert.deepEqual([after.sequence!.formatTemplate, after.sequence!.resetRule, after.sequence!.nextValue], ['SCYYMM-###', 'MONTHLY', 4]);
      // A warm sequence takes the next number.
      assert.equal((await f.create(randomUUID())).agreementNumber.slice(-3), '004');
    });

    await t.test('the same key at once yields one agreement and one audit row, and a retry writes nothing', async () => {
      const f = await fresh(), key = randomUUID();
      const made = values(await together([1, 2, 3].map(() => () => f.create(key))));
      const after = await f.state();
      assert.equal(new Set(made.map(row => row.id)).size, 1);
      assert.deepEqual(after.rows, [{ id: made[0]!.id, agreementNumber: made[0]!.agreementNumber }]);
      assert.equal(after.audits, 1);
      // Numbers are allocated before the business transaction, so a losing request can leave one unused.
      t.diagnostic('same key, three at once: agreement ' + made[0]!.agreementNumber.slice(-3) + ', nextValue ' + after.sequence!.nextValue);
      assert.ok(after.sequence!.nextValue >= 2 && after.sequence!.nextValue <= 4);
      assert.equal((await f.create(key)).id, made[0]!.id);
      await assert.rejects(f.create(key, '200.00'), (error: unknown) => error instanceof ConflictException);
      assert.deepEqual(await f.state(), after);
    });
  } finally {
    await blocker.$disconnect();
    await prisma.$disconnect();
  }
});
