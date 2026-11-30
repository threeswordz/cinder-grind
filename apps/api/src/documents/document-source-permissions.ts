// Existing owning-target permissions, shared by source and Project document paths.
// Project/WBS/Activity remain unclassified. PO evidence requires its owning record.
export const DOCUMENT_SOURCE_VIEW_PERMISSIONS: Readonly<Record<string, string>> = {
  BOQ: 'budget.boq.view',
  BUDGET_REVISION: 'budget.revision.view',
  CUSTOMER_BOQ: 'budget.customer.view',
  PURCHASE_ORDER: 'procurement.po.view',
  GOODS_RECEIPT: 'inventory.receipt.view',
  RECEIVING_DELIVERY: 'inventory.receiving.view',
  MATERIAL_RESERVATION: 'inventory.reservation.view',
  MATERIAL_ISSUE: 'inventory.issue.view',
  MATERIAL_REQUEST: 'inventory.material_request.view',
  MATERIAL_RETURN: 'inventory.return.view',
  STOCK_TRANSFER: 'inventory.transfer.view',
  TRANSFER_RECEIPT: 'inventory.transfer.receipt_view',
  SUPPLIER_INVOICE: 'finance.supplier_invoice.view',
  CLIENT_INVOICE: 'finance.client_invoice.view',
  PAYMENT: 'finance.payment.view',
  SUBCONTRACT_AGREEMENT: 'subcontracts.agreement.view',
  SUBCONTRACT_WORK_ORDER: 'subcontracts.work_order.view',
  SUBCONTRACT_CLAIM: 'subcontracts.claim.view',
  SUBCONTRACT_CERTIFICATION: 'subcontracts.certification.view',
  SUBCONTRACT_VARIATION: 'subcontracts.variation.view',
};

export function documentSourcePermissions(entityType: string): readonly string[] {
  // DEC-054: BOQ-linked files may contain monetary or buffered quantities.
  // Never treat unclassified old PDFs as safe quantity-only documents.
  if (entityType === 'CUSTOMER_BOQ') return ['budget.customer.view','budget.boq.view','budget.revision.view','budget.cost.full_view'];
  if (entityType === 'BOQ' || entityType === 'BUDGET_REVISION')
    return [DOCUMENT_SOURCE_VIEW_PERMISSIONS[entityType]!, 'budget.cost.full_view'];
  const required = DOCUMENT_SOURCE_VIEW_PERMISSIONS[entityType];
  return required ? [required] : [];
}

/**
 * Private HR attachment links are never a generic Project/WBS/transaction
 * document entitlement. A mixed Project/source alias must not expose metadata
 * or bytes even if the actor owns the Project or has documents.* permissions.
 * Dedicated HR routes (HR Company/category authorization) are the only path.
 */
export function isHrPrivateDocumentSource(entityType: string): boolean {
  return typeof entityType === 'string' && entityType.toUpperCase().startsWith('HR_');
}

/** XP root documents are never generic Project or transaction documents.
 * The future dedicated root path must authorize the entire pinned PO scope. */
export function isXpRootDocumentSource(entityType: string): boolean {
  return typeof entityType === 'string' && ['XP_DELIVERY_ROOT','XP_PO_DISPATCH_EVIDENCE'].includes(entityType.toUpperCase());
}
