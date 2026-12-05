// Export guard for canonical Payment reports. Payment and allocation columns are Decimal(18,2).
// Use unrounded decimal text so CSV formatting cannot hide an inconsistent amount.
type DecimalValue = { toFixed(): string };
type CashRow = {
  id: string; currencyCode: string; paymentDirection: string; amount: DecimalValue;
  inflowAmount: DecimalValue; outflowAmount: DecimalValue; signedAmount: DecimalValue;
  allocatedAmount: DecimalValue; unallocatedAmount: DecimalValue; settlementStatus: string;
  allocations: readonly { allocatedAmount: DecimalValue; targetType: string; targetId: string }[];
};
type Report = {
  baseCurrencyCode: string;
  totals: { inflowAmount: DecimalValue; outflowAmount: DecimalValue; netCashFlow: DecimalValue };
  rows: readonly CashRow[];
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
export function cashFlowExportReconciled(report: Report): boolean {
  if (!/^[A-Z]{3}$/.test(report.baseCurrencyCode)) return false;
  const ids = new Set<string>();
  let inflow = 0n, outflow = 0n;
  for (const row of report.rows) {
    if (!row.id || ids.has(row.id) || row.currencyCode !== report.baseCurrencyCode) return false;
    ids.add(row.id);
    const amount = cents(row.amount), received = cents(row.inflowAmount), paid = cents(row.outflowAmount);
    const signed = cents(row.signedAmount), allocated = cents(row.allocatedAmount), remaining = cents(row.unallocatedAmount);
    if (amount === null || received === null || paid === null || signed === null || allocated === null || remaining === null ||
        amount <= 0n || allocated < 0n || remaining < 0n || allocated + remaining !== amount) return false;
    if (row.paymentDirection === 'INBOUND') {
      if (received !== amount || paid !== 0n || signed !== amount) return false;
    } else if (row.paymentDirection === 'OUTBOUND') {
      if (received !== 0n || paid !== amount || signed !== -amount) return false;
    } else return false;
    let trace = 0n;
    const targets = new Set<string>();
    for (const entry of row.allocations) {
      // Match existing allocation direction and per-payment target uniqueness.
      if(typeof entry.targetId!=='string'||!entry.targetId.trim()||
        (row.paymentDirection==='INBOUND'?entry.targetType!=='CLIENT_INVOICE':!['SUPPLIER_INVOICE','SUBCONTRACT_CERTIFICATION'].includes(entry.targetType)))return false;
      const identity=JSON.stringify([entry.targetType,entry.targetId]);
      if(targets.has(identity))return false;targets.add(identity);
      const amount = cents(entry.allocatedAmount);
      if (amount === null || amount <= 0n) return false;
      trace += amount;
    }
    if (trace !== allocated) return false;
    const expectedStatus = allocated === 0n ? 'UNALLOCATED' : remaining === 0n ? 'FULLY_ALLOCATED' : 'PARTIALLY_ALLOCATED';
    if (row.settlementStatus !== expectedStatus) return false;
    inflow += received;
    outflow += paid;
  }
  return cents(report.totals.inflowAmount) === inflow && cents(report.totals.outflowAmount) === outflow &&
    cents(report.totals.netCashFlow) === inflow - outflow;
}
