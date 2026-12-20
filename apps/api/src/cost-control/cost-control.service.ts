import { assertCostReportDisclosure } from '../budget/budget-disclosure';
import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuthenticatedUserContext } from '../auth/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectAccessService } from '../projects/project-access.service';

export type CostControlFilters = {
  wbsId?: string;
  costCodeId?: string;
};

type BudgetSelectionCandidate = {
  revisionNo: number;
  approvalInstance: { completedAt: Date | null } | null;
};

type PurchaseOrderSelectionCandidate = {
  poNumber: string;
  revisionNo: number;
  cancelledAt: Date | null;
};

type DimensionContext = {
  wbsRows: Array<{
    id: string;
    parentId: string | null;
    wbsCode: string;
    wbsName: string;
  }>;
  costCodes: Array<{
    id: string;
    costCode: string;
    costName: string;
  }>;
  allowedWbsIds: Set<string> | null;
  costCodeId: string | null;
  selectedWbs:
    | { id: string; wbsCode: string; wbsName: string }
    | null;
  selectedCostCode:
    | { id: string; costCode: string; costName: string }
    | null;
};

type MeasureBucket = {
  originalBudget: Prisma.Decimal;
  revisedBudget: Prisma.Decimal;
  procurementCommitted: Prisma.Decimal;
  subcontractCommitted: Prisma.Decimal;
  supplierActual: Prisma.Decimal;
  subcontractActual: Prisma.Decimal;
  directActual: Prisma.Decimal;
  supplierPaid: Prisma.Decimal;
  subcontractPaid: Prisma.Decimal;
  remainingProcurement: Prisma.Decimal;
  remainingSubcontract: Prisma.Decimal;
  uncommittedEtc: Prisma.Decimal;
};

type MeasureKey = keyof MeasureBucket;

type DimensionBucket = MeasureBucket & {
  wbsId: string | null;
  costCodeId: string | null;
};

type EvidenceRecord = Record<string, unknown>;

type ExactDecimalTerm = {
  value: Prisma.Decimal;
  multiplier: 1n | -1n;
};

function fixedDecimalParts(value: Prisma.Decimal) {
  const text = value.toFixed();
  const negative = text.startsWith('-');
  const unsigned = negative ? text.slice(1) : text;
  const [whole = '0', fraction = ''] = unsigned.split('.');
  const digits = (whole + fraction).replace(/^0+(?=\d)/, '') || '0';
  return {
    units: BigInt(digits) * (negative ? -1n : 1n),
    scale: fraction.length,
  };
}

function exactCostDecimal(terms: ExactDecimalTerm[]): Prisma.Decimal {
  if (terms.length === 0) return new Prisma.Decimal(0);
  const parsed = terms.map((term) => ({
    ...fixedDecimalParts(term.value),
    multiplier: term.multiplier,
  }));
  const scale = Math.max(...parsed.map((term) => term.scale));
  const units = parsed.reduce(
    (sum, term) =>
      sum +
      term.units *
        term.multiplier *
        10n ** BigInt(scale - term.scale),
    0n,
  );
  if (units === 0n) return new Prisma.Decimal(0);

  const negative = units < 0n;
  const absolute = (negative ? -units : units)
    .toString()
    .padStart(scale + 1, '0');
  const whole =
    scale === 0 ? absolute : absolute.slice(0, -scale);
  const rawFraction =
    scale === 0 ? '' : absolute.slice(-scale);
  const fraction = rawFraction.replace(/0+$/, '');
  const text =
    (negative ? '-' : '') +
    whole +
    (fraction ? '.' + fraction : '');
  return new Prisma.Decimal(text);
}

export function sumCostControlDecimals(
  values: Prisma.Decimal[],
): Prisma.Decimal {
  return exactCostDecimal(
    values.map((value) => ({ value, multiplier: 1n })),
  );
}

function subtractCostControlDecimals(
  left: Prisma.Decimal,
  right: Prisma.Decimal,
): Prisma.Decimal {
  return exactCostDecimal([
    { value: left, multiplier: 1n },
    { value: right, multiplier: -1n },
  ]);
}

export function remainingCostCommitment(
  committed: Prisma.Decimal,
  attributableActual: Prisma.Decimal,
): Prisma.Decimal {
  const remaining = subtractCostControlDecimals(committed, attributableActual);
  return remaining.isNegative() ? new Prisma.Decimal(0) : remaining;
}

export function activeProjectVariationValue(
  rows: Array<{
    id: string;
    valueDelta: Prisma.Decimal;
    reversesVariationId: string | null;
  }>,
): Prisma.Decimal {
  const reversedOriginalIds = new Set(
    rows
      .filter((row) => row.reversesVariationId !== null)
      .map((row) => row.reversesVariationId!),
  );
  return sumCostControlDecimals(
    rows
      .filter(
        (row) =>
          row.reversesVariationId === null &&
          !reversedOriginalIds.has(row.id),
      )
      .map((row) => row.valueDelta),
  );
}

export function selectOriginalAndCurrentBudget<
  T extends BudgetSelectionCandidate,
>(revisions: T[]): { original: T | null; current: T | null } {
  const original =
    [...revisions]
      .filter((revision) => revision.approvalInstance?.completedAt)
      .sort((left, right) => {
        const leftAt =
          left.approvalInstance?.completedAt?.getTime() ??
          Number.MAX_SAFE_INTEGER;
        const rightAt =
          right.approvalInstance?.completedAt?.getTime() ??
          Number.MAX_SAFE_INTEGER;
        if (leftAt !== rightAt) return leftAt - rightAt;
        return left.revisionNo - right.revisionNo;
      })[0] ?? null;

  const current =
    [...revisions].sort(
      (left, right) => right.revisionNo - left.revisionNo,
    )[0] ?? null;

  return { original, current };
}

export function splitSubcontractCommitment(
  ceiling: Prisma.Decimal,
  workOrders: Array<{ amount: Prisma.Decimal }>,
) {
  const allocatedAmount = sumCostControlDecimals(
    workOrders.map((workOrder) => workOrder.amount),
  );
  if (ceiling.isNegative() || allocatedAmount.greaterThan(ceiling)) {
    throw new UnprocessableEntityException({
      code: 'COST_CONTROL_SUBCONTRACT_ALLOCATION_INVALID',
      detail:
        'Approved Work Order allocation cannot exceed the current approved Subcontract Agreement commitment ceiling.',
    });
  }
  return {
    allocatedAmount,
    unallocatedAmount: subtractCostControlDecimals(ceiling, allocatedAmount),
  };
}

export function selectCurrentApprovedPurchaseOrders<
  T extends PurchaseOrderSelectionCandidate,
>(rows: T[]): T[] {
  const latestApproved = new Map<string, T>();
  for (const row of rows) {
    const current = latestApproved.get(row.poNumber);
    if (!current || row.revisionNo > current.revisionNo) {
      latestApproved.set(row.poNumber, row);
    }
  }
  return [...latestApproved.values()].filter(
    (row) => row.cancelledAt === null,
  );
}

@Injectable()
export class CostControlService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
  ) {}

  async portfolioProjectTotals(
    auth: AuthenticatedUserContext,
    projectIds: string[],
  ) {
    const rows = await this.readPortfolioProjectTotals(this.prisma, auth, projectIds);
    // Preserve the existing portfolio API shape; the additional breakdown is
    // for the protected internal budget transaction only.
    return rows.map(({ procurementCommitted: _procurement, ...row }) => row);
  }

  /** Internal same-snapshot use only. No new route, operational grant or
   * admission decision. The caller must own the Company and Project fences. */
  async readHeldBudgetCostExposure(tx: Prisma.TransactionClient, auth: AuthenticatedUserContext, projectIds: readonly string[]) {
    if (process.env.NODE_ENV !== 'test' || !auth.permissions.includes('budget.cost.full_view')) {
      throw new Error('XP_BUDGET_COST_EXPOSURE_HOLD');
    }
    for (const id of projectIds) await this.access.assertAccess(auth, id, tx);
    return this.readPortfolioProjectTotals(tx, auth, [...projectIds]);
  }

  private async readPortfolioProjectTotals(
    db: Prisma.TransactionClient,
    auth: AuthenticatedUserContext,
    projectIds: string[],
  ) {
    assertCostReportDisclosure(auth);
    const requestedIds = [...new Set(projectIds)];
    if (requestedIds.length === 0) return [];

    const scope = await this.access.scopeWhere(auth, db);
    const projects = await db.project.findMany({
      where: {
        AND: [
          scope,
          { id: { in: requestedIds }, isActive: true },
        ],
      },
      select: {
        id: true,
        contractValue: true,
        contractCurrencyCode: true,
      },
    });
    const allowedIds = projects.map((row) => row.id);
    if (allowedIds.length === 0) return [];

    const [
      company,
      budgetRevisions,
      purchaseOrders,
      agreements,
      supplierInvoices,
      certifications,
      payments,
      directPostings,
      projectVariations,
      clientInvoices,
      forecasts,
    ] = await Promise.all([
      db.company.findUniqueOrThrow({
        where: { id: auth.companyId },
        select: { baseCurrencyCode: true },
      }),
      db.budgetRevision.findMany({
        where: {
          companyId: auth.companyId,
          projectId: { in: allowedIds },
          approvalInstance: {
            is: { approvalState: 'APPROVED' },
          },
        },
        select: {
          projectId: true,
          revisionNo: true,
          revisionNumber: true,
          currencyCode: true,
          approvalInstance: {
            select: { completedAt: true },
          },
          lines: { select: { amount: true } },
        },
      }),
      db.purchaseOrder.findMany({
        where: {
          companyId: auth.companyId,
          scopeKind: 'SINGLE_PROJECT',
          projectId: { in: allowedIds },
          approvalInstance: {
            is: { approvalState: 'APPROVED' },
          },
        },
        select: {
          projectId: true,
          id: true,
          poNumber: true,
          currencyCode: true,
          revisionNo: true,
          cancelledAt: true,
          lines: {
            select: {
              id: true,
              amount: true,
              quotationAwardId: true,
            },
          },
        },
      }),
      db.subcontractAgreement.findMany({
        where: {
          companyId: auth.companyId,
          projectId: { in: allowedIds },
          approvalState: 'APPROVED',
          cancelledAt: null,
        },
        select: {
          projectId: true,
          id: true,
          originalValue: true,
          currencyCode: true,
          variations: {
            where: {
              state: 'APPROVED',
              reversedAt: null,
            },
            select: { valueDelta: true },
          },
        },
      }),
      db.supplierInvoice.findMany({
        where: {
          companyId: auth.companyId,
          projectId: { in: allowedIds },
          state: 'APPROVED',
        },
        select: {
          projectId: true,
          currencyCode: true,
          items: {
            select: {
              amount: true,
              purchaseOrderLine: {
                select: {
                  quotationAwardId: true,
                  purchaseOrder: {
                    select: { poNumber: true },
                  },
                },
              },
              goodsReceiptItem: {
                select: {
                  purchaseOrderLine: {
                    select: {
                      quotationAwardId: true,
                      purchaseOrder: {
                        select: { poNumber: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      }),
      db.subcontractCertification.findMany({
        where: {
          companyId: auth.companyId,
          projectId: { in: allowedIds },
          state: 'APPROVED',
          reversedAt: null,
        },
        select: {
          projectId: true,
          agreementId: true,
          certifiedGross: true,
          currencyCode: true,
        },
      }),
      db.payment.findMany({
        where: {
          companyId: auth.companyId,
          projectId: { in: allowedIds },
          state: 'APPROVED',
          cancelledAt: null,
        },
        select: {
          projectId: true,
          paymentDirection: true,
          amount: true,
          currencyCode: true,
          supplierAllocations: {
            select: { allocatedAmount: true },
          },
          subcontractAllocations: {
            select: { allocatedAmount: true },
          },
        },
      }),
      db.directCostPosting.findMany({
        where: {
          companyId: auth.companyId,
          projectId: { in: allowedIds },
          state: 'APPROVED',
        },
        select: {
          projectId: true,
          amount: true,
          currencyCode: true,
        },
      }),
      db.projectVariation.findMany({
        where: {
          companyId: auth.companyId,
          projectId: { in: allowedIds },
          state: 'APPROVED',
        },
        select: {
          projectId: true,
          id: true,
          valueDelta: true,
          currencyCode: true,
          reversesVariationId: true,
        },
      }),
      db.clientInvoice.findMany({
        where: {
          companyId: auth.companyId,
          projectId: { in: allowedIds },
          state: 'APPROVED',
        },
        select: {
          projectId: true,
          totalAmount: true,
          currencyCode: true,
        },
      }),
      db.costForecast.findMany({
        where: {
          companyId: auth.companyId,
          projectId: { in: allowedIds },
          state: 'APPROVED',
        },
        select: {
          projectId: true,
          versionNo: true,
          approvedAt: true,
          currencyCode: true,
          lines: {
            select: { uncommittedEtcAmount: true },
          },
        },
        orderBy: [
          { projectId: 'asc' },
          { versionNo: 'desc' },
          { approvedAt: 'desc' },
          { id: 'desc' },
        ],
      }),
    ]);

    const group = <T extends { projectId: string }>(rows: T[]) => {
      const result = new Map<string, T[]>();
      for (const row of rows) {
        const values = result.get(row.projectId) ?? [];
        values.push(row);
        result.set(row.projectId, values);
      }
      return result;
    };

    const budgetsByProject = group(budgetRevisions);
    // Consolidated commitments remain outside cost control until XP04 admission.
    const poByProject = group(purchaseOrders.flatMap(row =>
      row.projectId === null ? [] : [{ ...row, projectId: row.projectId }]));
    const agreementsByProject = group(agreements);
    const invoicesByProject = group(supplierInvoices);
    const certificationsByProject = group(certifications);
    const paymentsByProject = group(payments);
    const postingsByProject = group(directPostings);
    const variationsByProject = group(projectVariations);
    const clientInvoicesByProject = group(clientInvoices);
    const forecastsByProject = group(forecasts);

    return projects.map((project) => {
      this.assertBaseCurrency('Project contract', project.contractCurrencyCode, company.baseCurrencyCode);
      const projectBudgets = budgetsByProject.get(project.id) ?? [];
      const budgetSelection =
        selectOriginalAndCurrentBudget(projectBudgets);
      for (const revision of [
        budgetSelection.original,
        budgetSelection.current,
      ]) {
        if (revision) {
          this.assertBaseCurrency(
            'Budget',
            revision.currencyCode,
            company.baseCurrencyCode,
          );
        }
      }
      const originalBudget = sumCostControlDecimals(
        budgetSelection.original?.lines.map((line) => line.amount) ?? [],
      );
      const revisedBudget = sumCostControlDecimals(
        budgetSelection.current?.lines.map((line) => line.amount) ?? [],
      );

      const currentPurchaseOrders = selectCurrentApprovedPurchaseOrders(
        poByProject.get(project.id) ?? [],
      );
      let procurementCommitted = new Prisma.Decimal(0);
      const selectedLineages = new Set<string>();
      for (const order of currentPurchaseOrders) {
        this.assertBaseCurrency(
          'Procurement commitment',
          order.currencyCode,
          company.baseCurrencyCode,
        );
        procurementCommitted = sumCostControlDecimals([
          procurementCommitted,
          ...order.lines.map((line) => line.amount),
        ]);
        for (const line of order.lines) {
          selectedLineages.add(
            order.poNumber + '|' + line.quotationAwardId,
          );
        }
      }

      let subcontractCommitted = new Prisma.Decimal(0);
      const projectAgreements =
        agreementsByProject.get(project.id) ?? [];
      for (const agreement of projectAgreements) {
        this.assertBaseCurrency(
          'Subcontract commitment',
          agreement.currencyCode,
          company.baseCurrencyCode,
        );
        const ceiling = sumCostControlDecimals([
          agreement.originalValue,
          ...agreement.variations.map(
            (variation) => variation.valueDelta,
          ),
        ]);
        subcontractCommitted = sumCostControlDecimals([
          subcontractCommitted,
          ceiling,
        ]);
      }

      let supplierActual = new Prisma.Decimal(0);
      const supplierActualByLineage = new Map<
        string,
        Prisma.Decimal
      >();
      for (const invoice of invoicesByProject.get(project.id) ?? []) {
        this.assertBaseCurrency(
          'Supplier Actual Cost',
          invoice.currencyCode,
          company.baseCurrencyCode,
        );
        for (const item of invoice.items) {
          supplierActual = sumCostControlDecimals([
            supplierActual,
            item.amount,
          ]);
          const poLine =
            item.purchaseOrderLine ??
            item.goodsReceiptItem?.purchaseOrderLine ??
            null;
          if (!poLine) continue;
          const key =
            poLine.purchaseOrder.poNumber +
            '|' +
            poLine.quotationAwardId;
          if (!selectedLineages.has(key)) continue;
          supplierActualByLineage.set(
            key,
            sumCostControlDecimals([
              supplierActualByLineage.get(key) ??
                new Prisma.Decimal(0),
              item.amount,
            ]),
          );
        }
      }

      let subcontractActual = new Prisma.Decimal(0);
      const certifiedByAgreement = new Map<
        string,
        Prisma.Decimal
      >();
      for (const certification of
        certificationsByProject.get(project.id) ?? []) {
        this.assertBaseCurrency(
          'Subcontract Actual Cost',
          certification.currencyCode,
          company.baseCurrencyCode,
        );
        subcontractActual = sumCostControlDecimals([
          subcontractActual,
          certification.certifiedGross,
        ]);
        certifiedByAgreement.set(
          certification.agreementId,
          sumCostControlDecimals([
            certifiedByAgreement.get(certification.agreementId) ??
              new Prisma.Decimal(0),
            certification.certifiedGross,
          ]),
        );
      }

      let directActual = new Prisma.Decimal(0);
      for (const posting of
        postingsByProject.get(project.id) ?? []) {
        this.assertBaseCurrency(
          'Direct Actual Cost',
          posting.currencyCode,
          company.baseCurrencyCode,
        );
        directActual = sumCostControlDecimals([
          directActual,
          posting.amount,
        ]);
      }

      let supplierPaid = new Prisma.Decimal(0);
      let subcontractPaid = new Prisma.Decimal(0);
      let cashReceived = new Prisma.Decimal(0);
      for (const payment of
        paymentsByProject.get(project.id) ?? []) {
        this.assertBaseCurrency(
          payment.paymentDirection === 'INBOUND'
            ? 'Cash Received'
            : 'Paid Cost',
          payment.currencyCode,
          company.baseCurrencyCode,
        );
        if (payment.paymentDirection === 'INBOUND') {
          cashReceived = sumCostControlDecimals([
            cashReceived,
            payment.amount,
          ]);
          continue;
        }
        supplierPaid = sumCostControlDecimals([
          supplierPaid,
          ...payment.supplierAllocations.map(
            (allocation) => allocation.allocatedAmount,
          ),
        ]);
        subcontractPaid = sumCostControlDecimals([
          subcontractPaid,
          ...payment.subcontractAllocations.map(
            (allocation) => allocation.allocatedAmount,
          ),
        ]);
      }

      let remainingProcurement = new Prisma.Decimal(0);
      for (const order of currentPurchaseOrders) {
        for (const line of order.lines) {
          const key =
            order.poNumber + '|' + line.quotationAwardId;
          remainingProcurement = sumCostControlDecimals([
            remainingProcurement,
            remainingCostCommitment(
              line.amount,
              supplierActualByLineage.get(key) ??
                new Prisma.Decimal(0),
            ),
          ]);
        }
      }

      let remainingSubcontract = new Prisma.Decimal(0);
      for (const agreement of projectAgreements) {
        const ceiling = sumCostControlDecimals([
          agreement.originalValue,
          ...agreement.variations.map(
            (variation) => variation.valueDelta,
          ),
        ]);
        remainingSubcontract = sumCostControlDecimals([
          remainingSubcontract,
          remainingCostCommitment(
            ceiling,
            certifiedByAgreement.get(agreement.id) ??
              new Prisma.Decimal(0),
          ),
        ]);
      }

      const currentForecast =
        forecastsByProject.get(project.id)?.[0] ?? null;
      if (currentForecast) {
        this.assertBaseCurrency(
          'Cost Forecast',
          currentForecast.currencyCode,
          company.baseCurrencyCode,
        );
      }
      const uncommittedEtc = sumCostControlDecimals(
        currentForecast?.lines.map(
          (line) => line.uncommittedEtcAmount,
        ) ?? [],
      );

      const committedTotal = sumCostControlDecimals([
        procurementCommitted,
        subcontractCommitted,
      ]);
      const actualTotal = sumCostControlDecimals([
        supplierActual,
        subcontractActual,
        directActual,
      ]);
      const paidTotal = sumCostControlDecimals([
        supplierPaid,
        subcontractPaid,
      ]);
      const remainingCommitmentTotal = sumCostControlDecimals([
        remainingProcurement,
        remainingSubcontract,
      ]);
      const costToComplete = sumCostControlDecimals([
        remainingCommitmentTotal,
        uncommittedEtc,
      ]);
      const forecastCost = sumCostControlDecimals([
        actualTotal,
        costToComplete,
      ]);
      const variance = subtractCostControlDecimals(
        revisedBudget,
        forecastCost,
      );

      const projectVariations =
        variationsByProject.get(project.id) ?? [];
      for (const variation of projectVariations) {
        this.assertBaseCurrency(
          'Project Variation',
          variation.currencyCode,
          company.baseCurrencyCode,
        );
      }
      const approvedVariationValue =
        activeProjectVariationValue(projectVariations);
      const originalContractValue =
        project.contractValue ?? new Prisma.Decimal(0);
      const revisedContractValue = sumCostControlDecimals([
        originalContractValue,
        approvedVariationValue,
      ]);

      let actualRevenue = new Prisma.Decimal(0);
      for (const invoice of
        clientInvoicesByProject.get(project.id) ?? []) {
        this.assertBaseCurrency(
          'Actual Revenue',
          invoice.currencyCode,
          company.baseCurrencyCode,
        );
        actualRevenue = sumCostControlDecimals([
          actualRevenue,
          invoice.totalAmount,
        ]);
      }
      const forecastRevenue = revisedContractValue;
      const actualProfit = subtractCostControlDecimals(
        actualRevenue,
        actualTotal,
      );
      const forecastProfit = subtractCostControlDecimals(
        forecastRevenue,
        forecastCost,
      );

      return {
        projectId: project.id,
        baseCurrencyCode: company.baseCurrencyCode,
        budgetBaseline: { original: budgetSelection.original !== null, current: budgetSelection.current !== null },
        procurementCommitted,
        totals: {
          originalBudget,
          revisedBudget,
          committedCost: committedTotal,
          actualCost: actualTotal,
          paidCost: paidTotal,
          remainingCommitment: remainingCommitmentTotal,
          uncommittedEtc,
          costToComplete,
          forecastCost,
          variance,
          commercial: {
            originalContractValue,
            approvedVariationValue,
            revisedContractValue,
            actualRevenue,
            cashReceived,
            forecastRevenue,
            actualProfit,
            forecastProfit,
          },
        },
      };
    });
  }

  async projectCostControl(
    auth: AuthenticatedUserContext,
    projectId: string,
    filters: CostControlFilters = {},
  ) {
    return this.readProjectCostControl(this.prisma, auth, projectId, filters);
  }

  /** Owned XP-04 lane: reuse the identical detailed report on the fenced tx. */
  async readHeldBudgetCategoryExposure(tx: Prisma.TransactionClient, auth: AuthenticatedUserContext, projectId: string, approvedOrderIds?: readonly string[]) {
    if (process.env.NODE_ENV !== 'test' || !auth.permissions.includes('budget.cost.full_view')) {
      throw new Error('XP_BUDGET_COST_EXPOSURE_HOLD');
    }
    return this.readProjectCostControl(tx, auth, projectId, {}, approvedOrderIds);
  }

  private async readProjectCostControl(db: Prisma.TransactionClient, auth: AuthenticatedUserContext, projectId: string, filters: CostControlFilters, heldApprovedOrderIds?: readonly string[]) {
    assertCostReportDisclosure(auth);
    await this.access.assertAccess(auth, projectId, db);

    const [project, company, wbsRows, costCodes] = await Promise.all([
      db.project.findFirstOrThrow({
        where: { id: projectId, companyId: auth.companyId },
        select: {
          id: true,
          projectCode: true,
          projectName: true,
          contractValue: true,
        contractCurrencyCode: true,
        },
      }),
      db.company.findUniqueOrThrow({
        where: { id: auth.companyId },
        select: { baseCurrencyCode: true },
      }),
      db.wbsElement.findMany({
        where: { projectId },
        select: {
          id: true,
          parentId: true,
          wbsCode: true,
          wbsName: true,
        },
        orderBy: [{ wbsCode: 'asc' }, { id: 'asc' }],
      }),
      db.costCode.findMany({
        where: { companyId: auth.companyId },
        select: {
          id: true,
          costCode: true,
          costName: true,
        },
        orderBy: [{ costCode: 'asc' }, { id: 'asc' }],
      }),
    ]);

    this.assertBaseCurrency('Project contract', project.contractCurrencyCode, company.baseCurrencyCode);

    const dimensions = this.dimensionContext(
      filters,
      wbsRows,
      costCodes,
    );

    const [
      budgetRevisions,
      approvedPurchaseOrders,
      agreements,
      supplierInvoices,
      certifications,
      outboundPayments,
      directCostPostings,
      projectVariations,
      clientInvoices,
      inboundPayments,
      currentForecast,
    ] = await Promise.all([
      db.budgetRevision.findMany({
        where: {
          companyId: auth.companyId,
          projectId,
          approvalInstance: {
            is: { approvalState: 'APPROVED' },
          },
        },
        select: {
          id: true,
          revisionNo: true,
          revisionNumber: true,
          currencyCode: true,
          approvalInstance: {
            select: { completedAt: true },
          },
          lines: {
            select: {
              id: true,
              amount: true,
              wbsId: true,
              costCodeId: true,
            },
          },
        },
      }),
      db.purchaseOrder.findMany({
        where: {
          companyId: auth.companyId,
          ...(heldApprovedOrderIds === undefined ? { scopeKind: 'SINGLE_PROJECT' as const, projectId } : { id: { in: [...heldApprovedOrderIds] } }),
          approvalInstance: {
            is: { approvalState: 'APPROVED' },
          },
        },
        select: {
          id: true,
          poNumber: true,
          scopeKind: true,
          projectId: true,
          currencyCode: true,
          revisionNo: true,
          cancelledAt: true,
          lines: {
            select: {
              id: true,
              amount: true,
              wbsId: true,
              costCodeId: true,
              quotationAwardId: true,
              allocationCompanyId: true,
              allocationProjectId: true,
            },
          },
        },
      }),
      db.subcontractAgreement.findMany({
        where: {
          companyId: auth.companyId,
          projectId,
          approvalState: 'APPROVED',
          cancelledAt: null,
        },
        select: {
          id: true,
          agreementNumber: true,
          originalValue: true,
          currencyCode: true,
          variations: {
            where: {
              state: 'APPROVED',
              reversedAt: null,
            },
            select: {
              id: true,
              variationNumber: true,
              valueDelta: true,
            },
          },
          workOrders: {
            where: { approvalState: 'APPROVED' },
            select: {
              id: true,
              workOrderNumber: true,
              amount: true,
              wbsElementId: true,
              costCodeId: true,
            },
          },
        },
      }),
      db.supplierInvoice.findMany({
        where: {
          companyId: auth.companyId,
          projectId,
          state: 'APPROVED',
        },
        select: {
          id: true,
          supplierInvoiceNumber: true,
          invoiceDate: true,
          currencyCode: true,
          items: {
            select: {
              id: true,
              amount: true,
              wbsId: true,
              costCodeId: true,
              purchaseOrderLine: {
                select: {
                  quotationAwardId: true,
                  purchaseOrder: {
                    select: { poNumber: true },
                  },
                },
              },
              goodsReceiptItem: {
                select: {
                  purchaseOrderLine: {
                    select: {
                      quotationAwardId: true,
                      purchaseOrder: {
                        select: { poNumber: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      }),
      db.subcontractCertification.findMany({
        where: {
          companyId: auth.companyId,
          projectId,
          state: 'APPROVED',
          reversedAt: null,
        },
        select: {
          id: true,
          agreementId: true,
          certificationNumber: true,
          approvedAt: true,
          certifiedGross: true,
          currencyCode: true,
        },
      }),
      db.payment.findMany({
        where: {
          companyId: auth.companyId,
          projectId,
          state: 'APPROVED',
          cancelledAt: null,
          paymentDirection: 'OUTBOUND',
        },
        select: {
          id: true,
          paymentNumber: true,
          paymentDate: true,
          currencyCode: true,
          supplierAllocations: {
            select: {
              id: true,
              allocatedAmount: true,
              supplierInvoiceId: true,
            },
          },
          subcontractAllocations: {
            select: {
              id: true,
              allocatedAmount: true,
              subcontractCertificationId: true,
            },
          },
        },
      }),
      db.directCostPosting.findMany({
        where: {
          companyId: auth.companyId,
          projectId,
          state: 'APPROVED',
        },
        select: {
          id: true,
          postingDate: true,
          description: true,
          reference: true,
          amount: true,
          currencyCode: true,
          wbsId: true,
          costCodeId: true,
          reversesPostingId: true,
          reversalReason: true,
        },
      }),
      db.projectVariation.findMany({
        where: {
          companyId: auth.companyId,
          projectId,
          state: 'APPROVED',
        },
        select: {
          id: true,
          variationNumber: true,
          description: true,
          reason: true,
          valueDelta: true,
          currencyCode: true,
          approvedAt: true,
          reversesVariationId: true,
          reversalReason: true,
        },
        orderBy: [{ approvedAt: 'asc' }, { id: 'asc' }],
      }),
      db.clientInvoice.findMany({
        where: {
          companyId: auth.companyId,
          projectId,
          state: 'APPROVED',
        },
        select: {
          id: true,
          clientInvoiceNumber: true,
          invoiceDate: true,
          totalAmount: true,
          currencyCode: true,
          approvedAt: true,
        },
        orderBy: [{ invoiceDate: 'asc' }, { id: 'asc' }],
      }),
      db.payment.findMany({
        where: {
          companyId: auth.companyId,
          projectId,
          state: 'APPROVED',
          cancelledAt: null,
          paymentDirection: 'INBOUND',
        },
        select: {
          id: true,
          paymentNumber: true,
          paymentDirection: true,
          paymentDate: true,
          amount: true,
          currencyCode: true,
        },
        orderBy: [{ paymentDate: 'asc' }, { id: 'asc' }],
      }),
      db.costForecast.findFirst({
        where: {
          companyId: auth.companyId,
          projectId,
          state: 'APPROVED',
        },
        select: {
          id: true,
          versionNo: true,
          forecastDate: true,
          currencyCode: true,
          approvedAt: true,
          lines: {
            select: {
              id: true,
              lineNo: true,
              wbsId: true,
              costCodeId: true,
              uncommittedEtcAmount: true,
              remarks: true,
            },
            orderBy: { lineNo: 'asc' },
          },
        },
        orderBy: [{ versionNo: 'desc' }, { approvedAt: 'desc' }, { id: 'desc' }],
      }),
    ]);

    const dimensionMap = new Map<string, DimensionBucket>();
    const budgetSelection =
      selectOriginalAndCurrentBudget(budgetRevisions);

    for (const revision of [budgetSelection.original, budgetSelection.current]) {
      if (revision) {
        this.assertBaseCurrency('Budget', revision.currencyCode, company.baseCurrencyCode);
      }
    }

    const originalBudgetRecords: EvidenceRecord[] = [];
    const revisedBudgetRecords: EvidenceRecord[] = [];
    const procurementRecords: EvidenceRecord[] = [];
    const subcontractCommitmentRecords: EvidenceRecord[] = [];
    const supplierActualRecords: EvidenceRecord[] = [];
    const subcontractActualRecords: EvidenceRecord[] = [];
    const directActualRecords: EvidenceRecord[] = [];
    const paidRecords: EvidenceRecord[] = [];
    const remainingCommitmentRecords: EvidenceRecord[] = [];
    const forecastRecords: EvidenceRecord[] = [];

    const originalBudget = this.revisionContribution(
      budgetSelection.original,
      'originalBudget',
      dimensions,
      dimensionMap,
      originalBudgetRecords,
    );
    const revisedBudget = this.revisionContribution(
      budgetSelection.current,
      'revisedBudget',
      dimensions,
      dimensionMap,
      revisedBudgetRecords,
    );

    const currentPurchaseOrders =
      selectCurrentApprovedPurchaseOrders(approvedPurchaseOrders).map(order => ({
        ...order,
        lines: heldApprovedOrderIds === undefined ? order.lines : order.lines.filter(line =>
          order.scopeKind === 'SINGLE_PROJECT' ? order.projectId === projectId :
          line.allocationCompanyId === auth.companyId && line.allocationProjectId === projectId),
      }));
    let procurementCommitted = new Prisma.Decimal(0);
    for (const order of currentPurchaseOrders) {
      this.assertBaseCurrency('Procurement commitment', order.currencyCode, company.baseCurrencyCode);
      const matchingLines = order.lines.filter((line) =>
        this.matchesDimension(
          line.wbsId,
          line.costCodeId,
          dimensions,
        ),
      );
      if (matchingLines.length === 0) continue;
      const amount = sumCostControlDecimals(
        matchingLines.map((line) => line.amount),
      );
      procurementCommitted = sumCostControlDecimals([procurementCommitted, amount]);
      for (const line of matchingLines) {
        this.addDimension(
          dimensionMap,
          line.wbsId,
          line.costCodeId,
          'procurementCommitted',
          line.amount,
        );
      }
      procurementRecords.push({
        id: order.id,
        number: order.poNumber,
        revisionNo: order.revisionNo,
        amount,
      });
    }

    let subcontractCommitted = new Prisma.Decimal(0);
    for (const agreement of agreements) {
      this.assertBaseCurrency(
        'Subcontract commitment',
        agreement.currencyCode,
        company.baseCurrencyCode,
      );
      const variationValue = sumCostControlDecimals(
        agreement.variations.map((variation) => variation.valueDelta),
      );
      const ceiling = sumCostControlDecimals([agreement.originalValue, variationValue]);
      const allocation = splitSubcontractCommitment(
        ceiling,
        agreement.workOrders,
      );
      const matchingWorkOrders = agreement.workOrders.filter(
        (workOrder) =>
          this.matchesDimension(
            workOrder.wbsElementId,
            workOrder.costCodeId,
            dimensions,
          ),
      );
      const allocatedAmount = sumCostControlDecimals(
        matchingWorkOrders.map((workOrder) => workOrder.amount),
      );
      const includeUnallocated =
        this.matchesDimension(null, null, dimensions);
      const amount = includeUnallocated
        ? sumCostControlDecimals([allocatedAmount, allocation.unallocatedAmount])
        : allocatedAmount;
      if (amount.equals(0)) continue;

      subcontractCommitted = sumCostControlDecimals([subcontractCommitted, amount]);
      for (const workOrder of matchingWorkOrders) {
        this.addDimension(
          dimensionMap,
          workOrder.wbsElementId,
          workOrder.costCodeId,
          'subcontractCommitted',
          workOrder.amount,
        );
      }
      if (
        includeUnallocated &&
        !allocation.unallocatedAmount.equals(0)
      ) {
        this.addDimension(
          dimensionMap,
          null,
          null,
          'subcontractCommitted',
          allocation.unallocatedAmount,
        );
      }
      subcontractCommitmentRecords.push({
        id: agreement.id,
        number: agreement.agreementNumber,
        originalValue: agreement.originalValue,
        approvedVariationValue: variationValue,
        currentCeiling: ceiling,
        approvedWorkOrderAllocation: allocation.allocatedAmount,
        unallocatedCommitment: allocation.unallocatedAmount,
        amount,
        workOrders: matchingWorkOrders.map((workOrder) => ({
          id: workOrder.id,
          number: workOrder.workOrderNumber,
          amount: workOrder.amount,
          wbsId: workOrder.wbsElementId,
          costCodeId: workOrder.costCodeId,
        })),
      });
    }


    const selectedProcurementLineages = new Set<string>();
    for (const order of currentPurchaseOrders) {
      for (const line of order.lines) {
        if (
          this.matchesDimension(
            line.wbsId,
            line.costCodeId,
            dimensions,
          )
        ) {
          selectedProcurementLineages.add(
            order.poNumber + '|' + line.quotationAwardId,
          );
        }
      }
    }

    const supplierActualByPoLineage = new Map<string, Prisma.Decimal>();
    for (const invoice of supplierInvoices) {
      for (const item of invoice.items) {
        const purchaseOrderLine =
          item.purchaseOrderLine ?? item.goodsReceiptItem?.purchaseOrderLine ?? null;
        if (!purchaseOrderLine) continue;
        const lineageKey =
          purchaseOrderLine.purchaseOrder.poNumber +
          '|' +
          purchaseOrderLine.quotationAwardId;
        if (!selectedProcurementLineages.has(lineageKey)) continue;
        this.assertBaseCurrency(
          'Supplier Actual attributable to Procurement remaining commitment',
          invoice.currencyCode,
          company.baseCurrencyCode,
        );
        const current =
          supplierActualByPoLineage.get(lineageKey) ?? new Prisma.Decimal(0);
        supplierActualByPoLineage.set(
          lineageKey,
          sumCostControlDecimals([current, item.amount]),
        );
      }
    }

    let remainingProcurement = new Prisma.Decimal(0);
    for (const order of currentPurchaseOrders) {
      this.assertBaseCurrency(
        'Procurement remaining commitment',
        order.currencyCode,
        company.baseCurrencyCode,
      );
      for (const line of order.lines) {
        if (
          !this.matchesDimension(
            line.wbsId,
            line.costCodeId,
            dimensions,
          )
        ) {
          continue;
        }
        const lineageKey = order.poNumber + '|' + line.quotationAwardId;
        const attributableActual =
          supplierActualByPoLineage.get(lineageKey) ?? new Prisma.Decimal(0);
        const remaining = remainingCostCommitment(
          line.amount,
          attributableActual,
        );
        remainingProcurement = sumCostControlDecimals([
          remainingProcurement,
          remaining,
        ]);
        this.addDimension(
          dimensionMap,
          line.wbsId,
          line.costCodeId,
          'remainingProcurement',
          remaining,
        );
        if (!remaining.equals(0) || !attributableActual.equals(0)) {
          remainingCommitmentRecords.push({
            sourceType: 'PURCHASE_ORDER_LINE',
            purchaseOrderNumber: order.poNumber,
            purchaseOrderLineId: line.id,
            quotationAwardId: line.quotationAwardId,
            committedAmount: line.amount,
            attributableActual,
            remainingCommitment: remaining,
            wbsId: line.wbsId,
            costCodeId: line.costCodeId,
          });
        }
      }
    }

    const certificationActualByAgreement = new Map<string, Prisma.Decimal>();
    for (const certification of certifications) {
      const current =
        certificationActualByAgreement.get(certification.agreementId) ??
        new Prisma.Decimal(0);
      certificationActualByAgreement.set(
        certification.agreementId,
        sumCostControlDecimals([current, certification.certifiedGross]),
      );
    }

    let remainingSubcontract = new Prisma.Decimal(0);
    if (this.matchesDimension(null, null, dimensions)) {
      for (const agreement of agreements) {
        this.assertBaseCurrency(
          'Subcontract remaining commitment',
          agreement.currencyCode,
          company.baseCurrencyCode,
        );
        const variationValue = sumCostControlDecimals(
          agreement.variations.map((variation) => variation.valueDelta),
        );
        const ceiling = sumCostControlDecimals([
          agreement.originalValue,
          variationValue,
        ]);
        const attributableActual =
          certificationActualByAgreement.get(agreement.id) ??
          new Prisma.Decimal(0);
        const remaining = remainingCostCommitment(
          ceiling,
          attributableActual,
        );
        remainingSubcontract = sumCostControlDecimals([
          remainingSubcontract,
          remaining,
        ]);
        this.addDimension(
          dimensionMap,
          null,
          null,
          'remainingSubcontract',
          remaining,
        );
        if (!remaining.equals(0) || !attributableActual.equals(0)) {
          remainingCommitmentRecords.push({
            sourceType: 'SUBCONTRACT_AGREEMENT',
            agreementId: agreement.id,
            agreementNumber: agreement.agreementNumber,
            committedAmount: ceiling,
            attributableActual,
            remainingCommitment: remaining,
            allocationState: 'UNALLOCATED',
          });
        }
      }
    }

    let uncommittedEtc = new Prisma.Decimal(0);
    if (currentForecast) {
      this.assertBaseCurrency(
        'Cost Forecast',
        currentForecast.currencyCode,
        company.baseCurrencyCode,
      );
      const matchingForecastLines = currentForecast.lines.filter((line) =>
        this.matchesDimension(
          line.wbsId,
          line.costCodeId,
          dimensions,
        ),
      );
      for (const line of matchingForecastLines) {
        uncommittedEtc = sumCostControlDecimals([
          uncommittedEtc,
          line.uncommittedEtcAmount,
        ]);
        this.addDimension(
          dimensionMap,
          line.wbsId,
          line.costCodeId,
          'uncommittedEtc',
          line.uncommittedEtcAmount,
        );
      }
      forecastRecords.push({
        id: currentForecast.id,
        versionNo: currentForecast.versionNo,
        forecastDate: currentForecast.forecastDate,
        approvedAt: currentForecast.approvedAt,
        amount: uncommittedEtc,
        lines: matchingForecastLines.map((line) => ({
          id: line.id,
          lineNo: line.lineNo,
          wbsId: line.wbsId,
          costCodeId: line.costCodeId,
          uncommittedEtcAmount: line.uncommittedEtcAmount,
          remarks: line.remarks,
        })),
      });
    }

    let supplierActual = new Prisma.Decimal(0);
    for (const invoice of supplierInvoices) {
      const matchingItems = invoice.items.filter((item) =>
        this.matchesDimension(
          item.wbsId,
          item.costCodeId,
          dimensions,
        ),
      );
      if (matchingItems.length === 0) continue;
      this.assertBaseCurrency(
        'Supplier Actual Cost',
        invoice.currencyCode,
        company.baseCurrencyCode,
      );
      const amount = sumCostControlDecimals(
        matchingItems.map((item) => item.amount),
      );
      supplierActual = sumCostControlDecimals([supplierActual, amount]);
      for (const item of matchingItems) {
        this.addDimension(
          dimensionMap,
          item.wbsId,
          item.costCodeId,
          'supplierActual',
          item.amount,
        );
      }
      supplierActualRecords.push({
        id: invoice.id,
        number: invoice.supplierInvoiceNumber,
        recognitionDate: invoice.invoiceDate,
        amount,
      });
    }

    let subcontractActual = new Prisma.Decimal(0);
    if (this.matchesDimension(null, null, dimensions)) {
      for (const certification of certifications) {
        this.assertBaseCurrency(
          'Subcontract Actual Cost',
          certification.currencyCode,
          company.baseCurrencyCode,
        );
        subcontractActual = sumCostControlDecimals([
          subcontractActual,
          certification.certifiedGross,
        ]);
        this.addDimension(
          dimensionMap,
          null,
          null,
          'subcontractActual',
          certification.certifiedGross,
        );
        subcontractActualRecords.push({
          id: certification.id,
          number: certification.certificationNumber,
          recognitionDate: certification.approvedAt,
          amount: certification.certifiedGross,
        });
      }
    }

    let directActual = new Prisma.Decimal(0);
    for (const posting of directCostPostings) {
      if (
        !this.matchesDimension(
          posting.wbsId,
          posting.costCodeId,
          dimensions,
        )
      ) {
        continue;
      }
      this.assertBaseCurrency(
        'Direct Actual Cost',
        posting.currencyCode,
        company.baseCurrencyCode,
      );
      directActual = sumCostControlDecimals([directActual, posting.amount]);
      this.addDimension(
        dimensionMap,
        posting.wbsId,
        posting.costCodeId,
        'directActual',
        posting.amount,
      );
      directActualRecords.push({
        id: posting.id,
        recognitionDate: posting.postingDate,
        description: posting.description,
        reference: posting.reference,
        amount: posting.amount,
        reversesPostingId: posting.reversesPostingId,
        reversalReason: posting.reversalReason,
      });
    }

    let supplierPaid = new Prisma.Decimal(0);
    let subcontractPaid = new Prisma.Decimal(0);
    if (this.matchesDimension(null, null, dimensions)) {
      for (const payment of outboundPayments) {
        const supplierAmount = sumCostControlDecimals(
          payment.supplierAllocations.map(
            (allocation) => allocation.allocatedAmount,
          ),
        );
        const subcontractAmount = sumCostControlDecimals(
          payment.subcontractAllocations.map(
            (allocation) => allocation.allocatedAmount,
          ),
        );
        const eligibleAmount = sumCostControlDecimals([supplierAmount, subcontractAmount]);
        if (eligibleAmount.equals(0)) continue;
        this.assertBaseCurrency(
          'Paid Cost',
          payment.currencyCode,
          company.baseCurrencyCode,
        );
        supplierPaid = sumCostControlDecimals([supplierPaid, supplierAmount]);
        subcontractPaid = sumCostControlDecimals([subcontractPaid, subcontractAmount]);
        this.addDimension(
          dimensionMap,
          null,
          null,
          'supplierPaid',
          supplierAmount,
        );
        this.addDimension(
          dimensionMap,
          null,
          null,
          'subcontractPaid',
          subcontractAmount,
        );
        paidRecords.push({
          id: payment.id,
          number: payment.paymentNumber,
          recognitionDate: payment.paymentDate,
          supplierPaid: supplierAmount,
          subcontractPaid: subcontractAmount,
          amount: eligibleAmount,
        });
      }
    }

    const committedTotal = sumCostControlDecimals([
      procurementCommitted,
      subcontractCommitted,
    ]);
    const actualTotal = sumCostControlDecimals([
      supplierActual,
      subcontractActual,
      directActual,
    ]);
    const paidTotal = sumCostControlDecimals([
      supplierPaid,
      subcontractPaid,
    ]);
    const remainingCommitmentTotal = sumCostControlDecimals([
      remainingProcurement,
      remainingSubcontract,
    ]);
    const costToComplete = sumCostControlDecimals([
      remainingCommitmentTotal,
      uncommittedEtc,
    ]);
    const forecastCost = sumCostControlDecimals([
      actualTotal,
      costToComplete,
    ]);
    const variance = subtractCostControlDecimals(
      revisedBudget,
      forecastCost,
    );

    for (const variation of projectVariations) {
      this.assertBaseCurrency(
        'Project Variation',
        variation.currencyCode,
        company.baseCurrencyCode,
      );
    }
    const approvedVariationValue =
      activeProjectVariationValue(projectVariations);
    const originalContractValue =
      project.contractValue ?? new Prisma.Decimal(0);
    const revisedContractValue = sumCostControlDecimals([
      originalContractValue,
      approvedVariationValue,
    ]);

    let actualRevenue = new Prisma.Decimal(0);
    const actualRevenueRecords: EvidenceRecord[] = [];
    for (const invoice of clientInvoices) {
      this.assertBaseCurrency(
        'Actual Revenue',
        invoice.currencyCode,
        company.baseCurrencyCode,
      );
      actualRevenue = sumCostControlDecimals([
        actualRevenue,
        invoice.totalAmount,
      ]);
      actualRevenueRecords.push({
        id: invoice.id,
        number: invoice.clientInvoiceNumber,
        recognitionDate: invoice.invoiceDate,
        approvedAt: invoice.approvedAt,
        amount: invoice.totalAmount,
      });
    }

    let cashReceived = new Prisma.Decimal(0);
    const cashReceivedRecords: EvidenceRecord[] = [];
    for (const payment of inboundPayments) {
      if (payment.paymentDirection !== 'INBOUND') continue;
      this.assertBaseCurrency(
        'Cash Received',
        payment.currencyCode,
        company.baseCurrencyCode,
      );
      cashReceived = sumCostControlDecimals([
        cashReceived,
        payment.amount,
      ]);
      cashReceivedRecords.push({
        id: payment.id,
        number: payment.paymentNumber,
        recognitionDate: payment.paymentDate,
        amount: payment.amount,
      });
    }

    const forecastRevenue = revisedContractValue;
    const projectLevelProfitAvailable =
      dimensions.selectedWbs === null &&
      dimensions.selectedCostCode === null;
    const actualProfit = projectLevelProfitAvailable
      ? subtractCostControlDecimals(actualRevenue, actualTotal)
      : null;
    const forecastProfit = projectLevelProfitAvailable
      ? subtractCostControlDecimals(forecastRevenue, forecastCost)
      : null;

    const approvedReversalBySource = new Map(
      projectVariations
        .filter((variation) => variation.reversesVariationId !== null)
        .map((variation) => [
          variation.reversesVariationId!,
          variation.id,
        ]),
    );
    const projectVariationRecords: EvidenceRecord[] =
      projectVariations.map((variation) => ({
        id: variation.id,
        number: variation.variationNumber,
        description: variation.description,
        reason: variation.reason,
        approvalDate: variation.approvedAt,
        valueDelta: variation.valueDelta,
        reversesVariationId: variation.reversesVariationId,
        reversalReason: variation.reversalReason,
        reversedByVariationId:
          approvedReversalBySource.get(variation.id) ?? null,
        financialContribution:
          variation.reversesVariationId !== null ||
          approvedReversalBySource.has(variation.id)
            ? new Prisma.Decimal(0)
            : variation.valueDelta,
      }));

    const wbsById = new Map(
      dimensions.wbsRows.map((row) => [row.id, row]),
    );
    const costCodeById = new Map(
      dimensions.costCodes.map((row) => [row.id, row]),
    );

    const dimensionBreakdown = [...dimensionMap.values()]
      .map((bucket) => {
        const wbs = bucket.wbsId
          ? wbsById.get(bucket.wbsId) ?? null
          : null;
        const costCode = bucket.costCodeId
          ? costCodeById.get(bucket.costCodeId) ?? null
          : null;
        return {
          wbs: wbs
            ? {
                id: wbs.id,
                wbsCode: wbs.wbsCode,
                wbsName: wbs.wbsName,
              }
            : null,
          costCode: costCode
            ? {
                id: costCode.id,
                costCode: costCode.costCode,
                costName: costCode.costName,
              }
            : null,
          allocationState:
            bucket.wbsId && bucket.costCodeId
              ? 'FULLY_ALLOCATED'
              : bucket.wbsId || bucket.costCodeId
                ? 'PARTIALLY_ALLOCATED'
                : 'UNALLOCATED',
          originalBudget: bucket.originalBudget,
          revisedBudget: bucket.revisedBudget,
          committedCost: {
            procurement: bucket.procurementCommitted,
            subcontract: bucket.subcontractCommitted,
            total: sumCostControlDecimals([
              bucket.procurementCommitted,
              bucket.subcontractCommitted,
            ]),
          },
          actualCost: {
            supplier: bucket.supplierActual,
            subcontract: bucket.subcontractActual,
            direct: bucket.directActual,
            total: sumCostControlDecimals([
              bucket.supplierActual,
              bucket.subcontractActual,
              bucket.directActual,
            ]),
          },
          paidCost: {
            supplier: bucket.supplierPaid,
            subcontract: bucket.subcontractPaid,
            total: sumCostControlDecimals([
              bucket.supplierPaid,
              bucket.subcontractPaid,
            ]),
          },
          remainingCommitment: {
            procurement: bucket.remainingProcurement,
            subcontract: bucket.remainingSubcontract,
            total: sumCostControlDecimals([
              bucket.remainingProcurement,
              bucket.remainingSubcontract,
            ]),
          },
          uncommittedEtc: bucket.uncommittedEtc,
          costToComplete: sumCostControlDecimals([
            bucket.remainingProcurement,
            bucket.remainingSubcontract,
            bucket.uncommittedEtc,
          ]),
          forecastCost: sumCostControlDecimals([
            bucket.supplierActual,
            bucket.subcontractActual,
            bucket.directActual,
            bucket.remainingProcurement,
            bucket.remainingSubcontract,
            bucket.uncommittedEtc,
          ]),
          variance: subtractCostControlDecimals(
            bucket.revisedBudget,
            sumCostControlDecimals([
              bucket.supplierActual,
              bucket.subcontractActual,
              bucket.directActual,
              bucket.remainingProcurement,
              bucket.remainingSubcontract,
              bucket.uncommittedEtc,
            ]),
          ),
        };
      })
      .sort((left, right) => {
        const leftWbs = left.wbs?.wbsCode ?? '~~~~';
        const rightWbs = right.wbs?.wbsCode ?? '~~~~';
        if (leftWbs !== rightWbs) {
          return leftWbs.localeCompare(rightWbs);
        }
        const leftCost = left.costCode?.costCode ?? '~~~~';
        const rightCost = right.costCode?.costCode ?? '~~~~';
        return leftCost.localeCompare(rightCost);
      });

    return {
      project,
      baseCurrencyCode: company.baseCurrencyCode,
      budgetBaseline: { original: budgetSelection.original !== null, current: budgetSelection.current !== null },
      filters: {
        wbs: dimensions.selectedWbs,
        costCode: dimensions.selectedCostCode,
        wbsIncludesDescendants: dimensions.selectedWbs !== null,
      },
      reportDimensions: {
        wbs: dimensions.wbsRows.map((row) => ({
          id: row.id,
          parentId: row.parentId,
          wbsCode: row.wbsCode,
          wbsName: row.wbsName,
        })),
        costCodes: dimensions.costCodes.map((row) => ({
          id: row.id,
          costCode: row.costCode,
          costName: row.costName,
        })),
      },
      totals: {
        originalBudget,
        revisedBudget,
        committedCost: {
          procurement: procurementCommitted,
          subcontract: subcontractCommitted,
          total: committedTotal,
        },
        actualCost: {
          supplier: supplierActual,
          subcontract: subcontractActual,
          direct: directActual,
          total: actualTotal,
        },
        paidCost: {
          supplier: supplierPaid,
          subcontract: subcontractPaid,
          total: paidTotal,
        },
        remainingCommitment: {
          procurement: remainingProcurement,
          subcontract: remainingSubcontract,
          total: remainingCommitmentTotal,
        },
        uncommittedEtc,
        costToComplete,
        forecastCost,
        variance,
        commercial: {
          allocationLevel: 'PROJECT',
          originalContractValue,
          approvedVariationValue,
          revisedContractValue,
          actualRevenue,
          cashReceived,
          forecastRevenue,
          actualProfit,
          forecastProfit,
          profitAvailableAtCurrentFilter: projectLevelProfitAvailable,
        },
      },
      currentForecast:
        currentForecast && this.hasPermissions(auth, 'cost.forecast.view')
          ? {
              id: currentForecast.id,
              versionNo: currentForecast.versionNo,
              forecastDate: currentForecast.forecastDate,
              approvedAt: currentForecast.approvedAt,
            }
          : null,
      dimensionBreakdown,
      sourceEvidence: {
        originalBudget: this.evidence(
          originalBudget,
          originalBudgetRecords,
          this.hasPermissions(auth, 'budget.revision.view'),
          'V0.3 Budget Revision',
          'First final-approved Budget Revision',
        ),
        revisedBudget: this.evidence(
          revisedBudget,
          revisedBudgetRecords,
          this.hasPermissions(auth, 'budget.revision.view'),
          'V0.3 Budget Revision',
          'Highest revisionNo final-approved Budget Revision',
        ),
        procurementCommitted: this.evidence(
          procurementCommitted,
          procurementRecords,
          this.hasPermissions(auth, 'procurement.po.view'),
          'V0.3 Purchase Order',
          'Latest final-approved revision per PO number unless that approved revision is cancelled',
        ),
        subcontractCommitted: this.evidence(
          subcontractCommitted,
          subcontractCommitmentRecords,
          this.hasPermissions(
            auth,
            'subcontracts.agreement.view',
            'subcontracts.variation.view',
            'subcontracts.work_order.view',
          ),
          'V0.5 Subcontract Agreement / Variation / Work Order',
          'Approved active Agreement original value plus approved non-reversed Variation deltas define the commitment ceiling; approved Work Orders allocate within that ceiling and never add a second commitment',
        ),
        supplierActual: this.evidence(
          supplierActual,
          supplierActualRecords,
          this.hasPermissions(
            auth,
            'finance.supplier_invoice.view',
          ),
          'V0.6 Supplier Invoice',
          'Final-approved Supplier Invoice item amount recognized on invoice date',
        ),
        subcontractActual: this.evidence(
          subcontractActual,
          subcontractActualRecords,
          this.hasPermissions(
            auth,
            'subcontracts.certification.view',
          ),
          'V0.5 Subcontract Certification',
          'Approved non-reversed certifiedGross recognized on certification approval date',
        ),
        directActual: this.evidence(
          directActual,
          directActualRecords,
          auth.permissions.some((permission) =>
            permission.startsWith('cost.direct_posting.'),
          ),
          'V0.7 Direct Cost Posting',
          'Final-approved Direct Cost Posting recognized on posting date; an approved linked reversal contributes the exact signed offset',
        ),
        paidCost: this.evidence(
          paidTotal,
          paidRecords,
          this.hasPermissions(auth, 'finance.payment.view'),
          'V0.6 Payment allocations',
          'Approved non-cancelled OUTBOUND allocations to Supplier Invoices or Subcontract Certifications on Payment date',
        ),
        remainingCommitment: this.evidence(
          remainingCommitmentTotal,
          remainingCommitmentRecords,
          false,
          'Derived Cost Control measure',
          'Current commitment less only canonically attributable recognized Actual, floored at zero. Mixed Procurement/Subcontract source identifiers remain sanitized at aggregate Cost Control scope.',
        ),
        remainingProcurement: this.evidence(
          remainingProcurement,
          remainingCommitmentRecords.filter(
            (record) => record.sourceType === 'PURCHASE_ORDER_LINE',
          ),
          this.hasPermissions(
            auth,
            'procurement.po.view',
            'finance.supplier_invoice.view',
          ),
          'V0.3 Purchase Order / V0.6 Supplier Invoice',
          'Current approved PO-line commitment less canonically linked approved Supplier Invoice Actual, floored at zero.',
        ),
        remainingSubcontract: this.evidence(
          remainingSubcontract,
          remainingCommitmentRecords.filter(
            (record) => record.sourceType === 'SUBCONTRACT_AGREEMENT',
          ),
          this.hasPermissions(
            auth,
            'subcontracts.agreement.view',
            'subcontracts.certification.view',
          ),
          'V0.5 Subcontract Agreement / Certification',
          'Current approved Agreement ceiling less approved non-reversed certifiedGross, floored at zero and retained as Unallocated where no lower-dimensional allocation exists.',
        ),
        uncommittedEtc: this.evidence(
          uncommittedEtc,
          forecastRecords,
          this.hasPermissions(auth, 'cost.forecast.view'),
          'V0.7 Cost Forecast',
          'Highest-version final-approved Forecast only; lines store Uncommitted ETC and never total Cost to Complete.',
        ),
        projectVariation: this.evidence(
          approvedVariationValue,
          projectVariationRecords,
          this.hasPermissions(auth, 'cost.variation.view'),
          'V0.7 Project Variation',
          'Approved original Project Variations contribute on approval date unless cancelled by an approved linked compensating reversal.',
        ),
        actualRevenue: this.evidence(
          actualRevenue,
          actualRevenueRecords,
          this.hasPermissions(auth, 'finance.client_invoice.view'),
          'V0.6 Client Invoice',
          'Final-approved Client Invoice total recognized on invoice date.',
        ),
        cashReceived: this.evidence(
          cashReceived,
          cashReceivedRecords,
          this.hasPermissions(auth, 'finance.payment.view'),
          'V0.6 INBOUND Payment',
          'Approved non-cancelled INBOUND Payment amount recognized on payment date.',
        ),
      },
      boundaries: {
        committedActualPaidSeparate: true,
        inventoryCreatesActualCost: false,
        sourceModulesRemainCanonical: true,
        syntheticDimensionalProration: false,
        financialAuthority: 'POSTGRESQL_PRISMA_DECIMAL',
        directCostPostingImplemented: true,
        forecastImplemented: true,
        projectVariationRevenueProfitImplemented: true,
        revenueProfitProjectLevelOnly: true,
        rpt009CostReportingImplemented: true,
        explicitUnallocatedReporting: true,
        parentWbsFilterIncludesDescendants: true,
      },
    };
  }

  private revisionContribution(
    revision:
      | {
          id: string;
          revisionNo: number;
          revisionNumber: string;
          lines: Array<{
            id: string;
            amount: Prisma.Decimal;
            wbsId: string | null;
            costCodeId: string | null;
          }>;
        }
      | null,
    measure: 'originalBudget' | 'revisedBudget',
    dimensions: DimensionContext,
    dimensionMap: Map<string, DimensionBucket>,
    records: EvidenceRecord[],
  ): Prisma.Decimal {
    if (!revision) return new Prisma.Decimal(0);
    const matchingLines = revision.lines.filter((line) =>
      this.matchesDimension(
        line.wbsId,
        line.costCodeId,
        dimensions,
      ),
    );
    if (matchingLines.length === 0) {
      return new Prisma.Decimal(0);
    }
    const amount = sumCostControlDecimals(
      matchingLines.map((line) => line.amount),
    );
    for (const line of matchingLines) {
      this.addDimension(
        dimensionMap,
        line.wbsId,
        line.costCodeId,
        measure,
        line.amount,
      );
    }
    records.push({
      id: revision.id,
      number: revision.revisionNumber,
      revisionNo: revision.revisionNo,
      amount,
    });
    return amount;
  }

  private dimensionContext(
    filters: CostControlFilters,
    wbsRows: DimensionContext['wbsRows'],
    costCodes: DimensionContext['costCodes'],
  ): DimensionContext {
    let selectedWbs: DimensionContext['selectedWbs'] = null;
    let allowedWbsIds: Set<string> | null = null;
    if (filters.wbsId) {
      const target = wbsRows.find((row) => row.id === filters.wbsId);
      if (!target) {
        throw new UnprocessableEntityException({
          code: 'COST_CONTROL_WBS_INVALID',
          detail:
            'Cost Control WBS filter must belong to the requested Project.',
        });
      }
      selectedWbs = {
        id: target.id,
        wbsCode: target.wbsCode,
        wbsName: target.wbsName,
      };
      allowedWbsIds = new Set([target.id]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const row of wbsRows) {
          if (
            row.parentId &&
            allowedWbsIds.has(row.parentId) &&
            !allowedWbsIds.has(row.id)
          ) {
            allowedWbsIds.add(row.id);
            changed = true;
          }
        }
      }
    }

    let selectedCostCode: DimensionContext['selectedCostCode'] = null;
    if (filters.costCodeId) {
      const target = costCodes.find(
        (row) => row.id === filters.costCodeId,
      );
      if (!target) {
        throw new UnprocessableEntityException({
          code: 'COST_CONTROL_COST_CODE_INVALID',
          detail:
            'Cost Control Cost Code filter must belong to the authenticated Company.',
        });
      }
      selectedCostCode = {
        id: target.id,
        costCode: target.costCode,
        costName: target.costName,
      };
    }

    return {
      wbsRows,
      costCodes,
      allowedWbsIds,
      costCodeId: filters.costCodeId ?? null,
      selectedWbs,
      selectedCostCode,
    };
  }

  private matchesDimension(
    wbsId: string | null,
    costCodeId: string | null,
    context: DimensionContext,
  ): boolean {
    if (
      context.allowedWbsIds &&
      (!wbsId || !context.allowedWbsIds.has(wbsId))
    ) {
      return false;
    }
    if (
      context.costCodeId &&
      costCodeId !== context.costCodeId
    ) {
      return false;
    }
    return true;
  }

  private emptyMeasures(): MeasureBucket {
    return {
      originalBudget: new Prisma.Decimal(0),
      revisedBudget: new Prisma.Decimal(0),
      procurementCommitted: new Prisma.Decimal(0),
      subcontractCommitted: new Prisma.Decimal(0),
      supplierActual: new Prisma.Decimal(0),
      subcontractActual: new Prisma.Decimal(0),
      directActual: new Prisma.Decimal(0),
      supplierPaid: new Prisma.Decimal(0),
      subcontractPaid: new Prisma.Decimal(0),
      remainingProcurement: new Prisma.Decimal(0),
      remainingSubcontract: new Prisma.Decimal(0),
      uncommittedEtc: new Prisma.Decimal(0),
    };
  }

  private addDimension(
    map: Map<string, DimensionBucket>,
    wbsId: string | null,
    costCodeId: string | null,
    field: MeasureKey,
    amount: Prisma.Decimal,
  ) {
    if (amount.equals(0)) return;
    const key =
      (wbsId ?? 'UNALLOCATED') +
      '|' +
      (costCodeId ?? 'UNALLOCATED');
    let bucket = map.get(key);
    if (!bucket) {
      bucket = {
        wbsId,
        costCodeId,
        ...this.emptyMeasures(),
      };
      map.set(key, bucket);
    }
    bucket[field] = sumCostControlDecimals([bucket[field], amount]);
  }

  private assertBaseCurrency(
    source: string,
    currencyCode: string | null,
    baseCurrencyCode: string,
  ) {
    if (currencyCode == null) {
      throw new UnprocessableEntityException({
        code: 'COST_CONTROL_CURRENCY_UNVERIFIED',
        detail: source + ' cannot be aggregated because its historical currency is unverified. No currency is inferred or converted.',
      });
    }
    if (currencyCode === baseCurrencyCode) return;
    throw new UnprocessableEntityException({
      code: 'COST_CONTROL_CURRENCY_UNSUPPORTED',
      detail:
        source +
        ' cannot be aggregated because its currency differs from the current Company base currency. V0.7 performs no FX conversion.',
    });
  }

  private hasPermissions(
    auth: AuthenticatedUserContext,
    ...permissions: string[]
  ): boolean {
    return permissions.every((permission) =>
      auth.permissions.includes(permission),
    );
  }

  private evidence(
    amount: Prisma.Decimal,
    records: EvidenceRecord[],
    revealRecords: boolean,
    canonicalOwner: string,
    recognitionRule: string,
  ) {
    return {
      canonicalOwner,
      recognitionRule,
      amount,
      recordCount: records.length,
      recordsVisible: revealRecords,
      ...(revealRecords ? { records } : {}),
    };
  }
}
