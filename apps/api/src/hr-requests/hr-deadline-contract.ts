import { exactFields } from '../finance/finance-step';
import { financeDate, financeString, financeUuid } from '../finance/finance-validation';
import { chequeInvalid as invalid } from '../finance/payment-cheque-contract';
import { oneYearAfter } from '../hr/requests/leave-entitlement';

// HR source section 16 (answer 71): Koh is reminded 10, 7 and 3 days before each of these dates.
export const deadlineKinds = ['PROBATION', 'CONTRACT', 'DOCUMENT', 'INSURANCE'] as const;
export type DeadlineKind = (typeof deadlineKinds)[number] | 'ANNUAL_LEAVE';
export type Stage = 'OVERDUE' | 'THREE' | 'SEVEN' | 'TEN' | 'LATER';
export const daysUntil = (today: string, due: string) => Math.round((Date.parse(due) - Date.parse(today)) / 86_400_000);
export function stageOf(today: string, due: string): Stage {
  const days = daysUntil(today, due);
  return days < 0 ? 'OVERDUE' : days <= 3 ? 'THREE' : days <= 7 ? 'SEVEN' : days <= 10 ? 'TEN' : 'LATER';
}
export type EmploymentFacts = Readonly<{ employmentForm: string; startDate: string; endDate: string | null }>;
/** Dates the employment record already holds. A probation or contract without an end date is not guessed. */
export function employmentDates(row: EmploymentFacts, today: string): Array<{ kind: DeadlineKind; dueOn: string }> {
  if (row.endDate !== null && row.endDate < today) return [];
  const kind = row.employmentForm === 'PROBATION' ? 'PROBATION' as const : ['FIXED_TERM', 'TEMPORARY'].includes(row.employmentForm) ? 'CONTRACT' as const : null, year = oneYearAfter(row.startDate);
  return [...(kind && row.endDate !== null ? [{ kind, dueOn: row.endDate }] : []), ...(year >= today && (row.endDate === null || year <= row.endDate) ? [{ kind: 'ANNUAL_LEAVE' as const, dueOn: year }] : [])];
}
export type DeadlineInput = Readonly<{ id: string; employeeId: string; kind: (typeof deadlineKinds)[number]; dueOn: Date; detail: string }>;
export function deadlineInput(input: Record<string, unknown>): DeadlineInput {
  exactFields(input, ['id', 'employeeId', 'kind', 'dueOn', 'detail']);
  return { id: financeUuid(input, 'id')!, employeeId: financeUuid(input, 'employeeId')!, kind: deadlineKinds.find(kind => kind === input.kind) ?? invalid('kind', 'Choose a listed kind of date.'), dueOn: financeDate(input, 'dueOn')!, detail: financeString(input, 'detail', 200).trim() };
}
export type CloseInput = Readonly<{ state: 'DONE' | 'CANCELLED'; outcome: string }>;
export function closeInput(input: Record<string, unknown>): CloseInput {
  exactFields(input, ['state', 'outcome']);
  return { state: input.state === 'DONE' || input.state === 'CANCELLED' ? input.state : invalid('state', 'Choose done or cancelled.'), outcome: financeString(input, 'outcome', 500).trim() };
}
