// ACC08: serialize the already authorized canonical AR rows, without recalculation.
type FixedDecimal = { toFixed(decimalPlaces: number): string };
export type ReceivableExportRow = {
  clientInvoiceNumber: string;
  customer: { customerCode: string; customerName: string };
  invoiceDate: Date;
  dueDate: Date | null;
  currencyCode: string;
  totalAmount: FixedDecimal;
  allocatedAmount: FixedDecimal;
  outstandingAmount: FixedDecimal;
};

function csvText(value: string): string {
  const safe = /^(?:[\t\r\n]|[\s\u0000-\u001f\u007f]*[=+@-])/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function renderAccountsReceivableCsv(rows: readonly ReceivableExportRow[]): string {
  const lines = ['Invoice,Customer code,Customer,Invoice date,Due date,Currency,Invoice amount,Approved allocated amount,Outstanding amount'];
  for (const row of rows) {
    const labels = [row.clientInvoiceNumber, row.customer.customerCode, row.customer.customerName,
      row.invoiceDate.toISOString().slice(0, 10), row.dueDate?.toISOString().slice(0, 10) ?? '', row.currencyCode];
    lines.push([...labels.map(csvText), row.totalAmount.toFixed(2), row.allocatedAmount.toFixed(2),
      row.outstandingAmount.toFixed(2)].join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
