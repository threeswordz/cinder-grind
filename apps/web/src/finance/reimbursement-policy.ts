export type ClaimState = 'SUBMITTED' | 'REVIEWED' | 'APPROVED' | 'PAID' | 'RECEIVED' | 'REJECTED' | 'CANCELLED';
export type ClaimAction = 'review' | 'approve' | 'pay' | 'receive' | 'fail' | 'reject' | 'cancel';
export type ClaimFacts = { state: ClaimState; needsReview: boolean; claimant: { id: string }; reviewedBy: { id: string } | null; paymentMethod: string | null };
export const claimActionLabel: Readonly<Record<ClaimAction, string>> = { review: 'Confirm site check', approve: 'Approve claim', pay: 'Record payment', receive: 'Confirm money received', fail: 'Record failed transfer', reject: 'Reject claim', cancel: 'Withdraw claim' };
export const claimEvidence: Readonly<Record<string, string>> = { RECEIPT: 'Receipt or tax invoice', PAYMENT_PROOF: 'Proof that you paid', PRIOR_APPROVAL: 'Earlier approval, if any', TRANSFER_SLIP: 'Transfer slip', SIGNED_VOUCHER: 'Signed payment voucher',
  RECIPIENT_RECEIPT: 'Recipient receipt', FAILURE_PROOF: 'Evidence of the failed transfer' };
export function claimStatus(row: ClaimFacts): string {
  if (row.state === 'SUBMITTED') return row.needsReview ? 'Waiting for site check' : 'Waiting for approval';
  return { REVIEWED: 'Waiting for approval', APPROVED: 'Approved, to be paid', PAID: row.paymentMethod === 'CASH' ? 'Paid in cash' : 'Transferred, waiting for confirmation', RECEIVED: 'Paid and received', REJECTED: 'Rejected', CANCELLED: 'Withdrawn' }[row.state];
}
// Display only; the server applies the same rules again.
export function claimActions(row: ClaimFacts, user: { id: string; permissions: readonly string[] }): ClaimAction[] {
  const can = (name: string) => user.permissions.includes('finance.reimbursement.' + name), own = row.claimant.id === user.id, actions: ClaimAction[] = [];
  const checking = row.state === 'SUBMITTED' && row.needsReview, deciding = row.state === 'REVIEWED' || row.state === 'SUBMITTED' && !row.needsReview;
  if (checking && !own && can('review')) actions.push('review', 'reject');
  if (deciding && !own && can('approve')) actions.push(...(row.reviewedBy?.id === user.id ? [] : ['approve' as const]), 'reject');
  // Owner decision D5: someone else records the money paid to the claimant.
  if (row.state === 'APPROVED' && !own && can('pay')) actions.push('pay');
  if (row.state === 'PAID' && row.paymentMethod === 'TRANSFER') actions.push(...(own ? ['receive' as const] : []), ...(can('pay') ? ['fail' as const] : []));
  if (own && ['SUBMITTED', 'REVIEWED', 'APPROVED'].includes(row.state)) actions.push('cancel');
  return actions;
}
export type ClaimStep = { method: 'TRANSFER' | 'CASH' | ''; date: string; reference: string; reason: string; files: Readonly<Record<string, string>> };
export const emptyClaimStep: ClaimStep = { method: '', date: '', reference: '', reason: '', files: {} };
export const stepFiles = (action: ClaimAction, method: string) => action === 'fail' ? ['FAILURE_PROOF'] : action !== 'pay' ? [] : method === 'CASH' ? ['SIGNED_VOUCHER', 'RECIPIENT_RECEIPT'] : method === 'TRANSFER' ? ['TRANSFER_SLIP'] : [];
export function claimStepBody(action: ClaimAction, version: number, form: ClaimStep): Record<string, unknown> | null {
  const kinds = stepFiles(action, form.method), base = { expectedVersion: version, ...(kinds.length ? { evidence: kinds.map(kind => ({ kind, documentId: form.files[kind] })) } : {}) };
  if (kinds.some(kind => !form.files[kind])) return null;
  if (['reject', 'cancel', 'fail'].includes(action)) return form.reason.trim() ? { ...base, reason: form.reason.trim() } : null;
  if (action !== 'pay') return base;
  if (!form.method || !/^\d{4}-\d{2}-\d{2}$/.test(form.date) || form.method === 'TRANSFER' && !form.reference.trim()) return null;
  return { ...base, method: form.method, date: form.date, ...(form.reference.trim() ? { reference: form.reference.trim() } : {}) };
}
