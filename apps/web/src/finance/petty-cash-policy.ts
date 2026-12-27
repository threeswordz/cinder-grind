export type FundKind = 'MAIN' | 'FIELD' | 'SITE';
export type RequestKind = 'LIMIT' | 'EXPENSE' | 'TOP_UP' | 'RETURN';
export type RequestState = 'SUBMITTED' | 'REVIEWED' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'PAID' | 'RECEIVED';
export type PettyCashAction = 'review' | 'approve' | 'reject' | 'cancel' | 'pay' | 'receive';
export const fundLabel: Readonly<Record<FundKind, string>> = { MAIN: 'Main fund', FIELD: 'Field-central fund', SITE: 'Site fund' };
export const kindLabel: Readonly<Record<RequestKind, string>> = { LIMIT: 'Limit change', EXPENSE: 'Expense claim', TOP_UP: 'Top-up', RETURN: 'Return to main fund' };
export const actionLabel: Readonly<Record<PettyCashAction, string>> = { review: 'Confirm review', approve: 'Approve', reject: 'Reject', cancel: 'Cancel request',
  pay: 'Record payment', receive: 'Record cash received' };
export type Actor = { userId: string; permissions: readonly string[] };
export type FundFacts = { kind: FundKind; custodianUserId: string; limitAmount: string | null; balance: string; holdsMainFund: boolean };
export type RequestFacts = { kind: RequestKind; state: RequestState; needsReview: boolean; requestedBy: { id: string }; reviewedBy: { id: string } | null };
const can = (actor: Actor, name: string) => actor.permissions.includes('finance.petty_cash.view') && actor.permissions.includes('finance.petty_cash.' + name);

export const requestLabel = (fund: FundKind, kind: RequestKind) => fund === 'MAIN' && kind === 'RETURN' ? 'Pay surplus into the bank' : kindLabel[kind];
export const stepLabel = (fund: FundKind, kind: RequestKind, action: PettyCashAction) => fund === 'MAIN' && kind === 'RETURN' && action === 'receive' ? 'Record bank deposit' : actionLabel[action];
export function stateLabel(row: Pick<RequestFacts, 'kind' | 'state' | 'needsReview'>, fund?: FundKind): string {
  if (fund === 'MAIN' && row.kind === 'RETURN' && row.state === 'SUBMITTED') return 'To be paid into the bank';
  if (fund === 'MAIN' && row.kind === 'RETURN' && row.state === 'RECEIVED') return 'Paid into the bank';
  if (row.state === 'SUBMITTED' && row.kind === 'RETURN') return 'Waiting for the main fund to confirm the cash';
  if (row.state === 'SUBMITTED') return row.needsReview ? 'Waiting for project manager review' : 'Waiting for approval';
  if (row.state === 'APPROVED') return row.kind === 'EXPENSE' ? 'Approved, waiting for payment' : row.kind === 'TOP_UP' ? 'Approved, waiting for cash' : 'Approved';
  return { REVIEWED: 'Reviewed, waiting for approval', REJECTED: 'Rejected', CANCELLED: 'Cancelled', PAID: 'Paid', RECEIVED: row.kind === 'RETURN' ? 'Returned to main fund' : 'Cash received' }[row.state];
}
// Display only; the server applies the same route again.
export function requestKinds(fund: FundFacts, actor: Actor): RequestKind[] {
  const custodian = fund.custodianUserId === actor.userId && can(actor, 'request'), kinds: RequestKind[] = [];
  if (custodian && fund.limitAmount !== null) kinds.push('EXPENSE', 'TOP_UP', ...(/[1-9]/.test(fund.balance) && (fund.kind !== 'MAIN' || can(actor, 'approve')) ? ['RETURN' as const] : []));
  if (fund.kind === 'SITE' ? can(actor, 'review') : custodian) kinds.push('LIMIT');
  return kinds;
}
export function requestActions(fund: FundFacts, row: RequestFacts, actor: Actor): PettyCashAction[] {
  const own = row.requestedBy.id === actor.userId, custodian = fund.custodianUserId === actor.userId, actions: PettyCashAction[] = [];
  const waiting = row.state === 'SUBMITTED' || row.state === 'REVIEWED', review = row.state === 'SUBMITTED' && row.needsReview;
  if (review && !own && can(actor, 'review')) actions.push('review');
  if (row.kind === 'RETURN' && row.state === 'SUBMITTED' && (fund.kind === 'MAIN' ? custodian && can(actor, 'approve') : !own && fund.holdsMainFund) && can(actor, 'request')) actions.push('receive');
  if (waiting && !review && row.kind !== 'RETURN' && can(actor, 'approve') && (!own || fund.kind === 'MAIN' && custodian) && row.reviewedBy?.id !== actor.userId) actions.push('approve');
  if (row.state === 'APPROVED' && custodian && can(actor, 'request')) {
    if (row.kind === 'EXPENSE') actions.push('pay');
    if (row.kind === 'TOP_UP') actions.push('receive');
  }
  if (waiting && !own && (can(actor, 'approve') || review && can(actor, 'review'))) actions.push('reject');
  if (own && (waiting || row.state === 'APPROVED' && row.kind !== 'LIMIT')) actions.push('cancel');
  return actions;
}
export const isMoney = (value: string) => /^\d{1,16}(\.\d{1,2})?$/.test(value) && /[1-9]/.test(value);
export type StepForm = { amount: string; date: string; recipientName: string; voucher: string; receipt: string; missingReason: string; noReceipt: boolean; reason: string };
export const emptyStep: StepForm = { amount: '', date: '', recipientName: '', voucher: '', receipt: '', missingReason: '', noReceipt: false, reason: '' };
export function stepBody(action: PettyCashAction, expectedVersion: number, form: StepForm): Record<string, unknown> | null {
  if (action === 'review' || action === 'approve') return { expectedVersion };
  if (action === 'reject' || action === 'cancel') return form.reason.trim() ? { expectedVersion, reason: form.reason.trim() } : null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return null;
  if (action === 'receive') return { expectedVersion, date: form.date };
  if (!isMoney(form.amount) || !form.recipientName.trim() || !form.voucher || !form.receipt || form.noReceipt && !form.missingReason.trim()) return null;
  return { expectedVersion, date: form.date, amount: form.amount, recipientName: form.recipientName.trim(),
    ...(form.noReceipt ? { receiptMissingReason: form.missingReason.trim() } : {}),
    evidence: [{ kind: 'SIGNED_VOUCHER', documentId: form.voucher }, { kind: form.noReceipt ? 'EXPENSE_CERTIFICATE' : 'RECIPIENT_RECEIPT', documentId: form.receipt }] };
}
