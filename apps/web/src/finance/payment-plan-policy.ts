export type PlanState = 'PREPARED' | 'CONFIRMED' | 'RECORDED' | 'APPROVED' | 'CANCELLED';
export type PlanAction = 'confirm' | 'record' | 'approve' | 'cancel';
type Ref = { id: string } | null;
export type PlanFacts = { state: PlanState; preparedBy: { id: string }; confirmedBy: Ref; recordedBy: Ref; instalments: readonly { payment: { state: string } | null }[] };
type User = { id: string; permissions: readonly string[] };
export const planStatus: Readonly<Record<PlanState, string>> = { PREPARED: 'Waiting for agreement confirmation', CONFIRMED: 'Confirmed, to be checked and recorded', RECORDED: 'Waiting for approval', APPROVED: 'Approved', CANCELLED: 'Closed' };
export const planActionLabel: Readonly<Record<PlanAction, string>> = { confirm: 'Confirm agreement', record: 'Check and record plan', approve: 'Approve plan', cancel: 'Close plan' };
export const planEvidence: Readonly<Record<string, string>> = { CONTRACT: 'Contract, purchase order or agreement', CREDITOR_CONFIRMATION: 'Supplier or subcontractor confirmation of the instalments' };
const can = (user: User, name: string) => user.permissions.includes('finance.payment_plan.' + name);
const live = (item: { payment: { state: string } | null }, states: readonly string[]) => states.includes(item.payment?.state ?? '');
// Display only; the server applies the same rules again.
export function planActions(row: PlanFacts, user: User): PlanAction[] {
  const actions: PlanAction[] = [], people = [row.preparedBy.id, row.confirmedBy?.id, row.recordedBy?.id];
  if (row.state === 'PREPARED' && can(user, 'confirm') && row.preparedBy.id !== user.id) actions.push('confirm');
  if (row.state === 'CONFIRMED' && can(user, 'manage') && row.confirmedBy?.id !== user.id) actions.push('record');
  if (row.state === 'RECORDED' && can(user, 'approve') && !people.includes(user.id)) actions.push('approve');
  if (row.state !== 'CANCELLED' && (row.preparedBy.id === user.id || can(user, 'confirm') || can(user, 'approve')) && !row.instalments.some(item => live(item, ['DRAFT', 'SUBMITTED']))) actions.push('cancel');
  return actions;
}
export const canPay = (row: PlanFacts, item: PlanFacts['instalments'][number], user: User) => row.state === 'APPROVED' && can(user, 'manage') && ['finance.payment.view', 'finance.payment.create'].every(code => user.permissions.includes(code)) && !live(item, ['DRAFT', 'SUBMITTED', 'APPROVED']);
export function instalmentStatus(item: { dueDate: string; payment: { state: string } | null }, today: string): string {
  const paid = { APPROVED: 'Paid', SUBMITTED: 'Payment waiting for approval', DRAFT: 'Payment drafted' }[item.payment?.state ?? ''];
  return paid ?? (item.payment ? 'Payment failed, pay again' : item.dueDate.slice(0, 10) < today ? 'Overdue' : 'Not paid yet');
}
/** Whole satang, so totals never drift. */
export function satang(value: string): bigint | null {
  const match = /^(\d{1,16})(?:\.(\d{1,2}))?$/.exec(value.trim());
  return match ? BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0')) : null;
}
export type Part = { amount: string; dueDate: string };
/** What is wrong with the instalments, or null when they can be sent. */
export function partsProblem(parts: readonly Part[], unpaid: string): string | null {
  if (parts.length < 2) return 'Enter at least two instalments.';
  if (parts.some(part => !(satang(part.amount) ?? 0n) || !/^\d{4}-\d{2}-\d{2}$/.test(part.dueDate))) return 'Enter an amount and due date for every instalment.';
  if (parts.some((part, i) => i > 0 && part.dueDate <= parts[i - 1]!.dueDate)) return 'Each due date must be later than the one before.';
  const left = satang(unpaid)! - parts.reduce((sum, part) => sum + satang(part.amount)!, 0n), size = left < 0n ? -left : left;
  return left === 0n ? null : 'The instalments are THB ' + size / 100n + '.' + String(size % 100n).padStart(2, '0') + (left > 0n ? ' less' : ' more') + ' than the unpaid amount.';
}
