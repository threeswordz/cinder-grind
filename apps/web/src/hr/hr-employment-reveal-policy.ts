/** Protected employment reasons must never be treated as ordinary query data. */
export type EmploymentReveal = { reason: string; hiringApprovalReference: string };
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export function parseEmploymentReveal(value: unknown): EmploymentReveal {
  if (!record(value) || Object.keys(value).join(',') !== 'data' || !record(value.data)) throw new Error('Invalid protected employment response');
  const data = value.data;
  if (Object.keys(data).sort().join(',') !== 'hiringApprovalReference,reason' ||
      typeof data.reason !== 'string' || !data.reason.trim() || data.reason.length > 1000 ||
      typeof data.hiringApprovalReference !== 'string' || !data.hiringApprovalReference.trim() || data.hiringApprovalReference.length > 200) throw new Error('Invalid protected employment response');
  return { reason: data.reason, hiringApprovalReference: data.hiringApprovalReference };
}
/** Invalidating on hide, authority refresh or scope teardown invalidates all in-flight results. */
export function createEmploymentRevealGate() {
  let generation = 0;
  return {
    begin: () => ++generation,
    invalidate: () => { generation++; },
    accepts: (token: number) => token === generation,
  };
}
