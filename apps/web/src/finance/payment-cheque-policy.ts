export type ChequeState = 'PREPARED' | 'SIGNED' | 'DELIVERED' | 'CLEARED' | 'RETURNED' | 'CANCELLED';
export type ChequeAction = 'sign' | 'deliver' | 'clear' | 'return' | 'cancel';
export const chequeStateLabel: Readonly<Record<ChequeState, string>> = {
  PREPARED: 'Prepared, awaiting signature', SIGNED: 'Signed, awaiting delivery', DELIVERED: 'Delivered, awaiting clearance',
  CLEARED: 'Cleared by the bank', RETURNED: 'Returned', CANCELLED: 'Cancelled',
};
export const chequeActionLabel: Readonly<Record<ChequeAction, string>> = {
  sign: 'Record signature', deliver: 'Record delivery', clear: 'Record bank clearance', return: 'Record returned cheque', cancel: 'Cancel cheque',
};
export const evidenceLabel: Readonly<Record<string, string>> = {
  CHEQUE_COPY: 'Cheque copy', DELIVERY_PROOF: 'Delivery or signed receipt', BANK_CLEARANCE: 'Bank clearance evidence',
  RECIPIENT_RECEIPT: 'Recipient receipt', RETURN_EVIDENCE: 'Returned cheque evidence', CANCELLATION_EVIDENCE: 'Cancellation evidence',
};
export const actionEvidence: Readonly<Record<ChequeAction, readonly string[]>> = {
  sign: [], deliver: ['CHEQUE_COPY', 'DELIVERY_PROOF'], clear: ['BANK_CLEARANCE', 'RECIPIENT_RECEIPT'],
  return: ['RETURN_EVIDENCE'], cancel: ['CANCELLATION_EVIDENCE'],
};
const next: Readonly<Record<ChequeState, readonly ChequeAction[]>> = {
  PREPARED: ['sign', 'cancel'], SIGNED: ['deliver', 'cancel'], DELIVERED: ['clear', 'return', 'cancel'], CLEARED: [], RETURNED: [], CANCELLED: [],
};
// Display only; the server decides again, including who prepared the cheque.
export function availableChequeActions(state: ChequeState, permissions: readonly string[]): readonly ChequeAction[] {
  if (!permissions.includes('finance.payment.view') || !permissions.includes('finance.cheque.view')) return [];
  return next[state].filter(action => action === 'sign' ? permissions.includes('finance.cheque.sign')
    : permissions.includes('finance.cheque.track') && (!['return', 'cancel'].includes(action) || permissions.includes('finance.payment.cancel')));
}
export type ChequeForm = { evidence: Record<string, string>; reason: string; recipientName: string; date: string };
export function chequeActionBody(action: ChequeAction, expectedVersion: number, form: ChequeForm): Record<string, unknown> | null {
  const evidence = actionEvidence[action].map(kind => ({ kind, documentId: form.evidence[kind] ?? '' }));
  if (evidence.some(row => !row.documentId)) return null;
  if (action === 'sign') return { expectedVersion, evidence };
  if (action === 'return' || action === 'cancel') return form.reason.trim() ? { expectedVersion, evidence, reason: form.reason.trim() } : null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return null;
  if (action === 'clear') return { expectedVersion, evidence, date: form.date };
  return form.recipientName.trim() ? { expectedVersion, evidence, date: form.date, recipientName: form.recipientName.trim() } : null;
}
/** The same unchanged request keeps its key, so an uncertain retry cannot act twice. */
export function requestKeys(create: () => string) {
  const keys = new Map<string, string>();
  return (path: string, body: unknown) => {
    const signature = JSON.stringify([path, body]);
    if (!keys.has(signature)) keys.set(signature, create());
    return keys.get(signature)!;
  };
}
