import { UnprocessableEntityException } from '@nestjs/common';

import { financeDate, financeNullableString, financeString, financeUuid } from './finance-validation';

// ACC04.1-ACC04.2, ACC06 and ACC08 (DEC-047). The Owner fixed the evidence and
// actors; which stage first requires each document is the design choice below.
export const chequeActions = {
  SIGN: { from: ['PREPARED'], to: 'SIGNED', permission: 'finance.cheque.sign', evidence: [] },
  DELIVER: { from: ['SIGNED'], to: 'DELIVERED', permission: 'finance.cheque.track', evidence: ['CHEQUE_COPY', 'DELIVERY_PROOF'] },
  CLEAR: { from: ['DELIVERED'], to: 'CLEARED', permission: 'finance.cheque.track', evidence: ['BANK_CLEARANCE', 'RECIPIENT_RECEIPT'] },
  RETURN: { from: ['DELIVERED'], to: 'RETURNED', permission: 'finance.cheque.track', evidence: ['RETURN_EVIDENCE'] },
  CANCEL: { from: ['PREPARED', 'SIGNED', 'DELIVERED'], to: 'CANCELLED', permission: 'finance.cheque.track', evidence: ['CANCELLATION_EVIDENCE'] },
} as const satisfies Record<string, { from: readonly string[]; to: string; permission: string; evidence: readonly string[] }>;
export type ChequeAction = keyof typeof chequeActions;
export type ChequeEvidence = Readonly<{ kind: string; documentId: string }>;
export type ChequePrepare = Readonly<{
  requestKey: string; bankName: string; accountNumber: string; chequeNumber: string; chequeDate: Date;
  replacesChequeId: string | null; note: string | null;
}>;
export type ChequeCommand = Readonly<{
  requestKey: string; expectedVersion: number; evidence: readonly ChequeEvidence[]; note: string | null;
  reason: string | null; recipientName: string | null; date: Date | null;
}>;

export function chequeInvalid(field: string, message: string): never {
  throw new UnprocessableEntityException({ code: 'VALIDATION_ERROR', detail: message, errors: [{ field, message }] });
}
function exact(input: Record<string, unknown>, allowed: readonly string[]) {
  const extra = Object.keys(input).find(key => !allowed.includes(key));
  if (extra) chequeInvalid(extra, 'Unexpected field.');
}
// Dates on paper cheques are Thai calendar days, not UTC days.
export const chequeToday = (now = new Date()) => new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);

export function chequePrepareInput(input: Record<string, unknown>): ChequePrepare {
  exact(input, ['requestKey', 'bankName', 'accountNumber', 'chequeNumber', 'chequeDate', 'replacesChequeId', 'note']);
  const accountNumber = financeString(input, 'accountNumber', 60).replace(/[\s-]/g, '');
  const chequeNumber = financeString(input, 'chequeNumber', 20);
  if (!/^\d{4,30}$/.test(accountNumber)) chequeInvalid('accountNumber', 'Use the 4 to 30 digits of the company account.');
  if (!/^\d{1,20}$/.test(chequeNumber)) chequeInvalid('chequeNumber', 'Use the digits printed on the cheque.');
  return { requestKey: financeUuid(input, 'requestKey')!, bankName: financeString(input, 'bankName', 120).replace(/\s+/g, ' '),
    accountNumber, chequeNumber, chequeDate: financeDate(input, 'chequeDate')!,
    replacesChequeId: financeUuid(input, 'replacesChequeId', true), note: financeNullableString(input, 'note') };
}

export function chequeCommandInput(action: ChequeAction, input: Record<string, unknown>, today = chequeToday()): ChequeCommand {
  const failed = action === 'RETURN' || action === 'CANCEL', delivery = action === 'DELIVER', dated = delivery || action === 'CLEAR';
  exact(input, ['requestKey', 'expectedVersion', 'evidence', 'note', ...(failed ? ['reason'] : []),
    ...(delivery ? ['recipientName'] : []), ...(dated ? ['date'] : [])]);
  if (!Number.isSafeInteger(input.expectedVersion) || Number(input.expectedVersion) < 1) chequeInvalid('expectedVersion', 'Must be a positive whole number.');
  const rows = input.evidence ?? [], kinds: readonly string[] = chequeActions[action].evidence;
  if (!Array.isArray(rows) || rows.length !== kinds.length) chequeInvalid('evidence', kinds.length ? 'Attach: ' + kinds.join(', ') + '.' : 'This step takes no evidence.');
  const evidence = rows.map((row: unknown) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return chequeInvalid('evidence', 'Each item needs a kind and a document.');
    const item = row as Record<string, unknown>;
    exact(item, ['kind', 'documentId']);
    return { kind: String(item.kind), documentId: financeUuid(item, 'documentId')! };
  }).sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind));
  if (evidence.some((row, i) => row.kind !== kinds[i])) chequeInvalid('evidence', 'Attach exactly one document for each of: ' + kinds.join(', ') + '.');
  const date = dated ? financeDate(input, 'date')! : null;
  if (date && date.toISOString().slice(0, 10) > today) chequeInvalid('date', 'Cannot be in the future.');
  return { requestKey: financeUuid(input, 'requestKey')!, expectedVersion: Number(input.expectedVersion), evidence,
    note: financeNullableString(input, 'note'), reason: failed ? financeString(input, 'reason', 5000) : null,
    recipientName: delivery ? financeString(input, 'recipientName', 200) : null, date };
}
