// XP source-demand authorization: a status alone is not approval ancestry.
export type XpPurchaseRequestApproval = Readonly<{
  id: string;
  companyId: string;
  entityType: string;
  entityId: string;
  approvalState: string;
  completedAt: Date | null;
}>;

export type XpPurchaseRequestSource = Readonly<{
  id: string;
  companyId: string;
  approvalInstanceId: string | null;
  cancelledAt: Date | null;
  approvalInstance: XpPurchaseRequestApproval | null;
}>;

export const xpPrApprovalSelect = {
  id: true, companyId: true, entityType: true, entityId: true, approvalState: true, completedAt: true,
} as const;

// Do not require a historical workflow to remain active, or infer new approval
// authority from current role codes. Match the persisted approval to its source.
export function hasXpApprovedDemand(source: XpPurchaseRequestSource, companyId: string): boolean {
  const approval = source.approvalInstance;
  return Boolean(companyId && source.id && source.companyId === companyId &&
    source.cancelledAt === null && source.approvalInstanceId && approval &&
    approval.id === source.approvalInstanceId && approval.companyId === companyId &&
    approval.entityType === 'PURCHASE_REQUEST' && approval.entityId === source.id &&
    approval.approvalState === 'APPROVED' && approval.completedAt instanceof Date &&
    Number.isFinite(approval.completedAt.getTime()));
}
