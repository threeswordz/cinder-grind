export type Recovery = 'FIRST_BILL' | 'INSTALMENTS';
export type AdvanceAction = 'confirm' | 'cancel' | 'pay' | 'apply' | 'refund-due' | 'refund';
export type AdvanceFacts = { state: 'REQUESTED' | 'CONFIRMED' | 'CANCELLED'; requestedBy: { id: string }; paid: boolean; remainingAmount: string; refundDueReason: string | null;
  recovery: Recovery; payment: { state: string; supplierAllocations: readonly unknown[] } | null };
export const recoveryLabel: Readonly<Record<Recovery, string>> = { FIRST_BILL: 'Deduct from the first bill', INSTALMENTS: 'Deduct by instalments under the agreement' };
export const actionLabel: Readonly<Record<AdvanceAction, string>> = { confirm: 'Confirm agreement', cancel: 'Close deposit request', pay: 'Prepare payment', apply: 'Deduct from a bill',
  'refund-due': 'Ask supplier for a refund', refund: 'Record refund received' };
export const evidenceKinds = (withOrder: boolean) => withOrder ? ['DEPOSIT_REQUEST'] : ['QUOTATION', 'DEPOSIT_REQUEST', 'AGREEMENT'];
export const evidenceLabel: Readonly<Record<string, string>> = { QUOTATION: 'Supplier quotation', DEPOSIT_REQUEST: 'Deposit request or invoice', AGREEMENT: 'Purchase agreement evidence', REFUND_PROOF: 'Refund evidence' };
const open = (row: AdvanceFacts) => row.payment !== null && ['DRAFT', 'SUBMITTED', 'APPROVED'].includes(row.payment.state);
const isMoney = (value: string) => /^\d{1,16}(\.\d{1,2})?$/.test(value) && hasMoney(value);
const hasMoney = (value: string) => /[1-9]/.test(value);

export function advanceStatus(row: AdvanceFacts): string {
  if (row.state === 'CANCELLED') return 'Closed';
  if (row.state === 'REQUESTED') return 'Waiting for agreement confirmation';
  if (row.paid) return !hasMoney(row.remainingAmount) ? 'Fully used' : row.refundDueReason ? 'Refund being followed up' : 'Paid, waiting for deduction';
  if (!row.payment) return 'Ready for payment';
  return { DRAFT: 'Payment drafted', SUBMITTED: 'Payment waiting for approval' }[row.payment.state] ?? 'Payment failed, pay again or close';
}
// Display only; the server applies the same rules again.
export function advanceActions(row: AdvanceFacts, user: { id: string; permissions: readonly string[] }): AdvanceAction[] {
  const can = (name: string) => user.permissions.includes('finance.advance.view') && user.permissions.includes('finance.advance.' + name), own = row.requestedBy.id === user.id;
  const actions: AdvanceAction[] = [], left = row.paid && hasMoney(row.remainingAmount);
  if (row.state === 'REQUESTED' && !own && can('confirm')) actions.push('confirm');
  if (row.state === 'CONFIRMED' && !open(row) && can('manage') && ['finance.payment.view', 'finance.payment.create'].every(code => user.permissions.includes(code))) actions.push('pay');
  if (left && can('manage')) actions.push('apply', 'refund', ...(row.refundDueReason ? [] : ['refund-due' as const]));
  if (row.state !== 'CANCELLED' && !open(row) && (own || can('confirm'))) actions.push('cancel');
  return actions;
}
export type StepForm = { date: string; method: string; invoiceId: string; amount: string; reason: string; proof: string };
export const emptyStep: StepForm = { date: '', method: '', invoiceId: '', amount: '', reason: '', proof: '' };
export function advanceBody(action: AdvanceAction, row: { version: number; recovery: Recovery }, form: StepForm): Record<string, unknown> | null {
  const base = { expectedVersion: row.version }, reason = form.reason.trim(), dated = /^\d{4}-\d{2}-\d{2}$/.test(form.date);
  if (action === 'confirm') return base;
  if (action === 'cancel' || action === 'refund-due') return reason ? { ...base, reason } : null;
  if (action === 'pay') return dated && form.method.trim() ? { ...base, date: form.date, paymentMethod: form.method.trim() } : null;
  if (action === 'apply') return !form.invoiceId ? null : row.recovery === 'FIRST_BILL' ? { ...base, invoiceId: form.invoiceId } : isMoney(form.amount) ? { ...base, invoiceId: form.invoiceId, amount: form.amount } : null;
  return dated && isMoney(form.amount) && form.proof ? { ...base, date: form.date, amount: form.amount, evidence: [{ kind: 'REFUND_PROOF', documentId: form.proof }] } : null;
}
