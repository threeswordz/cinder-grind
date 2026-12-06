import { createHash } from 'node:crypto';

type Money = { toString(): string };
type Allocation = { id: string; allocatedAmount: Money };
export type PaymentReview = {
  id: string; companyId: string; projectId: string; paymentNumber: string;
  paymentDirection: string; state: string; currencyCode: string; amount: Money;
  paymentDate: Date; updatedAt: Date; paymentMethod: string | null; reference: string | null;
  supplierId: string | null; customerId: string | null; subcontractorId: string | null;
  createdByUserId: string; approvalInstanceId: string | null; cancelledAt: Date | null;
  supplierAllocations: readonly (Allocation & { supplierInvoice: { id: string; state: string; totalAmount: Money } })[];
  clientAllocations: readonly (Allocation & { clientInvoice: { id: string; state: string; totalAmount: Money } })[];
  subcontractAllocations: readonly (Allocation & { subcontractCertification: { id: string; state: string; netCertifiedAmount: Money | null; reversedAt: Date | null } })[];
  approvalInstance: { approvalState: string; currentStepNo: number | null; actions: readonly { id: string; action: string; actionAt: Date; actionByUser: { id: string }; approvalStep: { id: string; stepNo: number } }[] } | null;
};
const money = (v: Money | null) => v === null ? null : v.toString();
const ordered = (rows: unknown[][]) => rows.sort((a,b) => String(a[0]).localeCompare(String(b[0])));
export function paymentReviewPin(p: PaymentReview): string {
  return createHash('sha256').update(JSON.stringify([
    'PAYMENT_REVIEW_V1', p.id,p.companyId,p.projectId,p.paymentNumber,p.paymentDirection,p.state,p.currencyCode,money(p.amount),p.paymentDate,p.updatedAt,p.paymentMethod,p.reference,p.supplierId,p.customerId,p.subcontractorId,p.createdByUserId,p.approvalInstanceId,p.cancelledAt,
    ordered(p.supplierAllocations.map(a=>[a.id,money(a.allocatedAmount),a.supplierInvoice.id,a.supplierInvoice.state,money(a.supplierInvoice.totalAmount)])),
    ordered(p.clientAllocations.map(a=>[a.id,money(a.allocatedAmount),a.clientInvoice.id,a.clientInvoice.state,money(a.clientInvoice.totalAmount)])),
    ordered(p.subcontractAllocations.map(a=>[a.id,money(a.allocatedAmount),a.subcontractCertification.id,a.subcontractCertification.state,money(a.subcontractCertification.netCertifiedAmount),a.subcontractCertification.reversedAt])),
    p.approvalInstance && [p.approvalInstance.approvalState,p.approvalInstance.currentStepNo,p.approvalInstance.actions.map(a=>[a.id,a.action,a.actionAt,a.actionByUser.id,a.approvalStep.id,a.approvalStep.stepNo])],
  ])).digest('hex');
}
// Preserve every historical unpinned action hash; pinned requests are distinct.
export function paymentReviewReplayPayload(payload: unknown[], expectedReviewPin?: string): unknown[] {
  return expectedReviewPin === undefined ? payload : [...payload, 'PAYMENT_REVIEW_V1', expectedReviewPin];
}
