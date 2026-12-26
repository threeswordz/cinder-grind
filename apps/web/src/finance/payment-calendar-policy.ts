export type PayDate = { nominal: string; payOn: string; documentsBy: string };
export type CalendarItem = { kind: 'BILL' | 'SUBCONTRACT' | 'REIMBURSEMENT' | 'INSTALMENT'; id: string; reference: string; party: string; project: { projectCode: string; projectName: string }; amount: string; readyOn: string | null; dueDate: string | null; payOn: string | null; openPayments: string[] };
export type PaymentCalendar = { today: string; calendarName: string | null; dates: PayDate[] | null; items: CalendarItem[] };
export const itemKind: Readonly<Record<CalendarItem['kind'], string>> = { BILL: 'Supplier bill', SUBCONTRACT: 'Subcontractor certificate', REIMBURSEMENT: 'Reimbursement', INSTALMENT: 'Agreed instalment' };
const satang = (value: string) => { const [whole, part = ''] = value.split('.'); return BigInt(whole!) * 100n + BigInt(part.padEnd(2, '0')); };
export const total = (items: readonly CalendarItem[]) => { const sum = items.reduce((all, item) => all + satang(item.amount), 0n); return sum / 100n + '.' + String(sum % 100n).padStart(2, '0'); };
/** One group per payment day in date order; items without a day come last. */
export function groups(data: PaymentCalendar): { payOn: string | null; date: PayDate | null; items: CalendarItem[] }[] {
  const days = [...new Set([...(data.dates ?? []).map(d => d.payOn), ...data.items.flatMap(i => i.payOn ? [i.payOn] : [])])].sort(), rest = data.items.filter(i => !i.payOn);
  return [...days.map(payOn => ({ payOn, date: data.dates?.find(d => d.payOn === payOn) ?? null, items: data.items.filter(i => i.payOn === payOn) })), ...(rest.length ? [{ payOn: null, date: null, items: rest }] : [])];
}
export function itemNotes(item: CalendarItem, today: string): string[] {
  const late = item.dueDate && item.payOn && item.kind !== 'INSTALMENT' && item.dueDate < item.payOn;
  return [...(item.kind === 'INSTALMENT' ? [item.dueDate! < today ? 'Overdue since ' + item.dueDate : 'Agreed date'] : item.readyOn ? ['Documents sent ' + item.readyOn] : ['No document date']),
    ...(late ? ['Due ' + item.dueDate + ', before this payment day. Paying earlier needs a written reason'] : item.dueDate && item.kind !== 'INSTALMENT' ? ['Due ' + item.dueDate] : []),
    ...(item.openPayments.length ? ['Payment being prepared: ' + item.openPayments.join(', ')] : [])];
}
export const canSeeCalendar = (permissions: readonly string[]) => ['finance.payment.view', 'finance.supplier_invoice.view'].every(code => permissions.includes(code));
