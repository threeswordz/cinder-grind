import { Prisma } from '@prisma/client';

import { exactFields, stepDigest } from '../finance/finance-step';
import { financeDate, financeNullableString, financeString, financeUuid } from '../finance/finance-validation';
import { chequeInvalid as invalid } from '../finance/payment-cheque-contract';

// ACC-01, #469: supplier and client invoices keep their own approved route. Every other finance
// movement needs account rules that two people agreed. Nothing here has a default account.
export const ledgerKinds = ['PETTY_CASH_DRAWN', 'PETTY_CASH_BANKED', 'PETTY_CASH_SUPPLIED', 'PETTY_CASH_RETURNED', 'PETTY_CASH_EXPENSE', 'REIMBURSEMENT_TRANSFER', 'REIMBURSEMENT_CASH',
  'REIMBURSEMENT_FAILED', 'DEPOSIT_PAID', 'DEPOSIT_DEDUCTED', 'DEPOSIT_REFUNDED', 'SUBCONTRACTOR_PAID', 'SALARY_PAID',
  'INCOME_SCRAP_BANK', 'INCOME_SCRAP_CASH', 'INCOME_SCRAP_TAX', 'INCOME_SCRAP_BANK_BACK', 'INCOME_SCRAP_TAX_BACK', 'INCOME_RENTAL_BANK', 'INCOME_RENTAL_CASH', 'INCOME_RENTAL_TAX', 'INCOME_RENTAL_BANK_BACK', 'INCOME_RENTAL_TAX_BACK',
  'INCOME_ASSET_BANK', 'INCOME_ASSET_CASH', 'INCOME_ASSET_TAX', 'INCOME_ASSET_BANK_BACK', 'INCOME_ASSET_TAX_BACK', 'INCOME_SERVICE_BANK', 'INCOME_SERVICE_CASH', 'INCOME_SERVICE_TAX', 'INCOME_SERVICE_BANK_BACK', 'INCOME_SERVICE_TAX_BACK',
  'BORROWING_DIRECTOR_BANK', 'BORROWING_DIRECTOR_CASH', 'BORROWING_DIRECTOR_BANK_BACK', 'BORROWING_LENDER_BANK', 'BORROWING_LENDER_CASH', 'BORROWING_LENDER_BANK_BACK', 'BORROWING_PERSON_BANK', 'BORROWING_PERSON_CASH', 'BORROWING_PERSON_BANK_BACK'] as const;
export type LedgerKind = (typeof ledgerKinds)[number];
export const LEDGER_SOURCE = 'FINANCE_ENTRY';
/** One sheet stays small enough to read and to post in one transaction. */
export const SHEET_LIMIT = 200;

export type Movement = Readonly<{ kind: LedgerKind; sourceId: string; occurredOn: Date; amount: Prisma.Decimal; projectId: string | null; detail: string }>;
export type Rule = Readonly<{ id: string; kind: string; effectiveFrom: Date; debitAccount: { isActive: boolean }; creditAccount: { isActive: boolean } }>;
/** Borrowed money is a debt, so its rule must use a debt account on that side (Owner, ACC15.1). */
export const debtSide = (kind: string) => !kind.startsWith('BORROWING_') ? null : kind.endsWith('_BACK') ? 'debitAccountId' : 'creditAccountId';
export type Hold = 'PERIOD_CLOSED' | 'NO_RULE' | 'ACCOUNT_INACTIVE';

export const movementKey = (m: Pick<Movement, 'kind' | 'sourceId'>) => m.kind + ':' + m.sourceId;
export const sourceEventKey = (m: Pick<Movement, 'kind' | 'sourceId'>) => LEDGER_SOURCE + ':' + movementKey(m);
/** The approved rule with the latest start date that is not after the movement. */
export function ruleFor<T extends Rule>(rules: readonly T[], movement: Pick<Movement, 'kind' | 'occurredOn'>): T | null {
  return rules.filter(rule => rule.kind === movement.kind && rule.effectiveFrom <= movement.occurredOn)
    .reduce<T | null>((best, rule) => !best || rule.effectiveFrom > best.effectiveFrom ? rule : best, null);
}
export function holdReason(closed: boolean, rule: Rule | null): Hold | null {
  if (closed) return 'PERIOD_CLOSED';
  if (!rule) return 'NO_RULE';
  return rule.debitAccount.isActive && rule.creditAccount.isActive ? null : 'ACCOUNT_INACTIVE';
}
/** Pins exactly what a person saw: every movement, its amount, date, project and rule. */
export const sheetDigest = (periodId: string, rows: ReadonlyArray<Movement & { ruleId: string }>) => stepDigest([periodId, ...rows
  .map(r => [movementKey(r), r.occurredOn.toISOString().slice(0, 10), r.amount.toFixed(2), r.projectId, r.detail, r.ruleId]).sort((a, b) => a[0]! < b[0]! ? -1 : 1)]);

export type RuleInput = Readonly<{ id: string; kind: LedgerKind; effectiveFrom: Date; debitAccountId: string; creditAccountId: string; reference: string }>;
export function ruleInput(input: Record<string, unknown>): RuleInput {
  exactFields(input, ['id', 'kind', 'effectiveFrom', 'debitAccountId', 'creditAccountId', 'reference']);
  const kind = ledgerKinds.find(item => item === input.kind) ?? invalid('kind', 'Choose a listed kind of movement.');
  const debitAccountId = financeUuid(input, 'debitAccountId')!, creditAccountId = financeUuid(input, 'creditAccountId')!;
  if (debitAccountId === creditAccountId) invalid('creditAccountId', 'Choose two different accounts.');
  return { id: financeUuid(input, 'id')!, kind, effectiveFrom: financeDate(input, 'effectiveFrom')!, debitAccountId, creditAccountId, reference: financeString(input, 'reference', 200) };
}
export type SheetInput = Readonly<{ id: string; digest: string }>;
export function sheetInput(input: Record<string, unknown>): SheetInput {
  exactFields(input, ['id', 'digest']);
  return { id: financeUuid(input, 'id')!, digest: digest(input) };
}
function digest(input: Record<string, unknown>) {
  return typeof input.digest === 'string' && /^[0-9a-f]{64}$/.test(input.digest) ? input.digest : invalid('digest', 'Reload the page and try again.');
}
export type Decision = Readonly<{ accept: boolean; reason: string | null; digest: string | null }>;
/** A refusal always says why. Posting repeats the digest of the sheet that was read. */
export function decisionInput(input: Record<string, unknown>, sheet: boolean): Decision {
  exactFields(input, ['accept', 'reason', ...(sheet ? ['digest'] : [])]);
  if (typeof input.accept !== 'boolean') return invalid('accept', 'Must be true or false.');
  const reason = financeNullableString(input, 'reason', 2000)?.trim() || null;
  if (input.accept === (reason !== null)) invalid('reason', input.accept ? 'A reason is only for a refusal.' : 'Say why.');
  return { accept: input.accept, reason, digest: sheet ? digest(input) : null };
}
