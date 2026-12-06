// Summarize the current canonical AP/AR response, without FX or ledger posting.
type BalanceRow = { id: string; currencyCode: string; totalAmount: string; allocatedAmount: string; outstandingAmount: string };
type Totals = { invoice: bigint; allocated: bigint; outstanding: bigint; count: number };
const SCALE = 1000000000000000000n;
function units(value: string): bigint | null {
  if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d{0,29})(?:\.\d{1,18})?$/.test(value)) return null;
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.');
  if (whole === undefined) return null;
  const amount = BigInt(whole) * SCALE + BigInt(fraction.padEnd(18, '0'));
  return negative ? -amount : amount;
}
function format(value: bigint): string {
  const negative = value < 0n;
  const amount = negative ? -value : value;
  const fraction = (amount % SCALE).toString().padStart(18, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${negative ? '-' : ''}${amount / SCALE}.${fraction}`;
}
export function summarizeFinanceBalances(rows: readonly BalanceRow[]) {
  const totals = new Map<string, Totals>();
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.id || seen.has(row.id) || !/^[A-Z]{3}$/.test(row.currencyCode)) return null;
    const invoice = units(row.totalAmount), allocated = units(row.allocatedAmount), outstanding = units(row.outstandingAmount);
    if (invoice === null || allocated === null || outstanding === null || invoice < 0n || allocated < 0n || invoice - allocated !== outstanding) return null;
    seen.add(row.id);
    const current = totals.get(row.currencyCode) ?? { invoice: 0n, allocated: 0n, outstanding: 0n, count: 0 };
    current.invoice += invoice; current.allocated += allocated; current.outstanding += outstanding; current.count++;
    totals.set(row.currencyCode, current);
  }
  return [...totals.keys()].sort().map(currencyCode => {
    const t = totals.get(currencyCode)!;
    return { currencyCode, count: t.count, invoiceAmount: format(t.invoice), allocatedAmount: format(t.allocated), outstandingAmount: format(t.outstanding) };
  });
}

export type BalanceListFilter = 'all' | 'outstanding' | 'settled' | 'negative' | 'invalid';

export function isBalanceListFilter(value: string): value is BalanceListFilter {
  return value === 'all' || value === 'outstanding' || value === 'settled' || value === 'negative' || value === 'invalid';
}

function balanceStatus(row: BalanceRow): Exclude<BalanceListFilter, 'all'> {
  const invoice = units(row.totalAmount), allocated = units(row.allocatedAmount), outstanding = units(row.outstandingAmount);
  if (!row.id || !/^[A-Z]{3}$/.test(row.currencyCode) || invoice === null || allocated === null || outstanding === null || invoice < 0n || allocated < 0n || invoice - allocated !== outstanding) return 'invalid';
  return outstanding > 0n ? 'outstanding' : outstanding === 0n ? 'settled' : 'negative';
}

export function filterFinanceBalances<T extends BalanceRow & { dueDate?: string | null }>(
  rows: readonly T[], search: string, status: BalanceListFilter, labels: (row: T) => readonly string[], dueThrough = '',
): T[] {
  const normalize = (value: string) => value.normalize('NFC').toLowerCase();
  const needle = normalize(search.trim());
  return rows.filter(row => {
    const dueDate = row.dueDate?.slice(0, 10);
    return (!dueThrough || (dueDate && /^\d{4}-\d{2}-\d{2}$/.test(dueDate) && dueDate <= dueThrough)) &&
      (status === 'all' || balanceStatus(row) === status) &&
      (!needle || labels(row).some(label => normalize(label).includes(needle)));
  });
}

/** A current Project-authorized balance read. Failed/paused/refetching reads
 * must not present cached invoice amounts as a current financial position. */
export function currentFinanceBalanceRows<T extends BalanceRow>(
 query:{isSuccess:boolean;isFetching:boolean;isPaused:boolean;data?:{data:T[]}|undefined},
 projectReadable:boolean,
):T[]|undefined{
 if(!projectReadable||!query.isSuccess||query.isFetching||query.isPaused||!Array.isArray(query.data?.data))return undefined;
 return query.data.data;
}
