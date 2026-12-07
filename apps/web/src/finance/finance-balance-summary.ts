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

export const financeAgingBuckets = ['not-due','1-30','31-60','61-90','91-plus','undated','invalid-date','settled','negative'] as const;
type AgingBucket = typeof financeAgingBuckets[number];
const dayMilliseconds = 86400000;
function canonicalAgingDay(value: string): number | null {
  const day = value.endsWith('T00:00:00.000Z') ? value.slice(0,10) : value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const time = Date.parse(day + 'T00:00:00.000Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === day ? time / dayMilliseconds : null;
}
/** Age current canonical invoice balances by a reference day, not historical ledger balances. */
export function summarizeFinanceAging(rows: readonly (BalanceRow & {dueDate:string|null})[], referenceDate: string) {
  const reference = canonicalAgingDay(referenceDate);
  if (reference === null || !/^\d{4}-\d{2}-\d{2}$/.test(referenceDate) || summarizeFinanceBalances(rows) === null) return null;
  const result = new Map<string, Map<AgingBucket,{count:number;amount:bigint}>>();
  for (const row of rows) {
    const amount = units(row.outstandingAmount)!;
    let bucket: AgingBucket;
    if (amount === 0n) bucket = 'settled';
    else if (amount < 0n) bucket = 'negative';
    else if (row.dueDate === null) bucket = 'undated';
    else {
      const due = typeof row.dueDate === 'string' ? canonicalAgingDay(row.dueDate) : null;
      const days = due === null ? null : reference - due;
      bucket = days === null ? 'invalid-date' : days <= 0 ? 'not-due' : days <= 30 ? '1-30' : days <= 60 ? '31-60' : days <= 90 ? '61-90' : '91-plus';
    }
    const currency = result.get(row.currencyCode) ?? new Map<AgingBucket,{count:number;amount:bigint}>();
    const current = currency.get(bucket) ?? {count:0,amount:0n};
    current.count++; current.amount += amount;
    currency.set(bucket,current); result.set(row.currencyCode,currency);
  }
  return [...result.keys()].sort().map(currencyCode => ({currencyCode,buckets:financeAgingBuckets.flatMap(bucket => {
    const item = result.get(currencyCode)!.get(bucket);
    return item ? [{bucket,count:item.count,outstandingAmount:format(item.amount)}] : [];
  })}));
}
