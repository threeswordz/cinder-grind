// ACC08: verify invoice and approved-allocation evidence before rendering a normal export.
// Monetary columns are Decimal(18,2); inspect unrounded decimal text.
type DecimalValue = { toFixed(): string };
type InvoiceExportEvidence = {
  id: string;
  currencyCode: string;
  totalAmount: DecimalValue;
  allocatedAmount: DecimalValue;
  outstandingAmount: DecimalValue;
  allocations: readonly { allocatedAmount: DecimalValue }[];
};
function cents(value: DecimalValue): bigint | null {
  const text = value.toFixed();
  if (!/^-?(?:0|[1-9]\d{0,29})(?:\.\d{1,2})?$/.test(text)) return null;
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = (negative ? text.slice(1) : text).split('.');
  if (whole === undefined) return null;
  const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  return negative ? -amount : amount;
}
export function invoiceExportReconciled(rows: readonly InvoiceExportEvidence[]): boolean {
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.id || seen.has(row.id) || !/^[A-Z]{3}$/.test(row.currencyCode)) return false;
    seen.add(row.id);
    const total = cents(row.totalAmount), allocated = cents(row.allocatedAmount), outstanding = cents(row.outstandingAmount);
    if (total === null || allocated === null || outstanding === null || total < 0n || allocated < 0n || outstanding < 0n || total !== allocated + outstanding) return false;
    let trace = 0n;
    for (const entry of row.allocations) {
      const amount = cents(entry.allocatedAmount);
      if (amount === null || amount <= 0n) return false;
      trace += amount;
    }
    if (trace !== allocated) return false;
  }
  return true;
}

// Preserve legacy currency and investigation arithmetic, but never include an
// allocation from a different invoice, Company, Project, counterparty or
// payment direction in the scoped balance. Proof metadata is not returned.
type BalanceScope = {id:string;companyId:string;projectId:string;counterpartyId:string;currencyCode:string;direction:'INBOUND'|'OUTBOUND'};
type ScopedAllocation = {id:string;invoiceId:string;payment:{id:string;companyId:string;projectId:string;counterpartyId:string|null;currencyCode:string;paymentDirection:string;state:string;cancelledAt:Date|null}};
export function approvedAllocationScopeMatches(target:BalanceScope, allocations:readonly ScopedAllocation[]):boolean {
  const seen=new Set<string>();
  for(const a of allocations){
    const p=a.payment;
    if(!a.id||seen.has(a.id)||a.invoiceId!==target.id||!p.id||
       p.companyId!==target.companyId||p.projectId!==target.projectId||
       p.counterpartyId!==target.counterpartyId||p.currencyCode!==target.currencyCode||
       p.paymentDirection!==target.direction||p.state!=='APPROVED'||p.cancelledAt!==null)return false;
    seen.add(a.id);
  }
  return true;
}
