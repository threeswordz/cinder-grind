// Current retention evidence only; never interpret missing ledger evidence as zero.
type RetentionSummaryRow = { id: string; currencyCode: string; financeState: string; retentionBalance: string | null };
const scale = 1000000000000000000n;
function units(value: string | null): bigint | null {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,29})(?:\.\d{1,18})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  if (whole === undefined) return null;
  return BigInt(whole) * scale + BigInt(fraction.padEnd(18, '0'));
}
function format(value: bigint) {
  return `${value / scale}.${(value % scale).toString().padStart(18, '0').replace(/0+$/, '').padEnd(2, '0')}`;
}
export function summarizeRetention(rows: readonly RetentionSummaryRow[]) {
  const currencies = new Map<string, { amount: bigint; verified: number; unavailable: number }>();
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row.id || ids.has(row.id) || !/^[A-Z]{3}$/.test(row.currencyCode)) return null;
    ids.add(row.id);
    const current = currencies.get(row.currencyCode) ?? { amount: 0n, verified: 0, unavailable: 0 };
    const balance = units(row.retentionBalance);
    if ((row.financeState === 'ACTIVE' && balance !== null && balance > 0n) || (row.financeState === 'REVERSED' && balance === 0n)) {
      current.amount += balance;
      current.verified++;
    } else {
      current.unavailable++;
    }
    currencies.set(row.currencyCode, current);
  }
  return [...currencies.keys()].sort().map(currencyCode => {
    const current = currencies.get(currencyCode)!;
    return { currencyCode, verifiedCount: current.verified, unavailableCount: current.unavailable,
      verifiedSubtotal: current.verified ? format(current.amount) : null,
      complete: current.unavailable === 0 };
  });
}
export function retentionBalanceAvailable(row: RetentionSummaryRow): boolean {
  const summary = summarizeRetention([row]);
  return summary?.[0]?.complete === true;
}

// Cached data is not current evidence while access or either scoped read is unresolved.
type RetentionRead<T> = {isSuccess:boolean;isFetching:boolean;isPaused:boolean;data?:{data:T}|undefined};
export function currentRetentionEvidence<T extends RetentionSummaryRow>(
  authorized:boolean, projectId:string, projects:RetentionRead<readonly {id:string}[]>, retention:RetentionRead<T[]>,
) {
  if (!authorized || !projectId || !projects.isSuccess || projects.isFetching || projects.isPaused ||
      !Array.isArray(projects.data?.data) || !projects.data.data.some(p=>p.id===projectId) ||
      !retention.isSuccess || retention.isFetching || retention.isPaused || !Array.isArray(retention.data?.data)) return undefined;
  const rows=retention.data.data;
  const summary=summarizeRetention(rows);
  return summary===null?undefined:{rows,summary};
}
