// Same list as the server. An unknown kind is refused there and shown here by its code.
export const movementLabel: Readonly<Record<string, string>> = {
  PETTY_CASH_DRAWN: 'Cash drawn from the bank for the main fund', PETTY_CASH_BANKED: 'Surplus cash paid into the bank', PETTY_CASH_SUPPLIED: 'Cash handed to a site or field fund',
  PETTY_CASH_RETURNED: 'Cash returned to the main fund', PETTY_CASH_EXPENSE: 'Petty cash expense', REIMBURSEMENT_TRANSFER: 'Staff reimbursement by transfer', REIMBURSEMENT_CASH: 'Staff reimbursement in cash',
  REIMBURSEMENT_FAILED: 'Failed reimbursement transfer', DEPOSIT_PAID: 'Supplier deposit paid', DEPOSIT_DEDUCTED: 'Supplier deposit deducted from a bill', DEPOSIT_REFUNDED: 'Supplier deposit returned',
  SUBCONTRACTOR_PAID: 'Subcontractor payment', SALARY_PAID: 'Salary transfer',
  INCOME_SCRAP_BANK: 'Scrap or surplus: money into the bank', INCOME_SCRAP_CASH: 'Scrap or surplus: cash received', INCOME_SCRAP_TAX: 'Scrap or surplus: tax the payer withheld', INCOME_SCRAP_BANK_BACK: 'Scrap or surplus: bank money that went back', INCOME_SCRAP_TAX_BACK: 'Scrap or surplus: withheld tax that went back',
  INCOME_RENTAL_BANK: 'Rental: money into the bank', INCOME_RENTAL_CASH: 'Rental: cash received', INCOME_RENTAL_TAX: 'Rental: tax the payer withheld', INCOME_RENTAL_BANK_BACK: 'Rental: bank money that went back', INCOME_RENTAL_TAX_BACK: 'Rental: withheld tax that went back',
  INCOME_ASSET_BANK: 'Old asset sale: money into the bank', INCOME_ASSET_CASH: 'Old asset sale: cash received', INCOME_ASSET_TAX: 'Old asset sale: tax the payer withheld', INCOME_ASSET_BANK_BACK: 'Old asset sale: bank money that went back', INCOME_ASSET_TAX_BACK: 'Old asset sale: withheld tax that went back',
  INCOME_SERVICE_BANK: 'Other service: money into the bank', INCOME_SERVICE_CASH: 'Other service: cash received', INCOME_SERVICE_TAX: 'Other service: tax the payer withheld', INCOME_SERVICE_BANK_BACK: 'Other service: bank money that went back', INCOME_SERVICE_TAX_BACK: 'Other service: withheld tax that went back',
  BORROWING_DIRECTOR_BANK: 'Loan from a director: money into the bank', BORROWING_DIRECTOR_CASH: 'Loan from a director: cash received', BORROWING_DIRECTOR_BANK_BACK: 'Loan from a director: bank money that went back',
  BORROWING_LENDER_BANK: 'Loan from a finance company: money into the bank', BORROWING_LENDER_CASH: 'Loan from a finance company: cash received', BORROWING_LENDER_BANK_BACK: 'Loan from a finance company: bank money that went back',
  BORROWING_PERSON_BANK: 'Loan from an individual: money into the bank', BORROWING_PERSON_CASH: 'Loan from an individual: cash received', BORROWING_PERSON_BANK_BACK: 'Loan from an individual: bank money that went back' };
export const kindName = (kind: string) => movementLabel[kind] ?? kind;
export type Status = 'POSTED' | 'ON_SHEET' | 'READY' | 'HELD';
export const statusLabel: Readonly<Record<Status, string>> = { POSTED: 'In the accounts', ON_SHEET: 'Waiting for approval', READY: 'Ready', HELD: 'On hold' };
export const holdLabel: Readonly<Record<string, string>> = { PERIOD_CLOSED: 'The period is closed.', NO_RULE: 'No approved account rule covers this date.', ACCOUNT_INACTIVE: 'An account in the rule is no longer in use.' };

export type Actor = { id: string; permissions: readonly string[] };
const can = (actor: Actor, name: string) => ['accounting.entry.view', 'projects.access_all', 'accounting.entry.' + name].every(code => actor.permissions.includes(code));
export const canPrepare = (actor: Actor) => can(actor, 'prepare');
/** Display only. The server and the database refuse a self-approval again. */
export const canDecide = (actor: Actor, row: { state: string; preparedBy: { id: string } }) => row.state === 'PREPARED' && can(actor, 'approve') && row.preparedBy.id !== actor.id;
export const waitsForOther = (actor: Actor, row: { state: string; preparedBy: { id: string } }) => row.state === 'PREPARED' && row.preparedBy.id === actor.id;

// Whole satang. Amounts from the server are never negative here.
const satang = (text: string) => { const match = /^(\d{1,16})(?:\.(\d{1,2}))?$/.exec(text); return match ? BigInt(match[1]! + (match[2] ?? '').padEnd(2, '0')) : null; };
const baht = (value: bigint) => { const text = value.toString().padStart(3, '0'); return text.slice(0, -2) + '.' + text.slice(-2); };
/** Exact total, or null if any amount is not exact. */
export function total(rows: ReadonlyArray<{ amount: string }>): string | null {
  let sum = 0n;
  for (const row of rows) { const value = satang(row.amount); if (value === null) return null; sum += value; }
  return baht(sum);
}
export function thb(amount: string | null): string {
  const value = amount === null ? null : satang(amount);
  if (value === null) return 'Amount unavailable';
  const [whole, part] = baht(value).split('.');
  return 'THB ' + whole!.replace(/\B(?=(\d{3})+$)/g, ',') + '.' + part;
}
export const statusCount = (rows: ReadonlyArray<{ status: Status }>, status: Status) => rows.filter(row => row.status === status).length;
export type RuleForm = { kind: string; effectiveFrom: string; debitAccountId: string; creditAccountId: string; reference: string };
export const emptyRule: RuleForm = { kind: '', effectiveFrom: '', debitAccountId: '', creditAccountId: '', reference: '' };
/** Nothing is suggested or filled in: every account is a person's choice. */
export function ruleBody(form: RuleForm): RuleForm | null {
  return form.kind && /^\d{4}-\d{2}-\d{2}$/.test(form.effectiveFrom) && form.debitAccountId && form.creditAccountId && form.debitAccountId !== form.creditAccountId && form.reference.trim() ? { ...form, reference: form.reference.trim() } : null;
}
/** Changes whenever something was refused, so a corrected or repeated proposal is not mistaken for a resend. */
export const refusedIds = (rows: ReadonlyArray<{ id: string; state: string }>, state: string) => rows.filter(row => row.state === state).map(row => row.id).sort().join();
