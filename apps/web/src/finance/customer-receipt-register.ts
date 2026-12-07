import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
});
const money = z.string().regex(/^(0|[1-9]\d{0,15})\.\d{2}$/);
const envelope = z.object({
  data: z.object({
    projectId: z.string().uuid(),
    fromDate: day,
    toDate: day,
    currencyCode: z.literal('THB'),
    items: z.array(z.object({
      id: z.string().uuid(),
      paymentNumber: z.string().min(1).max(120),
      paymentDate: day,
      customer: z.object({
        customerCode: z.string().min(1),
        customerName: z.string().min(1),
      }).strict(),
      receiptAmount: money,
      allocatedAmount: money,
      unappliedAmount: money,
    }).strict()).max(500),
  }).strict(),
}).strict();

export function parseCustomerReceiptRegister(raw: unknown, projectId: string, fromDate: string, toDate: string) {
  const result = envelope.parse(raw);
  const data = result.data;
  if (data.projectId !== projectId || data.fromDate !== fromDate || data.toDate !== toDate || fromDate > toDate) {
    throw Error('RECEIPT_REGISTER_SCOPE_MISMATCH');
  }
  const ids = new Set<string>();
  const satang = (value: string) => BigInt(value.replace('.', ''));
  for (const item of data.items) {
    const { id, paymentDate, receiptAmount, allocatedAmount, unappliedAmount } = item;
    const remaining = satang(unappliedAmount);
    if (ids.has(id) || paymentDate < fromDate || paymentDate > toDate || remaining <= 0n ||
        satang(receiptAmount) - satang(allocatedAmount) !== remaining) {
      throw Error('RECEIPT_REGISTER_INCONSISTENT');
    }
    ids.add(id);
  }
  return result;
}
