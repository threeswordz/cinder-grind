import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { NumberSequenceService } from '../administration/number-sequence.service';
import { ApprovalService } from '../approval/approval.service';
import { AuditService } from '../audit/audit.service';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { AuthorizationService } from '../authorization/authorization.service';
import { ProjectScopeService } from '../authorization/project-scope.service';
import { PrismaService } from '../prisma/prisma.service';
import { GoodsReceiptService } from '../inventory/goods-receipt.service';
import { InventoryQuantityService } from '../inventory/inventory-quantity.service';
import { InventoryReportService } from '../inventory/inventory-report.service';
import { InventoryService } from '../inventory/inventory.service';
import { MaterialIssueService } from '../inventory/material-issue.service';
import { MaterialReservationService } from '../inventory/material-reservation.service';
import { MaterialReturnService } from '../inventory/material-return.service';
import { StockBalanceService } from '../inventory/stock-balance.service';
import { StockTransferService } from '../inventory/stock-transfer.service';
import { ProjectAccessService } from '../projects/project-access.service';
import { CostControlService } from '../cost-control/cost-control.service';
import { ReportingService } from '../reporting/reporting.service';
import { SchedulingProgressService } from '../scheduling/scheduling-progress.service';
import { ProcurementService } from './procurement.service';
import { PurchaseOrderService } from './purchase-order.service';
import { SourcingService } from './sourcing.service';

function auth(
  companyId: string,
  userId: string,
  roleCodes: string[],
): AuthenticatedUserContext {
  return {
    sessionId: randomUUID(),
    userId,
    companyId,
    email: userId + '@example.com',
    displayName: userId,
    roleCodes,
    permissions: [
      'procurement.pr.view',
      'procurement.pr.manage',
      'procurement.pr.submit',
      'procurement.pr.approve',
      'procurement.rfq.view',
      'procurement.rfq.manage',
      'procurement.quotation.view',
      'procurement.quotation.manage',
      'procurement.award.select',
      'procurement.po.view',
      'procurement.po.create',
      'procurement.po.edit',
      'procurement.po.submit',
      'procurement.po.approve',
      'procurement.po.reject',
      'procurement.po.cancel',
      'procurement.po.revise',
    ],
    csrfTokenHash: '0'.repeat(64),
  };
}

test('V0.3-D Purchase Orders preserve awarded-source traceability, approval and revision history', async () => {
  const prisma = new PrismaService();
  await prisma.$connect();

  try {
    const [clock] = await prisma.$queryRaw<Array<{ today: string }>>`
      SELECT CURRENT_DATE::text AS today
    `;
    assert.ok(clock?.today);
    const today = new Date(clock.today + 'T00:00:00.000Z');
    const closingDate = new Date(today);
    closingDate.setUTCDate(closingDate.getUTCDate() + 7);
    const requiredOnSite = new Date(today);
    requiredOnSite.setUTCDate(requiredOnSite.getUTCDate() + 21);
    const expectedDelivery = new Date(today);
    expectedDelivery.setUTCDate(expectedDelivery.getUTCDate() + 14);
    const revisedExpectedDelivery = new Date(today);
    revisedExpectedDelivery.setUTCDate(
      revisedExpectedDelivery.getUTCDate() + 18,
    );

    const suffix = randomUUID().slice(0, 8);
    const company = await prisma.company.create({
      data: {
        companyCode: 'PO-' + suffix,
        companyName: 'Purchase Order Test ' + suffix,
      },
    });
    const customer = await prisma.customer.create({
      data: {
        companyId: company.id,
        customerCode: 'PO-C-' + suffix,
        customerName: 'PO Customer',
      },
    });

    const makerEmployee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'PO-M-' + suffix,
        employeeName: 'PO Maker',
      },
    });
    const checkerEmployee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'PO-CHECK-' + suffix,
        employeeName: 'PO Checker',
      },
    });
    const outsiderEmployee = await prisma.employee.create({
      data: {
        companyId: company.id,
        employeeCode: 'PO-OUT-' + suffix,
        employeeName: 'PO Outsider',
      },
    });

    const maker = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: makerEmployee.id,
        email: 'po-maker-' + suffix + '@example.com',
        displayName: 'PO Maker',
        passwordHash: 'x',
      },
    });
    const checker = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: checkerEmployee.id,
        email: 'po-checker-' + suffix + '@example.com',
        displayName: 'PO Checker',
        passwordHash: 'x',
      },
    });
    const outsider = await prisma.user.create({
      data: {
        companyId: company.id,
        employeeId: outsiderEmployee.id,
        email: 'po-outsider-' + suffix + '@example.com',
        displayName: 'PO Outsider',
        passwordHash: 'x',
      },
    });

    const project = await prisma.project.create({
      data: {
        companyId: company.id,
        projectCode: 'PO-P-' + suffix,
        projectName: 'PO Project',
        customerId: customer.id,
        contractValue: '1000000',
        plannedStartDate: new Date('2026-10-01T00:00:00.000Z'),
        plannedCompletionDate: new Date('2027-06-30T00:00:00.000Z'),
      },
    });
    await prisma.projectMember.createMany({
      data: [
        {
          projectId: project.id,
          employeeId: makerEmployee.id,
          projectRole: 'Procurement',
        },
        {
          projectId: project.id,
          employeeId: checkerEmployee.id,
          projectRole: 'PO Approver',
        },
      ],
    });

    const wbs = await prisma.wbsElement.create({
      data: {
        projectId: project.id,
        wbsCode: '01',
        wbsName: 'Structure',
      },
    });
    const costCode = await prisma.costCode.create({
      data: {
        companyId: company.id,
        costCode: 'MAT-' + suffix,
        costName: 'Materials',
      },
    });
    const uom = await prisma.unitOfMeasure.create({
      data: {
        companyId: company.id,
        uomCode: 'EA-' + suffix,
        uomName: 'Each',
        decimalPlaces: 2,
      },
    });
    const material = await prisma.material.create({
      data: {
        companyId: company.id,
        materialCode: 'STEEL-' + suffix,
        materialName: 'Reinforcement steel',
        defaultUomId: uom.id,
      },
    });
    const supplier = await prisma.supplier.create({
      data: {
        companyId: company.id,
        supplierCode: 'SUP-' + suffix,
        supplierName: 'PO Supplier',
      },
    });

    await prisma.numberSequence.createMany({
      data: [
        {
          companyId: company.id,
          entityType: 'PURCHASE_REQUEST',
          sequenceCode: 'PURCHASE_REQUEST',
          formatTemplate: 'PRYYMM-###',
          resetRule: 'MONTHLY',
        },
        {
          companyId: company.id,
          entityType: 'RFQ',
          sequenceCode: 'RFQ',
          formatTemplate: 'RFQYYMM-###',
          resetRule: 'MONTHLY',
        },
        {
          companyId: company.id,
          entityType: 'PURCHASE_ORDER',
          sequenceCode: 'PURCHASE_ORDER',
          formatTemplate: 'POYYMM-###',
          resetRule: 'MONTHLY',
        },
        {
          companyId: company.id,
          entityType: 'GOODS_RECEIPT',
          sequenceCode: 'GOODS_RECEIPT',
          formatTemplate: 'GRNYYMM-###',
          resetRule: 'MONTHLY',
        },
        {
          companyId: company.id,
          entityType: 'MATERIAL_RESERVATION',
          sequenceCode: 'MATERIAL_RESERVATION',
          formatTemplate: 'RSVYYMM-###',
          resetRule: 'MONTHLY',
        },
        {
          companyId: company.id,
          entityType: 'MATERIAL_ISSUE',
          sequenceCode: 'MATERIAL_ISSUE',
          formatTemplate: 'MIYYMM-###',
          resetRule: 'MONTHLY',
        },
        {
          companyId: company.id,
          entityType: 'MATERIAL_RETURN',
          sequenceCode: 'MATERIAL_RETURN',
          formatTemplate: 'MRTYYMM-###',
          resetRule: 'MONTHLY',
        },
        {
          companyId: company.id,
          entityType: 'STOCK_TRANSFER',
          sequenceCode: 'STOCK_TRANSFER',
          formatTemplate: 'STYYMM-###',
          resetRule: 'MONTHLY',
        },
      ],
    });

    const approverRole = await prisma.role.create({
      data: {
        companyId: company.id,
        roleCode: 'PO_APPROVER_' + suffix,
        roleName: 'PO Approver',
      },
    });
    const prWorkflow = await prisma.approvalWorkflow.create({
      data: {
        companyId: company.id,
        workflowCode: 'PO_PR_' + suffix,
        entityType: 'PURCHASE_REQUEST',
        workflowName: 'PR Approval',
        steps: {
          create: [
            {
              stepNo: 1,
              stepName: 'Approve demand',
              requiredApprovals: 1,
              stepRoles: {
                create: [{ roleId: approverRole.id }],
              },
            },
          ],
        },
      },
    });
    const poWorkflow = await prisma.approvalWorkflow.create({
      data: {
        companyId: company.id,
        workflowCode: 'PO_WORKFLOW_' + suffix,
        entityType: 'PURCHASE_ORDER',
        workflowName: 'PO Approval',
        steps: {
          create: [
            {
              stepNo: 1,
              stepName: 'Approve commitment',
              requiredApprovals: 1,
              stepRoles: {
                create: [{ roleId: approverRole.id }],
              },
            },
          ],
        },
      },
    });

    const receiptWorkflow = await prisma.approvalWorkflow.create({
      data: {
        companyId: company.id,
        workflowCode: 'PO_RECEIPT_' + suffix,
        entityType: 'GOODS_RECEIPT',
        workflowName: 'Receipt Approval',
        steps: {
          create: [{
            stepNo: 1, stepName: 'Approve received stock',
            requiredApprovals: 1,
            stepRoles: { create: [{ roleId: approverRole.id }] },
          }],
        },
      },
    });

    const issueWorkflow = await prisma.approvalWorkflow.create({
      data: {
        companyId: company.id,
        workflowCode: 'MATERIAL_ISSUE_' + suffix,
        entityType: 'MATERIAL_ISSUE',
        workflowName: 'Material Issue Approval',
        steps: {
          create: [{
            stepNo: 1,
            stepName: 'Approve material issue',
            requiredApprovals: 1,
            stepRoles: { create: [{ roleId: approverRole.id }] },
          }],
        },
      },
    });
    const returnWorkflow = await prisma.approvalWorkflow.create({
      data: {
        companyId: company.id,
        workflowCode: 'MATERIAL_RETURN_' + suffix,
        entityType: 'MATERIAL_RETURN',
        workflowName: 'Material Return Approval',
        steps: {
          create: [{
            stepNo: 1,
            stepName: 'Approve material return',
            requiredApprovals: 1,
            stepRoles: { create: [{ roleId: approverRole.id }] },
          }],
        },
      },
    });
    const transferWorkflow = await prisma.approvalWorkflow.create({
      data: {
        companyId: company.id,
        workflowCode: 'STOCK_TRANSFER_' + suffix,
        entityType: 'STOCK_TRANSFER',
        workflowName: 'Stock Transfer Approval',
        steps: {
          create: [{
            stepNo: 1,
            stepName: 'Approve stock transfer',
            requiredApprovals: 1,
            stepRoles: { create: [{ roleId: approverRole.id }] },
          }],
        },
      },
    });

    const access = new ProjectAccessService(
      prisma,
      new ProjectScopeService(new AuthorizationService()),
    );
    const reporting = new ReportingService(
      prisma,
      access,
      null as unknown as SchedulingProgressService,
    );
    const audit = new AuditService(prisma);
    const approvals = new ApprovalService(prisma);
    const numbers = new NumberSequenceService(prisma);
    const procurement = new ProcurementService(
      prisma,
      access,
      audit,
      approvals,
      numbers,
    );
    const sourcing = new SourcingService(
      prisma,
      access,
      audit,
      numbers,
    );
    const purchaseOrders = new PurchaseOrderService(
      prisma,
      access,
      audit,
      approvals,
      numbers,
    );

    const quantities = new InventoryQuantityService(prisma);
    const inventory = new InventoryService(prisma, access, audit);
    const receipts = new GoodsReceiptService(
      prisma,
      access,
      audit,
      approvals,
      numbers,
      quantities,
    );
    const balances = new StockBalanceService(prisma, access);
    const inventoryReports = new InventoryReportService(prisma, access, balances);
    const reservations = new MaterialReservationService(
      prisma, access, audit, numbers, quantities,
    );
    const materialIssues = new MaterialIssueService(
      prisma, access, audit, approvals, numbers, quantities,
    );
    const materialReturns = new MaterialReturnService(
      prisma, access, audit, approvals, numbers, quantities,
    );
    const stockTransfers = new StockTransferService(
      prisma, access, audit, approvals, numbers, quantities,
    );

    const makerAuth = auth(company.id, maker.id, ['PO_MAKER']);
    const checkerAuth = auth(company.id, checker.id, [
      approverRole.roleCode,
    ]);
    // Synthetic fixture only: exercise the new fenced path with persisted authority.
    const fencedCodes = ['procurement.po.approve','procurement.po.reject','inventory.receipt.approve'];
    const fencedPermissions = await prisma.permission.findMany({
      where:{permissionCode:{in:fencedCodes}},
    });
    assert.equal(fencedPermissions.length,fencedCodes.length);
    await prisma.userRole.create({data:{companyId:company.id,userId:checker.id,roleId:approverRole.id}});
    await prisma.rolePermission.createMany({data:fencedPermissions.map(p=>({roleId:approverRole.id,permissionId:p.id})),skipDuplicates:true});
    await prisma.userSession.create({data:{id:checkerAuth.sessionId,userId:checker.id,
      tokenHash:randomUUID(),csrfTokenHash:randomUUID(),expiresAt:new Date(Date.now()+3600000)}});
    const fencedCheckerAuth = {...checkerAuth,permissions:[...checkerAuth.permissions,'inventory.receipt.approve']};
    const outsiderAuth = auth(company.id, outsider.id, [
      'PO_OUTSIDER',
    ]);

    const pr = await procurement.createRequest(
      { auth: makerAuth },
      project.id,
      'PO source demand',
    );
    const prLine = await procurement.createLine(
      { auth: makerAuth },
      pr.id,
      {
        lineType: 'MATERIAL',
        materialId: material.id,
        quantity: new Prisma.Decimal('10'),
        uomId: uom.id,
        wbsId: wbs.id,
        costCodeId: costCode.id,
        requiredOnSite,
      },
    );
    await procurement.submitRequest(
      { auth: makerAuth },
      pr.id,
      prWorkflow.workflowCode,
    );
    const approvedPr = await procurement.approveRequest(
      { auth: checkerAuth },
      pr.id,
      'Approved for sourcing.',
    );
    assert.equal(approvedPr.lifecycleState, 'APPROVED');

    const rfq = await sourcing.createRfq(
      { auth: makerAuth },
      project.id,
      {
        closingDate,
        lines: [
          {
            purchaseRequestLineId: prLine.id,
            quantity: new Prisma.Decimal('10'),
          },
        ],
      },
    );
    await sourcing.inviteSupplier(
      { auth: makerAuth },
      rfq.id,
      supplier.id,
    );
    const quotation = await sourcing.createQuotation(
      { auth: makerAuth },
      rfq.id,
      supplier.id,
      {
        quotationDate: today,
        supplierReference: 'Q-' + suffix,
      },
    );
    const rfqDetail = await sourcing.getRfq(makerAuth, rfq.id);
    const rfqLine = rfqDetail.lines[0]!;
    const quotationLine = await sourcing.upsertQuotationLine(
      { auth: makerAuth },
      quotation.id,
      rfqLine.id,
      {
        quantity: new Prisma.Decimal('10'),
        unitPrice: new Prisma.Decimal('12.5'),
      },
    );
    const award = await sourcing.selectAward(
      { auth: makerAuth },
      rfqLine.id,
      quotationLine.id,
      'Selected supplier.',
    );

    const options = await purchaseOrders.availableAwards(
      makerAuth,
      project.id,
    );
    assert.equal(options.some((item) => item.id === award.id), true);

    const draft = await purchaseOrders.createOrder(
      { auth: makerAuth },
      project.id,
      [award.id],
      'Initial PO',
    );
    assert.match(draft.poNumber, /^PO\d{4}-\d{3}$/);
    assert.equal(draft.revisionNo, 0);
    assert.equal(draft.supplierId, supplier.id);
    assert.equal(draft.lines.length, 1);
    assert.equal(draft.lines[0]?.quotationAwardId, award.id);
    assert.equal(
      draft.lines[0]?.purchaseRequestLineId,
      prLine.id,
    );
    assert.equal(draft.lines[0]?.rfqId, rfq.id);
    assert.equal(
      draft.lines[0]?.supplierQuotationId,
      quotation.id,
    );
    assert.equal(draft.lines[0]?.quantity.toString(), '10');
    assert.equal(draft.lines[0]?.unitPrice.toString(), '12.5');
    assert.equal(draft.lines[0]?.amount.toString(), '125');
    assert.equal(draft.lines[0]?.wbsId, wbs.id);
    assert.equal(draft.lines[0]?.costCodeId, costCode.id);

    await assert.rejects(
      () =>
        purchaseOrders.createOrder(
          { auth: makerAuth },
          project.id,
          [award.id],
        ),
      (error: unknown) => error instanceof ConflictException,
    );

    await assert.rejects(
      () =>
        purchaseOrders.updateLine(
          { auth: makerAuth },
          draft.lines[0]!.id,
          { quantity: new Prisma.Decimal('11') },
        ),
      (error: unknown) =>
        error instanceof UnprocessableEntityException,
      'PO quantity above the Supplier Award must be rejected.',
    );
    await assert.rejects(
      () =>
        prisma.purchaseOrderLine.update({
          where: { id: draft.lines[0]!.id },
          data: {
            quantity: new Prisma.Decimal('11'),
            amount: new Prisma.Decimal('137.5'),
          },
        }),
      'Database guard must reject PO quantity above its Supplier Award.',
    );

    const updatedLine = await purchaseOrders.updateLine(
      { auth: makerAuth },
      draft.lines[0]!.id,
      {
        quantity: new Prisma.Decimal('9'),
        unitPrice: new Prisma.Decimal('13'),
        expectedDelivery,
        remarks: 'Confirmed delivery.',
      },
    );
    assert.equal(updatedLine.amount.toString(), '117');
    assert.equal(
      updatedLine.expectedDelivery?.toISOString().slice(0, 10),
      expectedDelivery.toISOString().slice(0, 10),
    );

    // PUR01 requires explicit known commercial terms, even for a small PO.
    // Preserve the legacy traceability scenario while proving NULL is not zero.
    await assert.rejects(
      () => purchaseOrders.submit(
        { auth: makerAuth },
        draft.id,
        poWorkflow.workflowCode,
      ),
      (error: unknown) =>
        error instanceof UnprocessableEntityException &&
        (error.getResponse() as { code?: string }).code ===
          'PO_QUOTE_COMMERCIAL_BASIS_UNKNOWN',
    );
    const rejectedDraft = await purchaseOrders.getOrder(makerAuth, draft.id);
    assert.equal(rejectedDraft.lifecycleState, 'DRAFT');
    await purchaseOrders.updateOrder(
      { auth: makerAuth },
      draft.id,
      {
        discountAmount: new Prisma.Decimal('0'),
        freightAmount: new Prisma.Decimal('0'),
        additionalChargeAmount: new Prisma.Decimal('0'),
        vatRatePercent: new Prisma.Decimal('0'),
      },
    );
    await purchaseOrders.submit(
      { auth: makerAuth },
      draft.id,
      poWorkflow.workflowCode,
    );
    const approved = await purchaseOrders.approve(
      { auth: checkerAuth },
      draft.id,
      'Approved initial PO.',
    );
    assert.equal(approved.lifecycleState, 'APPROVED');
    assert.equal(approved.revisionNo, 0);

    const procurementReport = await reporting.procurement(
      makerAuth,
      project.id,
    );
    const procurementLine = procurementReport.lines.find(
      (line) => line.id === prLine.id,
    );
    assert.ok(procurementLine);
    assert.equal(procurementLine.pr.prNumber, pr.prNumber);
    assert.equal(procurementLine.scheduleRisk, 'ON_TIME');
    assert.equal(
      procurementLine.requiredOnSite,
      requiredOnSite.toISOString().slice(0, 10),
    );
    assert.equal(
      procurementLine.expectedDelivery,
      expectedDelivery.toISOString().slice(0, 10),
    );
    assert.equal(
      procurementLine.rfqs.some(
        (row) =>
          row.rfqNumber === rfq.rfqNumber &&
          row.award?.id === award.id &&
          row.award.supplierQuotationId === quotation.id &&
          row.award.supplierQuotationLineId === quotationLine.id,
      ),
      true,
    );
    assert.equal(
      procurementLine.rfqs
        .flatMap((row) => row.quotations)
        .some(
          (quotation) =>
            quotation.id === quotation.id &&
            quotation.quotationDate ===
              quotation.quotationDate.slice(0, 10),
        ),
      true,
    );
    assert.equal(
      procurementLine.purchaseOrders.some(
        (row) =>
          row.poNumber === draft.poNumber &&
          row.lifecycleState === 'APPROVED',
      ),
      true,
    );
    assert.equal(
      JSON.stringify(procurementLine).includes('unitPrice'),
      false,
      'Operational procurement reporting must not leak quotation/PO commercial pricing.',
    );
    await assert.rejects(
      () => reporting.procurement(outsiderAuth, project.id),
      (error: unknown) => error instanceof ForbiddenException,
    );

    await assert.rejects(
      () =>
        purchaseOrders.updateLine(
          { auth: makerAuth },
          draft.lines[0]!.id,
          { unitPrice: new Prisma.Decimal('14') },
        ),
      (error: unknown) => error instanceof ConflictException,
    );

    assert.equal(approved.currencyCode, company.baseCurrencyCode);
    await assert.rejects(prisma.company.update({ where: { id: company.id }, data: { baseCurrencyCode: 'USD' } }));
    await new CostControlService(prisma, access).projectCostControl(makerAuth, project.id);
    const revision = await purchaseOrders.revise(
      { auth: makerAuth },
      draft.id,
      'Supplier delivery and price update.',
    );
    assert.equal(revision.currencyCode, company.baseCurrencyCode, 'A revision must retain the original denomination.');
    await prisma.company.update({ where: { id: company.id }, data: { baseCurrencyCode: 'THB' } });
    await new CostControlService(prisma, access).projectCostControl(makerAuth, project.id);
    assert.equal(revision.poNumber, draft.poNumber);
    assert.equal(revision.revisionNo, 1);
    assert.equal(revision.previousRevisionId, draft.id);
    assert.equal(revision.lifecycleState, 'DRAFT');

    const revisionDetail = await purchaseOrders.getOrder(
      makerAuth,
      revision.id,
    );
    assert.equal(revisionDetail.lines.length, 1);
    assert.equal(
      revisionDetail.lines[0]?.quotationAwardId,
      award.id,
    );
    assert.equal(
      revisionDetail.lines[0]?.unitPrice.toString(),
      '13',
    );

    // Revision carries the explicitly agreed commercial basis, not defaults.
    assert.equal(revisionDetail.discountAmount?.toString(), '0');
    assert.equal(revisionDetail.freightAmount?.toString(), '0');
    assert.equal(revisionDetail.additionalChargeAmount?.toString(), '0');
    assert.equal(revisionDetail.vatRatePercent?.toString(), '0');

    const revisedLine = await purchaseOrders.updateLine(
      { auth: makerAuth },
      revisionDetail.lines[0]!.id,
      {
        unitPrice: new Prisma.Decimal('13.75'),
        expectedDelivery: revisedExpectedDelivery,
      },
    );
    assert.equal(revisedLine.amount.toString(), '123.75');

    await purchaseOrders.submit(
      { auth: makerAuth },
      revision.id,
      poWorkflow.workflowCode,
    );
    await assert.rejects(
      ()=>purchaseOrders.decideXp({auth:{...fencedCheckerAuth,sessionId:randomUUID()}},revision.id,'APPROVE'),
      ForbiddenException,
    );
    const approvedRevision = await purchaseOrders.decideXp(
      {auth:fencedCheckerAuth},revision.id,'APPROVE','Approved revision.',
    );
    assert.equal(approvedRevision.lifecycleState, 'APPROVED');

    const history = await purchaseOrders.revisions(
      makerAuth,
      revision.id,
    );
    assert.equal(history.length, 2);
    assert.deepEqual(
      history.map((row) => row.revisionNo),
      [0, 1],
    );
    assert.equal(history[0]?.lifecycleState, 'APPROVED');
    assert.equal(history[1]?.lifecycleState, 'APPROVED');

    const originalAfterRevision = await purchaseOrders.getOrder(
      makerAuth,
      draft.id,
    );
    assert.equal(
      originalAfterRevision.lines[0]?.unitPrice.toString(),
      '13',
      'Earlier approved PO revision must remain immutable.',
    );

    await assert.rejects(
      () =>
        prisma.purchaseOrder.update({
          where: { id: draft.id },
          data: { remarks: 'Direct history rewrite' },
        }),
      'Approved Purchase Order header must be immutable.',
    );
    await assert.rejects(
      () =>
        prisma.purchaseOrderLine.update({
          where: { id: draft.lines[0]!.id },
          data: {
            expectedDelivery: revisedExpectedDelivery,
          },
        }),
      'Approved Purchase Order lines must be immutable.',
    );

    const warehouse = await prisma.warehouse.create({
      data: {
        companyId: company.id,
        warehouseCode: 'PO-RECEIPT-' + suffix,
        warehouseName: 'Receipt integration store',
        projectId: project.id,
        isSiteWarehouse: true,
      },
    });
    const transferWarehouse = await prisma.warehouse.create({
      data: {
        companyId: company.id,
        warehouseCode: 'PO-XFER-' + suffix,
        warehouseName: 'Transfer integration store',
        projectId: project.id,
        isSiteWarehouse: true,
      },
    });
    const sourceLine = revisionDetail.lines[0]!;
    const createReceipt = (qty: string) =>
      receipts.create({ auth: makerAuth }, {
        projectId: project.id, purchaseOrderId: revision.id,
        warehouseId: warehouse.id,
        lines: [{ purchaseOrderLineId: sourceLine.id, quantity: new Prisma.Decimal(qty) }],
      });
    const first = await createReceipt('3');
    await receipts.submit({ auth: makerAuth }, first.id, receiptWorkflow.workflowCode);
    await assert.rejects(
      () => receipts.approve({ auth: makerAuth }, first.id, 'maker-post'),
      (error: unknown) => error instanceof ForbiddenException,
    );
    const posted = await receipts.decideXp({auth:fencedCheckerAuth},first.id,'APPROVE','receipt-first');
    assert.equal(posted.stockTransactions.length, 1);
    assert.equal(posted.stockTransactions[0]?.quantity.toString(), '3');

    // V1.1-E2: exercise the actual PostgreSQL invoice source guard, not
    // FinanceService. Each transaction rolls back on purpose: no historical PO,
    // Goods Receipt, Company default or Invoice state survives the regression.
    const receiptSource = await prisma.goodsReceiptItem.findFirstOrThrow({
      where: { goodsReceiptId: first.id, purchaseOrderLineId: sourceLine.id },
      select: { id: true },
    });
    const invoiceSourceFixture = (currencyCode: string, caseKey: string) => ({
      companyId: company.id,
      projectId: project.id,
      supplierId: supplier.id,
      supplierInvoiceNumber: 'SI-SOURCE-' + suffix + '-' + caseKey,
      supplierReference: 'SI-SOURCE-' + suffix + '-' + caseKey,
      invoiceDate: today,
      currencyCode,
      createKey: randomUUID(),
      createPayloadHash: 'b'.repeat(64),
      createdByUserId: maker.id,
    });
    // New foreign invoice roots are denied before any source handoff. The
    // historical SGD PO/GR mismatch cases run against the genuine previous-
    // runtime sources in verifyThbUpgrade, never fabricated under this policy.
    await assert.rejects(prisma.supplierInvoice.create({ data: invoiceSourceFixture('SGD', 'DENIED') }), /SUPPLIER_INVOICE_BASE_CURRENCY_REQUIRED/);
    // Matching source currencies must still allow the same direct database
    // insert, including a GR-only link. Explicit rollback prevents test-data
    // pollution or changes to procurement/stock history.
    const rollbackCurrencySuccess = new Error('ROLLBACK_VALID_SOURCE_CURRENCY_REGRESSION');
    await assert.rejects(
      () => prisma.$transaction(async (tx) => {
        const invoice = await tx.supplierInvoice.create({
          data: invoiceSourceFixture('THB', 'MATCH'),
        });
        const linked = await tx.supplierInvoiceItem.create({
          data: {
            companyId: company.id,
            projectId: project.id,
            supplierInvoiceId: invoice.id,
            lineNo: 1,
            description: 'Currency-match database regression',
            amount: new Prisma.Decimal('1.00'),
            goodsReceiptItemId: receiptSource.id,
          },
        });
        assert.equal(linked.goodsReceiptItemId, receiptSource.id);
        throw rollbackCurrencySuccess;
      }),
      (error: unknown) => error === rollbackCurrencySuccess,
    );

    // XP-D01 positive legacy scope and actual database hold. This uses the
    // existing disposable PO/GR fixture; no historical source is converted.
    assert.equal((await prisma.purchaseOrder.findUniqueOrThrow({
      where: { id: revision.id }, select: { scopeKind: true },
    })).scopeKind, 'SINGLE_PROJECT');
    const [sourceHold] = await prisma.$queryRaw<Array<{
      po: boolean; gr: boolean; both: boolean; foreignProject: boolean;
      foreignCompany: boolean; mismatchedLine: boolean; noSource: boolean;
    }>>`
      SELECT
        public.xp_finance_legacy_source_allowed(${sourceLine.id}::uuid,NULL,${company.id}::uuid,${project.id}::uuid,${supplier.id}::uuid) AS po,
        public.xp_finance_legacy_source_allowed(NULL,${receiptSource.id}::uuid,${company.id}::uuid,${project.id}::uuid,${supplier.id}::uuid) AS gr,
        public.xp_finance_legacy_source_allowed(${sourceLine.id}::uuid,${receiptSource.id}::uuid,${company.id}::uuid,${project.id}::uuid,${supplier.id}::uuid) AS both,
        public.xp_finance_legacy_source_allowed(NULL,${receiptSource.id}::uuid,${company.id}::uuid,${randomUUID()}::uuid,${supplier.id}::uuid) AS "foreignProject",
        public.xp_finance_legacy_source_allowed(NULL,${receiptSource.id}::uuid,${randomUUID()}::uuid,${project.id}::uuid,${supplier.id}::uuid) AS "foreignCompany",
        public.xp_finance_legacy_source_allowed(${randomUUID()}::uuid,${receiptSource.id}::uuid,${company.id}::uuid,${project.id}::uuid,${supplier.id}::uuid) AS "mismatchedLine",
        public.xp_finance_legacy_source_allowed(NULL,NULL,${company.id}::uuid,${project.id}::uuid,${supplier.id}::uuid) AS "noSource"
    `;
    assert.deepEqual(sourceHold, {po:true,gr:true,both:true,foreignProject:false,foreignCompany:false,mismatchedLine:false,noSource:true});
    await assert.rejects(prisma.$transaction(async tx => {
      await tx.$executeRaw`UPDATE public.purchase_orders SET scope_kind='CONSOLIDATED' WHERE id=${revision.id}::uuid`;
      throw new Error('UNEXPECTED_SCOPE_CHANGE');
    }), /XP_PO_SCOPE_KIND_IMMUTABLE|xp_po_scope_kind_project_check/);
    assert.equal((await prisma.purchaseOrder.findUniqueOrThrow({
      where:{id:revision.id},select:{scopeKind:true},
    })).scopeKind,'SINGLE_PROJECT');

    await assert.rejects(
      ()=>receipts.decideXp({auth:{...fencedCheckerAuth,sessionId:randomUUID()}},first.id,'APPROVE','receipt-first'),
      ForbiddenException,
    );
    const retried = await receipts.decideXp({auth:fencedCheckerAuth},first.id,'APPROVE','receipt-first');
    assert.equal(retried.stockTransactions.length, 1);

    const postedBalance = await balances.balances(makerAuth, {
      projectId: project.id,
      warehouseId: warehouse.id,
      materialId: material.id,
    });
    assert.equal(postedBalance.length, 1);
    assert.equal(postedBalance[0]?.quantity, '3.0000');
    assert.equal(postedBalance[0]?.projectId, project.id);
    assert.equal(postedBalance[0]?.warehouseProjectId, project.id);
    assert.equal(postedBalance[0]?.isSiteWarehouse, true);
    assert.deepEqual(await balances.balances(outsiderAuth, {}), []);

    await assert.rejects(
      () => stockTransfers.create(
        { auth: makerAuth },
        {
          sourceWarehouseId: warehouse.id,
          destinationWarehouseId: warehouse.id,
          transferDate: today,
          lines: [{
            materialId: material.id,
            quantity: new Prisma.Decimal('1'),
            uomId: uom.id,
            sourceProjectId: project.id,
            destinationProjectId: project.id,
          }],
        },
      ),
      (error: unknown) =>
        error instanceof UnprocessableEntityException &&
        (error.getResponse() as { code?: string }).code ===
          'STOCK_TRANSFER_WAREHOUSES_SAME',
      'Stock Transfer must reject the same source and destination Warehouse.',
    );

    const transfer = await stockTransfers.create(
      { auth: makerAuth },
      {
        sourceWarehouseId: warehouse.id,
        destinationWarehouseId: transferWarehouse.id,
        transferDate: today,
        lines: [{
          materialId: material.id,
          quantity: new Prisma.Decimal('1'),
          uomId: uom.id,
          sourceProjectId: project.id,
          destinationProjectId: project.id,
        }],
      },
    );
    assert.match(transfer.transferNumber, /^ST\d{4}-\d{3}$/);
    await stockTransfers.submit(
      { auth: makerAuth },
      transfer.id,
      transferWorkflow.workflowCode,
    );
    await assert.rejects(
      () => stockTransfers.approve(
        { auth: makerAuth },
        transfer.id,
        'transfer-maker-post',
      ),
      (error: unknown) => error instanceof ForbiddenException,
      'Stock Transfer must preserve maker-checker.',
    );
    const postedTransfer = await stockTransfers.approve(
      { auth: checkerAuth },
      transfer.id,
      'transfer-post',
    );
    assert.deepEqual(
      postedTransfer.stockTransactions
        .map((row) => [row.movementType, row.quantity.toString()])
        .sort(),
      [
        ['STOCK_TRANSFER_IN', '1'],
        ['STOCK_TRANSFER_OUT', '-1'],
      ],
      'Posted Transfer must append one matched negative/positive ledger pair.',
    );
    const transferMovements = await inventoryReports.movementReport(makerAuth, {
      projectId: project.id,
      movementType: 'STOCK_TRANSFER_OUT',
      sourceType: 'STOCK_TRANSFER',
    });
    assert.ok(transferMovements.every((row) => row.sourceType === 'STOCK_TRANSFER'));
    const transferOut = transferMovements.find(
      (row) => row.sourceId === transfer.id,
    );
    assert.equal(transferOut?.sourceNumber, transfer.transferNumber);
    assert.equal(transferOut?.sourceType, 'STOCK_TRANSFER');
    assert.equal(transferOut?.quantity, '-1.0000');
    assert.equal(transferOut?.warehouseId, warehouse.id);
    const transferIn = (await inventoryReports.movementReport(makerAuth, {
      projectId: project.id,
      warehouseId: transferWarehouse.id,
      movementType: 'STOCK_TRANSFER_IN',
    })).find((row) => row.sourceId === transfer.id);
    assert.equal(transferIn?.quantity, '1.0000');
    assert.equal(transferIn?.sourceNumber, transfer.transferNumber);
    assert.deepEqual(
      await inventoryReports.movementReport(outsiderAuth, {}),
      [],
      'Inventory movement reports must hide unassigned Project transactions.',
    );
    await assert.rejects(
      () => inventoryReports.movementReport(outsiderAuth, { projectId: project.id }),
      (error: unknown) => error instanceof ForbiddenException,
      'An explicit unauthorized Project filter must be denied.',
    );
    assert.equal(
      (await inventoryReports.balanceReport(makerAuth, {
        projectId: project.id,
        warehouseId: transferWarehouse.id,
        materialId: material.id,
      }))[0]?.quantity,
      '1.0000',
      'Inventory balance report must derive the posted Transfer destination effect.',
    );

    const retriedTransfer = await stockTransfers.approve(
      { auth: checkerAuth },
      transfer.id,
      'transfer-post',
    );
    assert.equal(
      retriedTransfer.stockTransactions.length,
      2,
      'Transfer posting retry must not duplicate physical effects.',
    );
    assert.equal(
      (await balances.balances(makerAuth, {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
      }))[0]?.quantity,
      '2.0000',
    );
    assert.equal(
      (await balances.balances(makerAuth, {
        projectId: project.id,
        warehouseId: transferWarehouse.id,
        materialId: material.id,
      }))[0]?.quantity,
      '1.0000',
    );
    const reversedTransfer = await stockTransfers.reverse(
      { auth: makerAuth },
      transfer.id,
      'transfer-reverse',
      'Restore stock after Transfer lifecycle regression',
    );
    assert.equal(
      reversedTransfer.stockTransactions.length,
      4,
      'Transfer reversal must append exact opposite effects without rewriting originals.',
    );
    assert.equal(
      reversedTransfer.stockTransactions.reduce(
        (sum, row) => sum.plus(row.quantity),
        new Prisma.Decimal(0),
      ).toString(),
      '0',
    );
    assert.equal(
      (await balances.balances(makerAuth, {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
      }))[0]?.quantity,
      '3.0000',
    );

    const competingTransfers = [];
    for (const label of ['A', 'B']) {
        const draft = await stockTransfers.create(
          { auth: makerAuth },
          {
            sourceWarehouseId: warehouse.id,
            destinationWarehouseId: transferWarehouse.id,
            transferDate: today,
            lines: [{
              materialId: material.id,
              quantity: new Prisma.Decimal('2'),
              uomId: uom.id,
              sourceProjectId: project.id,
              destinationProjectId: project.id,
            }],
          },
        );
        await stockTransfers.submit(
          { auth: makerAuth },
          draft.id,
          transferWorkflow.workflowCode,
        );
        competingTransfers.push({ draft, label });
    }
    const competingPosts = await Promise.allSettled(
      competingTransfers.map(({ draft, label }) =>
        stockTransfers.approve(
          { auth: checkerAuth },
          draft.id,
          'competing-transfer-' + label,
        ),
      ),
    );
    assert.equal(
      competingPosts.filter((result) => result.status === 'fulfilled').length,
      1,
      'Concurrent Transfers must not both consume the same final source stock.',
    );
    const winningTransfer = competingTransfers[
      competingPosts[0]?.status === 'fulfilled' ? 0 : 1
    ]!.draft;
    assert.equal(
      await prisma.stockTransaction.count({
        where: {
          stockTransferId: {
            in: competingTransfers.map(({ draft }) => draft.id),
          },
          movementType: 'STOCK_TRANSFER_OUT',
        },
      }),
      1,
      'Only the winning Transfer may append a source-negative ledger effect.',
    );
    await stockTransfers.reverse(
      { auth: makerAuth },
      winningTransfer.id,
      'competing-transfer-cleanup',
      'Restore stock after concurrent Transfer regression',
    );
    assert.equal(
      (await balances.balances(makerAuth, {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
      }))[0]?.quantity,
      '3.0000',
      'Concurrent Transfer cleanup must restore the original source balance.',
    );

    const seedDestination = await stockTransfers.create(
      { auth: makerAuth },
      {
        sourceWarehouseId: warehouse.id,
        destinationWarehouseId: transferWarehouse.id,
        transferDate: today,
        lines: [{
          materialId: material.id,
          quantity: new Prisma.Decimal('1'),
          uomId: uom.id,
          sourceProjectId: project.id,
          destinationProjectId: project.id,
        }],
      },
    );
    await stockTransfers.submit(
      { auth: makerAuth },
      seedDestination.id,
      transferWorkflow.workflowCode,
    );
    await stockTransfers.approve(
      { auth: checkerAuth },
      seedDestination.id,
      'opposite-direction-seed',
    );
    const consumedDestination = await materialIssues.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: transferWarehouse.id,
        issueDate: today,
        lines: [{
          materialId: material.id,
          quantity: new Prisma.Decimal('1'),
          uomId: uom.id,
          wbsId: wbs.id,
          costCodeId: costCode.id,
        }],
      },
    );
    await materialIssues.submit(
      { auth: makerAuth },
      consumedDestination.id,
      issueWorkflow.workflowCode,
    );
    await materialIssues.approve(
      { auth: checkerAuth },
      consumedDestination.id,
      'consume-transfer-destination',
    );
    await assert.rejects(
      () => stockTransfers.reverse(
        { auth: makerAuth },
        seedDestination.id,
        'transfer-destination-consumed',
        'Cannot reverse a Transfer after its destination stock is issued',
      ),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code?: string }).code ===
          'STOCK_TRANSFER_REVERSAL_INSUFFICIENT_AVAILABLE',
      'Transfer reversal must not consume stock already issued from the destination.',
    );
    await materialIssues.reverse(
      { auth: makerAuth },
      consumedDestination.id,
      'restore-transfer-destination',
      'Restore destination stock for opposing Transfer regression',
    );

    const opposingTransfers = [];
    for (const [label, source, destination] of [
      ['forward', warehouse.id, transferWarehouse.id],
      ['backward', transferWarehouse.id, warehouse.id],
    ] as const) {
      const draft = await stockTransfers.create(
        { auth: makerAuth },
        {
          sourceWarehouseId: source,
          destinationWarehouseId: destination,
          transferDate: today,
          lines: [{
            materialId: material.id,
            quantity: new Prisma.Decimal('1'),
            uomId: uom.id,
            sourceProjectId: project.id,
            destinationProjectId: project.id,
          }],
        },
      );
      await stockTransfers.submit(
        { auth: makerAuth },
        draft.id,
        transferWorkflow.workflowCode,
      );
      opposingTransfers.push({ draft, label });
    }
    const opposingPosts = await Promise.allSettled(
      opposingTransfers.map(({ draft, label }) =>
        stockTransfers.approve(
          { auth: checkerAuth },
          draft.id,
          'opposite-direction-' + label,
        ),
      ),
    );
    assert.ok(
      opposingPosts.some((result) => result.status === 'fulfilled'),
      'Opposite-direction Transfers must allow progress under deterministic Warehouse locking.',
    );
    for (const result of opposingPosts) {
      if (result.status === 'rejected') {
        const message = result.reason instanceof Error
          ? result.reason.message
          : String(result.reason);
        assert.doesNotMatch(
          message,
          /deadlock detected|40P01/i,
          'Opposite-direction Transfers must not deadlock on Warehouse locks.',
        );
      }
    }
    for (const { draft } of opposingTransfers) {
      const postedOpposing = await stockTransfers.get(makerAuth, draft.id);
      if (postedOpposing.postedAt) {
        await stockTransfers.reverse(
          { auth: makerAuth },
          draft.id,
          'opposite-direction-cleanup-' + draft.id,
          'Restore opposing Transfer regression stock',
        );
      }
    }
    await stockTransfers.reverse(
      { auth: makerAuth },
      seedDestination.id,
      'opposite-direction-seed-cleanup',
      'Restore seeded destination stock',
    );
    assert.equal(
      (await balances.balances(makerAuth, {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
      }))[0]?.quantity,
      '3.0000',
      'Opposite-direction cleanup must restore source stock.',
    );

    const transferProtectedReservation = await reservations.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
        uomId: uom.id,
        quantity: new Prisma.Decimal('3'),
      },
    );
    await reservations.activate(
      { auth: makerAuth },
      transferProtectedReservation.id,
    );
    const blockedTransfer = await stockTransfers.create(
      { auth: makerAuth },
      {
        sourceWarehouseId: warehouse.id,
        destinationWarehouseId: transferWarehouse.id,
        transferDate: today,
        lines: [{
          materialId: material.id,
          quantity: new Prisma.Decimal('1'),
          uomId: uom.id,
          sourceProjectId: project.id,
          destinationProjectId: project.id,
        }],
      },
    );
    await stockTransfers.submit(
      { auth: makerAuth },
      blockedTransfer.id,
      transferWorkflow.workflowCode,
    );
    await assert.rejects(
      () => stockTransfers.approve(
        { auth: checkerAuth },
        blockedTransfer.id,
        'transfer-reserved-post',
      ),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code?: string }).code ===
          'STOCK_TRANSFER_INSUFFICIENT_AVAILABLE',
      'Stock Transfer must not consume quantity held by an Active Reservation.',
    );
    assert.equal(
      (await stockTransfers.get(makerAuth, blockedTransfer.id))
        .approvalInstance?.approvalState,
      'SUBMITTED',
      'Failed Transfer posting must roll back final approval.',
    );
    await stockTransfers.reject(
      { auth: checkerAuth },
      blockedTransfer.id,
      'Release failed Transfer workflow',
    );
    await reservations.release(
      { auth: makerAuth },
      transferProtectedReservation.id,
      'Release Transfer reservation-protection regression',
    );

    const staleWbs = await prisma.wbsElement.create({
      data: {
        projectId: project.id,
        wbsCode: 'STALE-' + suffix,
        wbsName: 'Reservation activation stale context',
      },
    });
    const staleReservation = await reservations.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
        uomId: uom.id,
        wbsId: staleWbs.id,
        quantity: new Prisma.Decimal('1'),
      },
    );
    await prisma.wbsElement.update({
      where: { id: staleWbs.id },
      data: { isActive: false },
    });
    await assert.rejects(
      () => reservations.activate({ auth: makerAuth }, staleReservation.id),
      (error: unknown) =>
        error instanceof UnprocessableEntityException &&
        (error.getResponse() as { code?: string }).code === 'RESERVATION_WBS_INVALID',
      'Reservation activation must revalidate that its WBS context is still active.',
    );
    assert.equal(
      (await reservations.get(makerAuth, staleReservation.id)).status,
      'DRAFT',
      'Failed Reservation activation must leave the Draft unchanged.',
    );

    const staleIssueWbs = await prisma.wbsElement.create({
      data: {
        projectId: project.id,
        wbsCode: 'ISSUE-STALE-' + suffix,
        wbsName: 'Issue final approval stale context',
      },
    });
    const staleIssue = await materialIssues.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        issueDate: today,
        issuedToEmployeeId: makerEmployee.id,
        lines: [{
          materialId: material.id,
          quantity: new Prisma.Decimal('1'),
          uomId: uom.id,
          wbsId: staleIssueWbs.id,
          costCodeId: costCode.id,
        }],
      },
    );
    await materialIssues.submit(
      { auth: makerAuth },
      staleIssue.id,
      issueWorkflow.workflowCode,
    );
    await prisma.wbsElement.update({
      where: { id: staleIssueWbs.id },
      data: { isActive: false },
    });
    await assert.rejects(
      () => materialIssues.approve(
        { auth: checkerAuth },
        staleIssue.id,
        'stale-issue-post',
      ),
      (error: unknown) =>
        error instanceof UnprocessableEntityException &&
        (error.getResponse() as { code?: string }).code === 'MATERIAL_ISSUE_WBS_INVALID',
      'Final Issue posting must revalidate line dimensions after submission.',
    );
    const staleIssueAfterFailure = await materialIssues.get(
      makerAuth,
      staleIssue.id,
    );
    assert.equal(
      staleIssueAfterFailure.postedAt,
      null,
      'Failed final Issue validation must not post stock.',
    );
    assert.equal(
      staleIssueAfterFailure.approvalInstance?.approvalState,
      'SUBMITTED',
      'Failed final Issue validation must roll back final approval state.',
    );
    assert.equal(
      await prisma.stockTransaction.count({
        where: { materialIssueId: staleIssue.id },
      }),
      0,
      'Failed final Issue validation must not append ledger effects.',
    );

    const rejectIssue = await materialIssues.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        issueDate: today,
        lines: [{
          materialId: material.id,
          quantity: new Prisma.Decimal('1'),
          uomId: uom.id,
          wbsId: wbs.id,
          costCodeId: costCode.id,
        }],
      },
    );
    await materialIssues.submit(
      { auth: makerAuth },
      rejectIssue.id,
      issueWorkflow.workflowCode,
    );
    const originalAuditRecord = audit.record;
    audit.record = async (input, client) => {
      if (
        input.entityType === 'MATERIAL_ISSUE' &&
        input.entityId === rejectIssue.id &&
        input.action === 'REJECT'
      ) {
        throw new Error('Injected audit failure');
      }
      return originalAuditRecord.call(audit, input, client);
    };
    try {
      await assert.rejects(
        () => materialIssues.reject(
          { auth: checkerAuth },
          rejectIssue.id,
          'Reject must roll back with failed audit',
        ),
        /Injected audit failure/,
      );
    } finally {
      audit.record = originalAuditRecord;
    }
    const rejectIssueAfterFailure = await materialIssues.get(
      makerAuth,
      rejectIssue.id,
    );
    assert.equal(
      rejectIssueAfterFailure.approvalInstance?.approvalState,
      'SUBMITTED',
      'Issue rejection must roll back if its audit record cannot commit.',
    );
    assert.equal(
      await prisma.approvalAction.count({
        where: {
          approvalInstanceId: rejectIssueAfterFailure.approvalInstanceId!,
          action: 'REJECT',
        },
      }),
      0,
      'Rolled-back Issue rejection must not retain an Approval Action.',
    );

    const competingReservationA = await reservations.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
        uomId: uom.id,
        wbsId: wbs.id,
        quantity: new Prisma.Decimal('2'),
      },
    );
    const competingReservationB = await reservations.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
        uomId: uom.id,
        wbsId: wbs.id,
        quantity: new Prisma.Decimal('2'),
      },
    );
    const competingActivations = await Promise.allSettled([
      reservations.activate({ auth: makerAuth }, competingReservationA.id),
      reservations.activate({ auth: makerAuth }, competingReservationB.id),
    ]);
    assert.equal(
      competingActivations.filter((result) => result.status === 'fulfilled').length,
      1,
      'Concurrent Reservations must not double-reserve the final available quantity.',
    );
    const activeCompeting =
      competingActivations[0]?.status === 'fulfilled'
        ? competingReservationA
        : competingReservationB;
    await reservations.release(
      { auth: makerAuth },
      activeCompeting.id,
      'Release concurrency test reservation',
    );

    const replacementReservation = await reservations.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
        uomId: uom.id,
        wbsId: wbs.id,
        quantity: new Prisma.Decimal('1'),
      },
    );
    await reservations.activate({ auth: makerAuth }, replacementReservation.id);
    const rejectedReservedIssue = await materialIssues.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        issueDate: today,
        lines: [{
          materialId: material.id,
          quantity: new Prisma.Decimal('1'),
          uomId: uom.id,
          reservationId: replacementReservation.id,
          wbsId: wbs.id,
          costCodeId: costCode.id,
        }],
      },
    );
    await materialIssues.submit(
      { auth: makerAuth },
      rejectedReservedIssue.id,
      issueWorkflow.workflowCode,
    );
    await materialIssues.reject(
      { auth: checkerAuth },
      rejectedReservedIssue.id,
      'Reject first reservation-linked Issue',
    );
    const replacementIssue = await materialIssues.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        issueDate: today,
        lines: [{
          materialId: material.id,
          quantity: new Prisma.Decimal('1'),
          uomId: uom.id,
          reservationId: replacementReservation.id,
          wbsId: wbs.id,
          costCodeId: costCode.id,
        }],
      },
    );
    await materialIssues.submit(
      { auth: makerAuth },
      replacementIssue.id,
      issueWorkflow.workflowCode,
    );
    await materialIssues.approve(
      { auth: checkerAuth },
      replacementIssue.id,
      'replacement-reserved-issue-post',
    );
    assert.equal(
      (await reservations.get(makerAuth, replacementReservation.id)).status,
      'FULFILLED',
      'A rejected Issue must not permanently block a replacement Issue from fulfilling the Active Reservation.',
    );
    await materialIssues.reverse(
      { auth: makerAuth },
      replacementIssue.id,
      'replacement-reserved-issue-reverse',
      'Restore replacement reservation regression stock',
    );

    const reservation = await reservations.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
        uomId: uom.id,
        wbsId: wbs.id,
        quantity: new Prisma.Decimal('2'),
      },
    );
    const activeReservation = await reservations.activate(
      { auth: makerAuth },
      reservation.id,
    );
    assert.equal(activeReservation.status, 'ACTIVE');
    const reservedAvailability = await reservations.availability(makerAuth, {
      projectId: project.id,
      warehouseId: warehouse.id,
      materialId: material.id,
      uomId: uom.id,
    });
    assert.equal(reservedAvailability.onHand, '3.0000');
    assert.equal(reservedAvailability.reserved, '2.0000');
    assert.equal(reservedAvailability.available, '1.0000');
    await assert.rejects(
      () => receipts.reverse(
        { auth: makerAuth },
        first.id,
        'receipt-reverse-while-reserved',
        'Must not consume Active Reservation stock',
      ),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code?: string }).code ===
          'RECEIPT_REVERSAL_INSUFFICIENT_AVAILABLE',
      'Goods Receipt reversal must not consume stock protected by an Active Reservation.',
    );

    const issue = await materialIssues.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        issueDate: today,
        issuedToEmployeeId: makerEmployee.id,
        lines: [{
          materialId: material.id,
          quantity: new Prisma.Decimal('2'),
          uomId: uom.id,
          reservationId: reservation.id,
          wbsId: wbs.id,
          costCodeId: costCode.id,
        }],
      },
    );
    await materialIssues.submit(
      { auth: makerAuth },
      issue.id,
      issueWorkflow.workflowCode,
    );
    await assert.rejects(
      () => materialIssues.approve(
        { auth: makerAuth },
        issue.id,
        'issue-maker-post',
      ),
      (error: unknown) => error instanceof ForbiddenException,
      'Material Issue must preserve maker-checker.',
    );
    const postedIssue = await materialIssues.approve(
      { auth: checkerAuth },
      issue.id,
      'issue-post',
    );
    assert.equal(postedIssue.stockTransactions.length, 1);
    assert.equal(postedIssue.stockTransactions[0]?.movementType, 'MATERIAL_ISSUE');
    assert.equal(postedIssue.stockTransactions[0]?.quantity.toString(), '-2');
    await assert.rejects(
      () => prisma.materialIssue.update({
        where: { id: postedIssue.id },
        data: { postKey: 'tampered-issue-post-key' },
      }),
      'Posted Material Issue posting identity must be immutable in PostgreSQL.',
    );
    assert.equal(
      (await reservations.get(makerAuth, reservation.id)).status,
      'FULFILLED',
      'Linked Reservation must be fulfilled atomically with Issue posting.',
    );
    assert.equal(
      (await balances.balances(makerAuth, {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
      }))[0]?.quantity,
      '1.0000',
    );
    await assert.rejects(
      () => receipts.reverse(
        { auth: makerAuth },
        first.id,
        'receipt-reverse-after-issue',
        'Must not reverse consumed receipt stock',
      ),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code?: string }).code ===
          'RECEIPT_REVERSAL_INSUFFICIENT_AVAILABLE',
      'Goods Receipt reversal must not create negative stock after downstream Issue consumption.',
    );

    const rejectReturn = await materialReturns.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        returnDate: today,
        lines: [{
          materialIssueItemId: postedIssue.items[0]!.id,
          quantity: new Prisma.Decimal('1'),
        }],
      },
    );
    await materialReturns.submit(
      { auth: makerAuth },
      rejectReturn.id,
      returnWorkflow.workflowCode,
    );
    const originalReturnAuditRecord = audit.record;
    audit.record = async (input, client) => {
      if (
        input.entityType === 'MATERIAL_RETURN' &&
        input.entityId === rejectReturn.id &&
        input.action === 'REJECT'
      ) {
        throw new Error('Injected return audit failure');
      }
      return originalReturnAuditRecord.call(audit, input, client);
    };
    try {
      await assert.rejects(
        () => materialReturns.reject(
          { auth: checkerAuth },
          rejectReturn.id,
          'Return reject must roll back with failed audit',
        ),
        /Injected return audit failure/,
      );
    } finally {
      audit.record = originalReturnAuditRecord;
    }
    const rejectReturnAfterFailure = await materialReturns.get(
      makerAuth,
      rejectReturn.id,
    );
    assert.equal(
      rejectReturnAfterFailure.approvalInstance?.approvalState,
      'SUBMITTED',
      'Return rejection must roll back if its audit record cannot commit.',
    );
    assert.equal(
      await prisma.approvalAction.count({
        where: {
          approvalInstanceId: rejectReturnAfterFailure.approvalInstanceId!,
          action: 'REJECT',
        },
      }),
      0,
      'Rolled-back Return rejection must not retain an Approval Action.',
    );

    const materialReturn = await materialReturns.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        returnDate: today,
        lines: [{
          materialIssueItemId: postedIssue.items[0]!.id,
          quantity: new Prisma.Decimal('1'),
        }],
      },
    );
    await materialReturns.submit(
      { auth: makerAuth },
      materialReturn.id,
      returnWorkflow.workflowCode,
    );
    const postedReturn = await materialReturns.approve(
      { auth: checkerAuth },
      materialReturn.id,
      'return-post',
    );
    assert.equal(postedReturn.stockTransactions.length, 1);
    assert.equal(postedReturn.stockTransactions[0]?.movementType, 'MATERIAL_RETURN');
    assert.equal(postedReturn.stockTransactions[0]?.quantity.toString(), '1');
    assert.equal(
      postedReturn.stockTransactions[0]?.wbsId,
      wbs.id,
      'Return ledger must preserve the source Issue WBS attribution.',
    );
    assert.equal(
      postedReturn.stockTransactions[0]?.costCodeId,
      costCode.id,
      'Return ledger must preserve the source Issue Cost Code attribution.',
    );
    await assert.rejects(
      () => prisma.materialReturn.update({
        where: { id: postedReturn.id },
        data: { postKey: 'tampered-return-post-key' },
      }),
      'Posted Material Return posting identity must be immutable in PostgreSQL.',
    );

    await assert.rejects(
      () => materialIssues.reverse(
        { auth: makerAuth },
        issue.id,
        'issue-reverse-too-early',
        'Must reverse Return first',
      ),
      (error: unknown) => error instanceof ConflictException,
      'Issue reversal must be blocked while a non-reversed Return remains.',
    );
    await assert.rejects(
      () => materialReturns.create(
        { auth: makerAuth },
        {
          projectId: project.id,
          warehouseId: warehouse.id,
          returnDate: today,
          lines: [{
            materialIssueItemId: postedIssue.items[0]!.id,
            quantity: new Prisma.Decimal('2'),
          }],
        },
      ),
      (error: unknown) => error instanceof UnprocessableEntityException,
      'Cumulative Return quantity must not exceed the issued quantity.',
    );

    const reversedReturn = await materialReturns.reverse(
      { auth: makerAuth },
      materialReturn.id,
      'return-reverse',
      'Reverse Stage D integration return',
    );
    assert.equal(
      reversedReturn.stockTransactions.reduce(
        (sum, row) => sum.plus(row.quantity),
        new Prisma.Decimal(0),
      ).toString(),
      '0',
    );
    const raceIssue = await materialIssues.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        issueDate: today,
        lines: [{
          materialId: material.id,
          quantity: new Prisma.Decimal('1'),
          uomId: uom.id,
          wbsId: wbs.id,
          costCodeId: costCode.id,
        }],
      },
    );
    await materialIssues.submit(
      { auth: makerAuth },
      raceIssue.id,
      issueWorkflow.workflowCode,
    );
    const postedRaceIssue = await materialIssues.approve(
      { auth: checkerAuth },
      raceIssue.id,
      'race-issue-post',
    );
    const raceReturn = await materialReturns.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        returnDate: today,
        lines: [{
          materialIssueItemId: postedRaceIssue.items[0]!.id,
          quantity: new Prisma.Decimal('1'),
        }],
      },
    );
    await materialReturns.submit(
      { auth: makerAuth },
      raceReturn.id,
      returnWorkflow.workflowCode,
    );
    const returnVsIssueReversal = await Promise.allSettled([
      materialReturns.approve(
        { auth: checkerAuth },
        raceReturn.id,
        'race-return-post',
      ),
      materialIssues.reverse(
        { auth: makerAuth },
        raceIssue.id,
        'race-issue-reverse',
        'Race Return posting against Issue reversal',
      ),
    ]);
    assert.equal(
      returnVsIssueReversal.filter((result) => result.status === 'fulfilled').length,
      1,
      'Concurrent Return posting and source Issue reversal must serialize so only one succeeds.',
    );
    const returnVsIssueReversalFailure = returnVsIssueReversal.find(
      (result) => result.status === 'rejected',
    );
    assert.ok(
      returnVsIssueReversalFailure?.status === 'rejected',
      'Concurrent Return posting and source Issue reversal must produce one losing transaction.',
    );
    const returnVsIssueReversalReason = returnVsIssueReversalFailure.reason;
    const returnVsIssueReversalMessage =
      returnVsIssueReversalReason instanceof Error
        ? returnVsIssueReversalReason.message
        : String(returnVsIssueReversalReason);
    assert.doesNotMatch(
      returnVsIssueReversalMessage,
      /deadlock detected|40P01/i,
      'The losing Return/Issue reversal race must not surface a PostgreSQL advisory-lock deadlock.',
    );
    const raceReturnState = await materialReturns.get(makerAuth, raceReturn.id);
    const raceIssueState = await materialIssues.get(makerAuth, raceIssue.id);
    if (raceReturnState.postedAt && !raceReturnState.reversedAt) {
      await materialReturns.reverse(
        { auth: makerAuth },
        raceReturn.id,
        'race-return-reverse',
        'Clean up concurrency regression Return',
      );
    }
    if (!raceIssueState.reversedAt) {
      await materialIssues.reverse(
        { auth: makerAuth },
        raceIssue.id,
        'race-issue-reverse-cleanup',
        'Clean up concurrency regression Issue',
      );
    }
    assert.equal(
      (await balances.balances(makerAuth, {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
      }))[0]?.quantity,
      '1.0000',
      'Concurrency regression cleanup must restore the balance held before the race.',
    );

    const reversedIssue = await materialIssues.reverse(
      { auth: makerAuth },
      issue.id,
      'issue-reverse',
      'Reverse Stage D integration issue',
    );
    assert.equal(
      reversedIssue.stockTransactions.reduce(
        (sum, row) => sum.plus(row.quantity),
        new Prisma.Decimal(0),
      ).toString(),
      '0',
    );
    assert.equal(
      (await reservations.get(makerAuth, reservation.id)).status,
      'FULFILLED',
      'Issue reversal preserves historical Reservation fulfillment.',
    );
    assert.equal(
      (await balances.balances(makerAuth, {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
      }))[0]?.quantity,
      '3.0000',
      'Return and Issue reversals must restore the original receipt balance exactly.',
    );

    const aggregateIssue = await materialIssues.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        issueDate: today,
        lines: [
          {
            materialId: material.id,
            quantity: new Prisma.Decimal('1'),
            uomId: uom.id,
            wbsId: wbs.id,
            costCodeId: costCode.id,
          },
          {
            materialId: material.id,
            quantity: new Prisma.Decimal('1'),
            uomId: uom.id,
            wbsId: wbs.id,
            costCodeId: costCode.id,
          },
        ],
      },
    );
    await materialIssues.submit(
      { auth: makerAuth },
      aggregateIssue.id,
      issueWorkflow.workflowCode,
    );
    const postedAggregateIssue = await materialIssues.approve(
      { auth: checkerAuth },
      aggregateIssue.id,
      'aggregate-issue-post',
    );
    const aggregateReturn = await materialReturns.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        returnDate: today,
        lines: postedAggregateIssue.items.map((item) => ({
          materialIssueItemId: item.id,
          quantity: new Prisma.Decimal('1'),
        })),
      },
    );
    await materialReturns.submit(
      { auth: makerAuth },
      aggregateReturn.id,
      returnWorkflow.workflowCode,
    );
    await materialReturns.approve(
      { auth: checkerAuth },
      aggregateReturn.id,
      'aggregate-return-post',
    );
    const drainIssue = await materialIssues.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        issueDate: today,
        lines: [{
          materialId: material.id,
          quantity: new Prisma.Decimal('1.5'),
          uomId: uom.id,
          wbsId: wbs.id,
          costCodeId: costCode.id,
        }],
      },
    );
    await materialIssues.submit(
      { auth: makerAuth },
      drainIssue.id,
      issueWorkflow.workflowCode,
    );
    await materialIssues.approve(
      { auth: checkerAuth },
      drainIssue.id,
      'aggregate-drain-post',
    );
    await assert.rejects(
      () => materialReturns.reverse(
        { auth: makerAuth },
        aggregateReturn.id,
        'aggregate-return-blocked-reverse',
        'Aggregate reversal must not create negative stock',
      ),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code?: string }).code ===
          'MATERIAL_RETURN_REVERSAL_INSUFFICIENT_AVAILABLE',
      'Return reversal must compare the aggregate same-dimension quantity with availability.',
    );
    await materialIssues.reverse(
      { auth: makerAuth },
      drainIssue.id,
      'aggregate-drain-reverse',
      'Restore stock for aggregate Return reversal',
    );
    await materialReturns.reverse(
      { auth: makerAuth },
      aggregateReturn.id,
      'aggregate-return-reverse',
      'Reverse after sufficient aggregate stock is restored',
    );
    await materialIssues.reverse(
      { auth: makerAuth },
      aggregateIssue.id,
      'aggregate-issue-reverse',
      'Restore aggregate reversal regression fixture',
    );
    assert.equal(
      (await balances.balances(makerAuth, {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
      }))[0]?.quantity,
      '3.0000',
      'Aggregate Return reversal regression cleanup must restore stock exactly.',
    );

    const archiveIssue = await materialIssues.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        issueDate: today,
        lines: [{
          materialId: material.id,
          quantity: new Prisma.Decimal('3'),
          uomId: uom.id,
          wbsId: wbs.id,
          costCodeId: costCode.id,
        }],
      },
    );
    await materialIssues.submit(
      { auth: makerAuth },
      archiveIssue.id,
      issueWorkflow.workflowCode,
    );
    const postedArchiveIssue = await materialIssues.approve(
      { auth: checkerAuth },
      archiveIssue.id,
      'archive-issue-post',
    );
    await inventory.archiveWarehouse({ auth: makerAuth }, warehouse.id);
    await assert.rejects(
      () => materialIssues.reverse(
        { auth: makerAuth },
        archiveIssue.id,
        'archive-issue-reverse-blocked',
        'Inactive Warehouse must block stock restoration',
      ),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { code?: string }).code ===
          'MATERIAL_ISSUE_REVERSAL_WAREHOUSE_INACTIVE',
      'Issue reversal must not restore positive stock into an archived Warehouse.',
    );
    await inventory.reactivateWarehouse({ auth: makerAuth }, warehouse.id);

    const archiveReturn = await materialReturns.create(
      { auth: makerAuth },
      {
        projectId: project.id,
        warehouseId: warehouse.id,
        returnDate: today,
        lines: [{
          materialIssueItemId: postedArchiveIssue.items[0]!.id,
          quantity: new Prisma.Decimal('1'),
        }],
      },
    );
    await materialReturns.submit(
      { auth: makerAuth },
      archiveReturn.id,
      returnWorkflow.workflowCode,
    );
    const returnVsArchive = await Promise.allSettled([
      materialReturns.approve(
        { auth: checkerAuth },
        archiveReturn.id,
        'archive-race-return-post',
      ),
      inventory.archiveWarehouse({ auth: makerAuth }, warehouse.id),
    ]);
    assert.ok(
      returnVsArchive.filter((result) => result.status === 'fulfilled').length <= 1,
      'Return posting and Warehouse archival must serialize so they cannot both commit.',
    );
    const warehouseAfterRace = await prisma.warehouse.findUniqueOrThrow({
      where: { id: warehouse.id },
      select: { isActive: true },
    });
    const archiveReturnAfterRace = await materialReturns.get(
      makerAuth,
      archiveReturn.id,
    );
    assert.ok(
      warehouseAfterRace.isActive || !archiveReturnAfterRace.postedAt,
      'A posted Return must never leave positive stock in an archived Warehouse.',
    );
    if (archiveReturnAfterRace.postedAt && !archiveReturnAfterRace.reversedAt) {
      await materialReturns.reverse(
        { auth: makerAuth },
        archiveReturn.id,
        'archive-race-return-reverse',
        'Clean up Return versus Warehouse archival regression',
      );
    }
    if (!warehouseAfterRace.isActive) {
      await inventory.reactivateWarehouse({ auth: makerAuth }, warehouse.id);
    }
    await materialIssues.reverse(
      { auth: makerAuth },
      archiveIssue.id,
      'archive-issue-reverse-cleanup',
      'Restore stock after Warehouse archival regressions',
    );
    assert.equal(
      (await balances.balances(makerAuth, {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
      }))[0]?.quantity,
      '3.0000',
      'Warehouse archival regression cleanup must restore the original stock.',
    );

    await assert.rejects(
      () => receipts.get(outsiderAuth, first.id),
      (error: unknown) => error instanceof ForbiddenException,
    );
    await assert.rejects(
      () => prisma.stockTransaction.update({
        where: { id: posted.stockTransactions[0]!.id },
        data: { quantity: new Prisma.Decimal('8') },
      }),
      'Posted Stock Transaction must be immutable in PostgreSQL.',
    );
    await assert.rejects(
      () => prisma.warehouse.update({ where: { id: warehouse.id }, data: { projectId: null } }),
      'Warehouse with stock history cannot change Project.',
    );
    await assert.rejects(
      () => prisma.warehouse.update({ where: { id: warehouse.id }, data: { isActive: false } }),
      'Warehouse with positive on-hand stock cannot be archived.',
    );
    await assert.rejects(
      () => purchaseOrders.cancel({ auth: makerAuth }, revision.id, 'Cannot cancel with stock'),
      (error: unknown) => error instanceof ConflictException,
    );

    const afterReceiptRevision = await purchaseOrders.revise(
      { auth: makerAuth }, revision.id, 'Try to reduce delivered quantity',
    );
    const afterReceiptDetail = await purchaseOrders.getOrder(makerAuth, afterReceiptRevision.id);
    await assert.rejects(
      () => purchaseOrders.updateLine(
        { auth: makerAuth }, afterReceiptDetail.lines[0]!.id,
        { quantity: new Prisma.Decimal('2') },
      ),
      (error: unknown) => error instanceof ConflictException,
    );
    await assert.rejects(
      () => purchaseOrders.deleteLine({ auth: makerAuth }, afterReceiptDetail.lines[0]!.id),
      (error: unknown) => error instanceof ConflictException,
    );

    const second = await createReceipt('6');
    const third = await createReceipt('6');
    await receipts.submit({ auth: makerAuth }, second.id, receiptWorkflow.workflowCode);
    await receipts.submit({ auth: makerAuth }, third.id, receiptWorkflow.workflowCode);
    const simultaneous = await Promise.allSettled([
      receipts.approve({ auth: checkerAuth }, second.id, 'receipt-second'),
      receipts.approve({ auth: checkerAuth }, third.id, 'receipt-third'),
    ]);
    assert.equal(simultaneous.filter((result) => result.status === 'fulfilled').length, 1,
      'Concurrent receipts must not both consume the same remaining PO quantity.');
    const stillOne = await prisma.stockTransaction.count({
      where: { goodsReceiptId: { in: [second.id, third.id] } },
    });
    assert.equal(stillOne, 1);

    const successfulId = simultaneous[0]?.status === 'fulfilled' ? second.id : third.id;
    const concurrentReversal = await receipts.reverse(
      { auth: makerAuth }, successfulId, 'concurrent-reverse', 'Restore PO cancellation eligibility',
    );
    assert.equal(concurrentReversal.stockTransactions.length, 2);

    const reversal = await receipts.reverse({ auth: makerAuth }, first.id, 'receipt-reverse', 'Integration reversal');
    assert.equal(reversal.stockTransactions.length, 2);
    assert.equal(reversal.stockTransactions.reduce((sum, row) => sum.plus(row.quantity), new Prisma.Decimal(0)).toString(), '0');
    await assert.rejects(
      () => prisma.stockTransaction.delete({ where: { id: reversal.stockTransactions[0]!.id } }),
      'Posted Stock Transaction deletion must be rejected.',
    );
    const repeat = await receipts.reverse({ auth: makerAuth }, first.id, 'receipt-reverse', 'Integration reversal');
    assert.equal(repeat.stockTransactions.length, 2);
    await assert.rejects(
      receipts.reverse({ auth: makerAuth }, first.id, 'receipt-reverse', 'Changed reversal reason'),
      (error: unknown) => error instanceof ConflictException &&
        (error.getResponse() as { code?: string }).code === 'RECEIPT_REVERSAL_REPLAY_CONFLICT',
    );

    assert.deepEqual(
      await balances.balances(makerAuth, {
        projectId: project.id,
        warehouseId: warehouse.id,
        materialId: material.id,
      }),
      [],
      'Net-zero historical balance groups are hidden by default.',
    );
    const zeroBalance = await balances.balances(makerAuth, {
      projectId: project.id,
      warehouseId: warehouse.id,
      materialId: material.id,
      includeInactiveWarehouses: true,
      includeZero: true,
    });
    assert.equal(zeroBalance.length, 1);
    assert.equal(zeroBalance[0]?.quantity, '0.0000');
    const archivedAfterReversal = await prisma.warehouse.update({
      where: { id: warehouse.id },
      data: { isActive: false },
    });
    assert.equal(archivedAfterReversal.isActive, false);

    // PUR10 supersedes the historic unilateral cancellation API. Neither a
    // Draft nor an approved PO may be cancelled by the old direct service path.
    // The new dedicated PUR10 native test owns Jai→PM→Ben finalization proof.
    const requiresReview = (error: unknown) =>
      error instanceof ConflictException &&
      (error.getResponse() as { code?: string }).code ===
        'PUR10_INDEPENDENT_CANCELLATION_REVIEW_REQUIRED';
    await assert.rejects(
      () => purchaseOrders.cancel(
        { auth: makerAuth }, afterReceiptRevision.id,
        'Draft revision withdrawn after reversal',
      ),
      requiresReview,
    );
    await assert.rejects(
      () => purchaseOrders.cancel(
        { auth: makerAuth }, revision.id, 'Supplier order cancelled.',
      ),
      requiresReview,
    );
    const retained = await prisma.purchaseOrder.findUniqueOrThrow({
      where: { id: revision.id },
    });
    assert.equal(retained.cancelledAt, null);
    assert.equal(retained.cancellationReason, null);
    const retainedApproval =
      await prisma.approvalInstance.findUniqueOrThrow({
        where: {
          id: approvedRevision.approvalInstance!.id,
        },
      });
    assert.equal(retainedApproval.approvalState, 'APPROVED');

    await assert.rejects(
      () => prisma.purchaseOrder.delete({ where: { id: revision.id } }),
      'Purchase Order history must not be deletable through direct SQL.',
    );

    await assert.rejects(
      () =>
        purchaseOrders.listOrders(
          outsiderAuth,
          project.id,
        ),
      (error: unknown) => error instanceof ForbiddenException,
    );

    const orderAuditCount = await prisma.auditLog.count({
      where: {
        companyId: company.id,
        entityType: {
          in: ['PURCHASE_ORDER', 'PURCHASE_ORDER_LINE'],
        },
      },
    });
    assert.ok(orderAuditCount >= 9);

    const availableAfterUse =
      await purchaseOrders.availableAwards(
        makerAuth,
        project.id,
      );
    assert.equal(
      availableAfterUse.some((item) => item.id === award.id),
      false,
      'Award already assigned to a PO must not remain available for a second PO.',
    );

    const poLineGuard = await prisma.$queryRaw<
      Array<{ definition: string }>
    >`
      SELECT pg_get_functiondef(
        'validate_purchase_order_line()'::regprocedure
      ) AS definition
    `;
    assert.match(
      poLineGuard[0]?.definition ?? '',
      /pg_advisory_xact_lock/,
      'Database PO-line guard must serialize the Supplier Award key before checking assignment history.',
    );
    assert.match(
      poLineGuard[0]?.definition ?? '',
      /po-award:/,
      'Database PO-line guard must use the same Supplier Award lock namespace as the service.',
    );

    const warehouseHistoryGuard = await prisma.$queryRaw<
      Array<{ definition: string }>
    >`
      SELECT pg_get_functiondef(
        'enforce_warehouse_stock_history()'::regprocedure
      ) AS definition
    `;
    assert.match(
      warehouseHistoryGuard[0]?.definition ?? '',
      /pg_advisory_xact_lock/,
      'Warehouse archival must serialize with Reservation activation.',
    );
    assert.match(
      warehouseHistoryGuard[0]?.definition ?? '',
      /inventory-warehouse:/,
      'Warehouse archival and Reservation activation must share one lock namespace.',
    );
  } finally {
    await prisma.$disconnect();
  }
});
