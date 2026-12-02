export type PaymentAction = 'edit' | 'submit' | 'approve' | 'reject' | 'cancel';
export type ReviewedPayment = { id: string; projectId: string; state: string; cancelledAt: string | null };
export function paymentActionContext(input: { projectId: string; paymentId: string; row: ReviewedPayment | undefined; fresh: boolean; busy: boolean; permissions: readonly string[] }, action: PaymentAction) {
  const {projectId, paymentId, row, fresh, busy, permissions} = input;
  if (!fresh || busy || !projectId || !paymentId || !row || row.id !== paymentId || row.projectId !== projectId) return false;
  if (!permissions.includes('finance.payment.view') || !permissions.includes('finance.payment.' + action)) return false;
  if (row.cancelledAt !== null) return false;
  if (action === 'edit' || action === 'submit') return row.state === 'DRAFT';
  if (action === 'approve' || action === 'reject') return row.state === 'SUBMITTED';
  return row.state === 'APPROVED';
}
