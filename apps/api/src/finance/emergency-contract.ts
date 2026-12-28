import { Prisma } from '@prisma/client';

import { exactFields as exact, stepEvidence, stepVersion, type StepEvidence } from './finance-step';
import { financeDate, financeNullableString, financePositiveDecimal, financeString, financeUuid } from './finance-validation';
import { chequeInvalid as invalid, chequeToday } from './payment-cheque-contract';

// BEN02 (Owner, 16 November 2026, DEC-047): Ben fixes a limit for one incident before anything is spent. Spending inside it
// may exceed the approved budget, but changes no budget. Ben then checks the work and Nancy checks the money.
export const incidentTypes = ['SAFETY', 'PROPERTY_PROTECTION', 'SITE_STOPPAGE'] as const;
export type IncidentType = (typeof incidentTypes)[number];
/** Each step, the states it starts from, the state it leaves and who may take it. RETURN reopens spending for correction. */
export const emergencyActions = {
  RECORD: { from: 'OPEN', to: 'OPEN', rights: ['spend'] },
  WITHDRAW: { from: 'OPEN', to: 'OPEN', rights: ['spend'] },
  CLOSE: { from: 'OPEN', to: 'CLOSED', rights: ['spend', 'authorize'] },
  CHECK_WORK: { from: 'CLOSED', to: 'WORK_CHECKED', rights: ['review_work'] },
  CHECK_FINANCE: { from: 'WORK_CHECKED', to: 'FINANCE_CHECKED', rights: ['review_finance'] },
  RETURN: { from: 'CLOSED|WORK_CHECKED', to: 'OPEN', rights: ['review_work', 'review_finance'] },
} as const satisfies Record<string, { from: string; to: string; rights: readonly string[] }>;
export type EmergencyAction = keyof typeof emergencyActions;
export type IncidentInput = Readonly<{ requestKey: string; incidentType: IncidentType; description: string; limitAmount: Prisma.Decimal }>;
export type EmergencySpendFacts = Readonly<{ amount: Prisma.Decimal; spentOn: Date; description: string; reason: string }>;
export type EmergencyCommand = Readonly<{ requestKey: string; expectedVersion: number; spendId: string | null; note: string | null; spend: EmergencySpendFacts | null; evidence: readonly StepEvidence[] }>;

const money = (input: Record<string, unknown>, field: string) => {
  const amount = financePositiveDecimal(input, field);
  return amount.isZero() || !amount.isFinite() || amount.gte('1e16') || amount.decimalPlaces() > 2 ? invalid(field, 'Must be greater than zero, with at most two decimals.') : amount;
};
export function incidentInput(input: Record<string, unknown>): IncidentInput {
  exact(input, ['requestKey', 'incidentType', 'description', 'limit']);
  return { requestKey: financeUuid(input, 'requestKey')!, incidentType: incidentTypes.find(item => item === input.incidentType) ?? invalid('incidentType', 'Choose safety, property protection or site stoppage.'),
    description: financeString(input, 'description', 5000), limitAmount: money(input, 'limit') };
}
export function emergencyCommand(action: EmergencyAction, input: Record<string, unknown>, today = chequeToday()): EmergencyCommand {
  const recording = action === 'RECORD', withdrawing = action === 'WITHDRAW';
  // A check or a correction always says why; closing may add a note.
  const noteRequired = ['CHECK_WORK', 'CHECK_FINANCE', 'RETURN', 'WITHDRAW'].includes(action);
  exact(input, ['requestKey', 'expectedVersion', ...(recording ? ['amount', 'spentOn', 'description', 'reason', 'evidence'] : ['note']), ...(withdrawing ? ['spendId'] : [])]);
  let spend: EmergencySpendFacts | null = null;
  if (recording) {
    const spentOn = financeDate(input, 'spentOn')!;
    if (spentOn.toISOString().slice(0, 10) > today) invalid('spentOn', 'Cannot be in the future.');
    spend = { amount: money(input, 'amount'), spentOn, description: financeString(input, 'description', 5000), reason: financeString(input, 'reason', 5000) };
  }
  return { requestKey: financeUuid(input, 'requestKey')!, expectedVersion: stepVersion(input), spendId: withdrawing ? financeUuid(input, 'spendId')! : null,
    note: recording ? null : noteRequired ? financeString(input, 'note', 5000) : financeNullableString(input, 'note'), spend, evidence: recording ? stepEvidence(input.evidence, ['PROOF'], ['PHOTO']) : [] };
}
