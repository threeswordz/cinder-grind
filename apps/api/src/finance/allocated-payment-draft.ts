// The caller owns one fenced transaction. Every callback must use that same transaction.
// No retry of a failed or uncertain transaction here; retry the same create key explicitly.
export type AllocatedDraftTarget = { targetType: 'CLIENT_INVOICE' | 'SUPPLIER_INVOICE' | 'SUBCONTRACT_CERTIFICATION'; targetId: string };
export type AllocatedDraftReceipt = { id: string; createPayloadHash: string };
export async function runAllocatedPaymentDraft<Row extends AllocatedDraftReceipt, Result>(
  payloadHash: string,
  operations: {
    lookup(): Promise<AllocatedDraftReceipt | null>;
    conflict(): never;
    create(): Promise<Row>;
    reserve(row: Row): Promise<void>;
    audit(row: Row): Promise<void>;
    read(id: string): Promise<Result>;
  },
): Promise<Result> {
  const existing = await operations.lookup();
  if (existing) {
    if (existing.createPayloadHash !== payloadHash) operations.conflict();
    return operations.read(existing.id);
  }
  const draft = await operations.create();
  await operations.reserve(draft);
  await operations.audit(draft);
  return operations.read(draft.id);
}

// A split draft is one Payment, not a payment run. Canonical order makes both
// replay identity and target locking independent of the order selected by the maker.
export type SplitDraftTarget = AllocatedDraftTarget & { amount: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const invalid = (): never => { throw Error('PAYMENT_SPLIT_DRAFT_INVALID'); };
function minor(amount: unknown): bigint {
  if (typeof amount !== 'string' || !/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,2})?$/.test(amount)) return invalid();
  const [whole, fraction = ''] = amount.split('.');
  const cents = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (cents <= 0n) return invalid();
  return cents;
}
export function normalizeSplitDraft(total: unknown, input: unknown): SplitDraftTarget[] {
  const expected = minor(total);
  if (!Array.isArray(input) || input.length < 2 || input.length > 25) return invalid();
  let sum = 0n;
  const targets: SplitDraftTarget[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        Reflect.ownKeys(item).length !== 3 ||
        !['targetType', 'targetId', 'amount'].every(key => {
          const d = Object.getOwnPropertyDescriptor(item, key);
          return d?.enumerable && Object.hasOwn(d, 'value');
        })) return invalid();
    const {targetType, targetId, amount} = item;
    if (!['SUPPLIER_INVOICE', 'CLIENT_INVOICE', 'SUBCONTRACT_CERTIFICATION'].includes(targetType) ||
        typeof targetId !== 'string' || !uuid.test(targetId)) return invalid();
    const cents = minor(amount);
    sum += cents;
    targets.push({targetType, targetId:targetId.toLowerCase(), amount:(cents / 100n).toString()+'.'+(cents % 100n).toString().padStart(2,'0')});
  }
  if (sum !== expected || new Set(targets.map(t=>t.targetType)).size !== 1 ||
      new Set(targets.map(t=>t.targetId)).size !== targets.length) return invalid();
  return targets.sort((a,b)=>a.targetId.localeCompare(b.targetId));
}
