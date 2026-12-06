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
