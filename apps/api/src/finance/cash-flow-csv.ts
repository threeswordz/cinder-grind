// ACC08: serialize canonical Payment-level cash flow, not allocation-level cash.
type DecimalValue = { toFixed(decimalPlaces: number): string };
type CashFlowExportRow = {
  paymentNumber: string; paymentDate: Date; paymentDirection: string;
  counterparty: { type: string; code: string; name: string } | null;
  currencyCode: string; paymentMethod: string | null; reference: string | null;
  amount: DecimalValue; inflowAmount: DecimalValue; outflowAmount: DecimalValue;
  signedAmount: DecimalValue; allocatedAmount: DecimalValue; unallocatedAmount: DecimalValue;
  settlementStatus: string;
};
function text(value: string): string {
  const safe = /^(?:[\t\r\n]|[\s\u0000-\u001f\u007f]*[=+@-])/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}
export function renderCashFlowCsv(rows: readonly CashFlowExportRow[]): string {
  const lines = ['Payment,Payment date,Direction,Counterparty type,Counterparty code,Counterparty,Currency,Payment method,Reference,Settlement status,Payment amount,Inflow,Outflow,Net cash flow,Allocated amount,Unallocated amount'];
  for (const row of rows) {
    const labels = [row.paymentNumber, row.paymentDate.toISOString().slice(0, 10), row.paymentDirection,
      row.counterparty?.type ?? '', row.counterparty?.code ?? '', row.counterparty?.name ?? '', row.currencyCode,
      row.paymentMethod ?? '', row.reference ?? '', row.settlementStatus];
    const amounts = [row.amount, row.inflowAmount, row.outflowAmount, row.signedAmount, row.allocatedAmount, row.unallocatedAmount];
    lines.push([...labels.map(text), ...amounts.map(amount => amount.toFixed(2))].join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
