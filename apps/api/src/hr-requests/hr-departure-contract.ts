import { exactFields } from '../finance/finance-step';
import { financeDate, financePositiveDecimal, financeString, financeUuid } from '../finance/finance-validation';
import { chequeInvalid as invalid } from '../finance/payment-cheque-contract';

// KOH-08, Owner queue 14 (16 November 2026). Nothing here pays, deducts or withholds salary.
export const checkKinds = ['ASSET', 'HANDOVER', 'DOCUMENT'] as const;
export const owedBy = ['EMPLOYEE', 'COMPANY'] as const;
export type SummaryLine = Readonly<{ detail: string; owedBy: (typeof owedBy)[number]; amount: string }>;
export function startInput(input: Record<string, unknown>) {
  exactFields(input, ['id', 'employeeId', 'lastDay', 'endTime', 'reason']);
  const lastDay = financeDate(input, 'lastDay')!.toISOString().slice(0, 10), time = typeof input.endTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(input.endTime) ? input.endTime : invalid('endTime', 'Enter the end of working hours as HH:MM.');
  // The end of that person's own working day, in Thailand: one exact moment.
  return { id: financeUuid(input, 'id')!, employeeId: financeUuid(input, 'employeeId')!, endsAt: new Date(lastDay + 'T' + time + ':00.000+07:00'), reason: financeString(input, 'reason', 500).trim() };
}
export function checkInput(input: Record<string, unknown>) {
  exactFields(input, ['id', 'kind', 'detail', 'checkerUserId']);
  return { id: financeUuid(input, 'id')!, kind: checkKinds.find(kind => kind === input.kind) ?? invalid('kind', 'Choose a listed kind.'), detail: financeString(input, 'detail', 300).trim(), checkerUserId: financeUuid(input, 'checkerUserId')! };
}
export function answerInput(input: Record<string, unknown>) {
  exactFields(input, ['state', 'note']);
  const state = (['CONFIRMED', 'PROBLEM', 'REMOVED'] as const).find(x => x === input.state) ?? invalid('state', 'Choose confirmed or problem.');
  return { state, note: input.note === undefined || input.note === null || input.note === '' ? state === 'CONFIRMED' ? null : invalid('note', 'Write what is missing or wrong.') : financeString(input, 'note', 500).trim() };
}
export const steps = ['ACCESS', 'SEND', 'APPROVE', 'RETURN', 'CANCEL'] as const;
export function stepInput(input: Record<string, unknown>) {
  exactFields(input, ['step', 'expectedVersion', 'lines', 'note']);
  const step = steps.find(x => x === input.step) ?? invalid('step', 'Choose a listed action.'), version = Number.isSafeInteger(input.expectedVersion) && (input.expectedVersion as number) > 0 ? input.expectedVersion as number : invalid('expectedVersion', 'Reload the page.');
  if ((step === 'SEND') !== Array.isArray(input.lines)) invalid('lines', 'List the amounts, or send an empty list when nothing is outstanding.');
  const rows = (input.lines ?? []) as unknown[];
  if (rows.length > 50) invalid('lines', 'At most 50 lines.');
  const lines = rows.map((row): SummaryLine => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return invalid('lines', 'Check each line.');
    const line = row as Record<string, unknown>;
    exactFields(line, ['detail', 'owedBy', 'amount']);
    return { detail: financeString(line, 'detail', 200).trim(), owedBy: owedBy.find(x => x === line.owedBy) ?? invalid('lines', 'Say who owes each amount.'), amount: positive(line) };
  });
  const needsNote = step === 'RETURN' || step === 'CANCEL';
  if (!needsNote && input.note !== undefined) invalid('note', 'A note belongs to a return or cancellation.');
  return { step, version, lines, note: needsNote ? financeString(input, 'note', 500).trim() : null };
}
export type StepInput = ReturnType<typeof stepInput>;
const positive = (line: Record<string, unknown>) => { const amount = financePositiveDecimal(line, 'amount'); return amount.isZero() || amount.gte('1e12') ? invalid('amount', 'Enter an amount above zero.') : amount.toFixed(2); };
/** What the company still owes less what the employee owes, in satang to keep it exact. */
export function balanceOf(lines: readonly SummaryLine[]) {
  const total = lines.reduce((sum, line) => sum + BigInt(line.amount.replace('.', '')) * (line.owedBy === 'COMPANY' ? 1n : -1n), 0n), text = (total < 0n ? -total : total).toString().padStart(3, '0');
  return (total < 0n ? '-' : '') + text.slice(0, -2) + '.' + text.slice(-2);
}
