// Read-only preparation; never authorizes a batch or changes a Payment.
export type RunPayment = { id: string; companyId: string; projectId: string; paymentNumber: string; paymentDirection: string; state: string; amount: string; currencyCode: string; updatedAt: string; approvalInstanceId: string | null; cancelledAt: string | null };
export type RunSelection = { id: string; revision: string };
const minor = (value: string) => /^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(value) ? BigInt(value.split('.')[0]!) * 100n + BigInt((value.split('.')[1] ?? '').padEnd(2, '0')) : null;
export const paymentRunRevision = (p: RunPayment) => JSON.stringify([p.id,p.companyId,p.projectId,p.paymentNumber,p.paymentDirection,p.state,p.amount,p.currencyCode,p.updatedAt,p.approvalInstanceId,p.cancelledAt]);
export function paymentRunEligible(p: RunPayment, projectId: string) {
  const amount = minor(p.amount);
  return Boolean(projectId && p.projectId === projectId && p.companyId && p.id && p.updatedAt && p.paymentDirection === 'OUTBOUND' && p.currencyCode === 'THB' && amount !== null && amount > 0n && p.cancelledAt === null && ((p.state === 'DRAFT' && p.approvalInstanceId === null) || (p.state === 'SUBMITTED' && p.approvalInstanceId)));
}
export function preparePaymentRun(projectId: string, rows: readonly RunPayment[], selection: readonly RunSelection[]) {
  const hold = (reason: string) => ({ status: 'HOLD' as const, reason, draftCount: 0, submittedCount: 0, draftSatang: '0', submittedSatang: '0', rows: [] as RunPayment[] });
  if (!projectId || rows.length > 10000 || selection.length > 10000) return hold('SCOPE_OR_LIMIT');
  const indexed = new Map<string, RunPayment>();
  for (const row of rows) {
    if (!row.id || row.projectId !== projectId || !row.companyId || indexed.has(row.id)) return hold('SOURCE_SCOPE_OR_DUPLICATE');
    indexed.set(row.id, row);
  }
  if (new Set(rows.map(row => row.companyId)).size > 1) return hold('SOURCE_SCOPE_OR_DUPLICATE');
  const seen = new Set<string>(); const selected: RunPayment[] = [];
  let draftCount = 0, submittedCount = 0, draft = 0n, submitted = 0n;
  for (const pin of selection) {
    if (seen.has(pin.id)) return hold('DUPLICATE_SELECTION');
    seen.add(pin.id);
    const row = indexed.get(pin.id);
    if (!row || !paymentRunEligible(row, projectId) || paymentRunRevision(row) !== pin.revision) return hold('SELECTION_STALE_OR_INELIGIBLE');
    selected.push(row);
    if (row.state === 'DRAFT') { draftCount++; draft += minor(row.amount)!; }
    else { submittedCount++; submitted += minor(row.amount)!; }
  }
  return { status: 'PREVIEW_ONLY' as const, reason: '', draftCount, submittedCount, draftSatang: draft.toString(), submittedSatang: submitted.toString(), rows: selected };
}
export function formatRunSatang(satang: string) {
  const s = satang.padStart(3, '0'); return s.slice(0, -2) + '.' + s.slice(-2);
}
