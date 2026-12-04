// Arithmetic reconciliation of the current report, not accounting recognition or close authorization.
type CashRow = {
  id: string; currencyCode: string; paymentDirection: string; amount: string;
  inflowAmount: string; outflowAmount: string; signedAmount: string;
  allocatedAmount: string; unallocatedAmount: string; settlementStatus: string;
  allocations: readonly { allocatedAmount: string; targetType: string; targetId: string }[];
};
type CashReport = {
  baseCurrencyCode: string;
  totals: { inflowAmount: string; outflowAmount: string; netCashFlow: string };
  rows: readonly CashRow[];
};
const SCALE = 100n;
function units(value: string): bigint | null {
  if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d{0,29})(?:\.\d{1,2})?$/.test(value)) return null;
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.');
  if (whole === undefined) return null;
  const amount = BigInt(whole) * SCALE + BigInt(fraction.padEnd(2, '0'));
  return negative ? -amount : amount;
}
export function reconcileCashFlow(report: CashReport): boolean {
  if (!/^[A-Z]{3}$/.test(report.baseCurrencyCode)) return false;
  const seen = new Set<string>();
  let inflow = 0n, outflow = 0n, net = 0n;
  for (const row of report.rows) {
    if (!row.id || seen.has(row.id) || row.currencyCode !== report.baseCurrencyCode) return false;
    seen.add(row.id);
    const amount = units(row.amount), received = units(row.inflowAmount), paid = units(row.outflowAmount);
    const signed = units(row.signedAmount), allocated = units(row.allocatedAmount), unallocated = units(row.unallocatedAmount);
    if (amount === null || received === null || paid === null || signed === null || allocated === null || unallocated === null ||
        amount <= 0n || allocated < 0n || unallocated < 0n || amount - allocated !== unallocated) return false;
    if (row.paymentDirection === 'INBOUND') {
      if (received !== amount || paid !== 0n || signed !== amount) return false;
    } else if (row.paymentDirection === 'OUTBOUND') {
      if (received !== 0n || paid !== amount || signed !== -amount) return false;
    } else return false;
    let allocationTotal = 0n;
    const targets = new Set<string>();
    for (const allocation of row.allocations) {
      // Match existing allocation direction and per-payment target uniqueness.
      if(typeof allocation.targetId!=='string'||!allocation.targetId.trim()||
        (row.paymentDirection==='INBOUND'?allocation.targetType!=='CLIENT_INVOICE':!['SUPPLIER_INVOICE','SUBCONTRACT_CERTIFICATION'].includes(allocation.targetType)))return false;
      const identity=JSON.stringify([allocation.targetType,allocation.targetId]);
      if(targets.has(identity))return false;targets.add(identity);
      const value = units(allocation.allocatedAmount);
      if (value === null || value <= 0n) return false;
      allocationTotal += value;
    }
    if (allocationTotal !== allocated) return false;
    const expectedStatus = allocated === 0n ? 'UNALLOCATED' : unallocated === 0n ? 'FULLY_ALLOCATED' : 'PARTIALLY_ALLOCATED';
    if (row.settlementStatus !== expectedStatus) return false;
    inflow += received; outflow += paid; net += signed;
  }
  return units(report.totals.inflowAmount) === inflow && units(report.totals.outflowAmount) === outflow &&
    units(report.totals.netCashFlow) === net && net === inflow - outflow;
}
