/** Internal report-only comparison. No storage mutation, age policy or ownership inference. */
export type StorageObject = { key: string; checksum: string; size: number };
export type DocumentReference = StorageObject & { documentId: string; hrAttachment: boolean };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;
function valid(row: StorageObject) {
  return uuid.test(row.key) && digest.test(row.checksum) && Number.isSafeInteger(row.size) && row.size >= 0;
}
export function reconcileHrEncryptedCustody(input: {
  before: readonly StorageObject[]; after: readonly StorageObject[];
  references: readonly DocumentReference[]; completeGlobalReferences: boolean;
}) {
  if (input.completeGlobalReferences !== true) throw new Error('HR_CUSTODY_GLOBAL_REFERENCE_HOLD');
  const index = (rows: readonly StorageObject[]) => {
    const map = new Map<string, StorageObject>();
    for (const row of rows) {
      if (!valid(row) || map.has(row.key)) throw new Error('HR_CUSTODY_INVALID_INVENTORY');
      map.set(row.key, row);
    }
    return map;
  };
  const before = index(input.before), after = index(input.after);
  const refs = new Map<string, DocumentReference[]>(), ids = new Set<string>();
  for (const row of input.references) {
    if (!valid(row) || !uuid.test(row.documentId) || ids.has(row.documentId) || typeof row.hrAttachment !== 'boolean') throw new Error('HR_CUSTODY_INVALID_REFERENCE');
    ids.add(row.documentId);
    const existing = refs.get(row.key) ?? [];
    refs.set(row.key, [...existing, row]);
  }
  const same = (a: StorageObject, b: StorageObject) => a.checksum === b.checksum && a.size === b.size;
  const findings = [...new Set([...before.keys(), ...after.keys(), ...refs.keys()])].sort().flatMap(key => {
    const b = before.get(key), a = after.get(key), linked = refs.get(key) ?? [];
    // General documents also protect bytes: no HR-only reference query is sufficient.
    if (linked.length && !linked.some(r => r.hrAttachment)) return [];
    const status = linked.length > 1 ? 'SHARED_REFERENCE_HOLD' :
      !b && !a ? 'REFERENCED_BYTES_MISSING' :
      !b || !a || !same(b, a) ? 'INVENTORY_CHANGED_HOLD' :
      linked.length === 0 ? 'UNREFERENCED_UNCLASSIFIED_HOLD' :
      !same(a, linked[0]!) ? 'REFERENCED_INTEGRITY_HOLD' : 'REFERENCED_VERIFIED';
    return [{ key, status, referenceCount: linked.length, deletionAuthorized: false as const }];
  });
  return { findings, deletionAuthorized: false as const };
}
