// Shared held eligibility contract. No recognition date, GL posting or approval fabrication.
import { matchesBillingIssuanceAudit } from './client-billing-issuance-audit';
export type BillingConfirmationPin = {
  id: string; companyId: string; projectId: string; clientInvoiceId: string;
  confirmedByUserId: string; snapshotHash: string;
};
export type BillingIssuancePin = {
  id: string; companyId: string; projectId: string; clientInvoiceId: string;
  confirmationId: string; issuedByUserId: string; snapshotHash: string;
  confirmation: BillingConfirmationPin | null;
};
export type ReceivableInvoice = {
  id: string; companyId: string; projectId: string; customerId: string;
  currencyCode: string; state: string; approvalInstanceId: string | null;
  billingIssuances: readonly BillingIssuancePin[];
  // Caller must query all scoped BILLING_ISSUED rows (take 2 to detect duplicates).
  // True only after the selected confirmation hash and exact audit are verified in the same scoped transaction.
  billingConfirmationVerified?: boolean;
  billingIssuanceAudits?: Parameters<typeof matchesBillingIssuanceAudit>[1];
};
export type ReceivableBasis = 'LEGACY_APPROVED' | 'CONFIRMED_ISSUED' | 'INELIGIBLE' | 'INTEGRITY_HOLD';
const hash = /^[a-f0-9]{64}$/;
export function receivableBasis(invoice: ReceivableInvoice): ReceivableBasis {
  const pins = invoice.billingIssuances;
  if (invoice.state === 'APPROVED') return pins.length === 0 ? 'LEGACY_APPROVED' : 'INTEGRITY_HOLD';
  if (invoice.state !== 'ISSUED') return pins.length === 0 ? 'INELIGIBLE' : 'INTEGRITY_HOLD';
  const pin = pins[0];
  if (invoice.approvalInstanceId !== null || pins.length !== 1 || !pin || !pin.id || !pin.issuedByUserId || !hash.test(pin.snapshotHash)) return 'INTEGRITY_HOLD';
  const matchesScope = (row: {companyId:string;projectId:string;clientInvoiceId:string}) =>
    row.companyId === invoice.companyId && row.projectId === invoice.projectId && row.clientInvoiceId === invoice.id;
  const confirmation = pin.confirmation;
  if (!matchesScope(pin) || !confirmation || !matchesScope(confirmation) || !confirmation.id ||
      confirmation.id !== pin.confirmationId || !confirmation.confirmedByUserId ||
      confirmation.confirmedByUserId === pin.issuedByUserId || confirmation.snapshotHash !== pin.snapshotHash) return 'INTEGRITY_HOLD';
  if (invoice.billingConfirmationVerified !== true) return 'INTEGRITY_HOLD';
  if (!invoice.billingIssuanceAudits || !matchesBillingIssuanceAudit(pin, invoice.billingIssuanceAudits)) return 'INTEGRITY_HOLD';
  return 'CONFIRMED_ISSUED';
}
export function eligibleClientReceiptTarget(invoice: ReceivableInvoice, payment: {
  companyId: string; projectId: string; customerId: string | null;
  currencyCode: string; paymentDirection: string;
}): boolean {
  const basis = receivableBasis(invoice);
  return (basis === 'LEGACY_APPROVED' || basis === 'CONFIRMED_ISSUED') &&
    payment.paymentDirection === 'INBOUND' && payment.customerId !== null && payment.customerId !== '' &&
    invoice.companyId === payment.companyId && invoice.projectId === payment.projectId &&
    invoice.customerId === payment.customerId && invoice.currencyCode === 'THB' && payment.currencyCode === 'THB';
}
