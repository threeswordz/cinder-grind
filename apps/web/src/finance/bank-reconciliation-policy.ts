export type Direction = 'INBOUND' | 'OUTBOUND';
export type BankState = 'DRAFT' | 'SUBMITTED' | 'CHECKED' | 'CANCELLED';
export type LineForm = { date: string; direction: Direction; amount: string; reference: string; description: string; explanation: string; paymentIds: string[] };
export type BankAction = 'submit' | 'cancel' | 'check' | 'return';
export const stateLabel: Readonly<Record<BankState, string>> = { DRAFT: 'Being prepared', SUBMITTED: 'Waiting for check', CHECKED: 'Checked', CANCELLED: 'Cancelled' };
export const actionLabel: Readonly<Record<BankAction, string>> = { submit: 'Send for checking', cancel: 'Cancel this draft', check: 'Mark as checked', return: 'Return for correction' };

/** Whole satang, or null when the text is not an exact amount. */
export function satang(text: string): bigint | null {
  const match = /^(-?)(\d{1,15})(?:\.(\d{1,2}))?$/.exec(text.trim().replace(/,/g, ''));
  return match ? BigInt(match[1]! + match[2]! + (match[3] ?? '').padEnd(2, '0')) : null;
}
export function baht(value: bigint): string {
  const text = (value < 0n ? -value : value).toString().padStart(3, '0');
  return (value < 0n ? '-' : '') + text.slice(0, -2) + '.' + text.slice(-2);
}
/** 2026-01-31, 31/01/2026 or the Buddhist year 31/01/2569. */
export function statementDate(text: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim()), thai = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text.trim());
  const parts = iso ? [iso[1]!, iso[2]!, iso[3]!] : thai ? [thai[3]!, thai[2]!, thai[1]!] : null;
  if (!parts) return null;
  const year = Number(parts[0]) >= 2400 ? Number(parts[0]) - 543 : Number(parts[0]), value = [year, parts[1]!.padStart(2, '0'), parts[2]!.padStart(2, '0')].join('-'), time = Date.parse(value);
  return Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value ? null : value;
}
/** Rows copied from Excel: date, money in, money out, reference, description. Nothing is guessed; bad rows are reported. */
export function pastedLines(text: string, month: string): { lines: LineForm[]; errors: string[] } {
  const lines: LineForm[] = [], errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim()) return;
    const cells = raw.split('\t').map(cell => cell.trim()), date = statementDate(cells[0] ?? ''), cell = (value = '') => value === '' || value === '-' ? 0n : satang(value), money = [cell(cells[1]), cell(cells[2])];
    if (!date || !date.startsWith(month + '-')) { errors.push('Row ' + (i + 1) + ': the date is missing or outside this month.'); return; }
    if (money[0] == null || money[1] == null || money[0] < 0n || money[1] < 0n || (money[0] > 0n) === (money[1] > 0n)) { errors.push('Row ' + (i + 1) + ': enter money in or money out, not both.'); return; }
    lines.push({ date, direction: money[0] > 0n ? 'INBOUND' : 'OUTBOUND', amount: baht(money[0] > 0n ? money[0] : money[1]), reference: cells[3] ?? '', description: cells.slice(4).join(' ').trim(), explanation: '', paymentIds: [] });
  });
  return { lines, errors };
}
export function statementCheck(opening: string, closing: string, lines: readonly LineForm[], amounts: ReadonlyMap<string, string>) {
  const start = satang(opening), end = satang(closing), values = lines.map(line => satang(line.amount));
  const difference = start === null || end === null || values.some(value => value === null) ? null : values.reduce<bigint>((sum, value, i) => sum + (lines[i]!.direction === 'INBOUND' ? value! : -value!), start) - end;
  const open = lines.flatMap((line, i) => line.explanation.trim() ? [] : line.paymentIds.length && line.paymentIds.reduce((sum, id) => sum + (satang(amounts.get(id) ?? '') ?? 0n), 0n) === values[i] ? [] : [i + 1]);
  return { difference, open };
}
export function saveBody(version: number, opening: string, closing: string, lines: readonly LineForm[]): Record<string, unknown> | null {
  const start = satang(opening), end = satang(closing);
  if (start === null || end === null || lines.some(line => (satang(line.amount) ?? 0n) <= 0n || !line.date)) return null;
  return { expectedVersion: version, openingBalance: baht(start), closingBalance: baht(end), lines: lines.map(line => ({ date: line.date, direction: line.direction, amount: baht(satang(line.amount)!), reference: line.reference.trim() || null,
    description: line.description.trim() || null, explanation: line.paymentIds.length ? null : line.explanation.trim() || null, paymentIds: line.paymentIds })) };
}
type Late = { paymentDirection: Direction; amount: string };
/** Later payments that still fit what an explained line leaves open. */
export function lateChoices<T extends Late>(line: { direction: Direction; amount: string; latePayments: readonly { payment: Late & { state: string } }[] }, payments: readonly T[]): T[] {
  const left = line.latePayments.reduce((sum, item) => item.payment.state === 'APPROVED' ? sum - satang(item.payment.amount)! : sum, satang(line.amount)!);
  return payments.filter(item => item.paymentDirection === line.direction && satang(item.amount)! <= left);
}
// Display only; the server applies the same rules again.
export function bankActions(row: { state: BankState; events: ReadonlyArray<{ action: string; actor: { id: string } }> }, user: { id: string; permissions: readonly string[] }): BankAction[] {
  const can = (name: string) => user.permissions.includes('finance.bank_reconciliation.' + name), prepared = row.events.some(event => ['START', 'SAVE', 'SUBMIT'].includes(event.action) && event.actor.id === user.id);
  return row.state === 'DRAFT' && can('prepare') ? ['submit', 'cancel'] : row.state === 'SUBMITTED' && can('check') && !prepared ? ['check', 'return'] : [];
}
