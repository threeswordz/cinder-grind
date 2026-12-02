export type RevisionFields = {
  payBasis: string; employmentForm: string; siteKind: string;
  startDate: string; endDate: string; projectId: string;
  hiringApprovalReference: string; reason: string;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function validDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01' || value > '9999-12-31') return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value;
}
export function buildEmploymentRevision(fields: RevisionFields, expectedVersion: number, requestId: string) {
  const { payBasis, employmentForm, siteKind, startDate, endDate } = fields;
  const projectId = fields.projectId.trim(), hiringApprovalReference = fields.hiringApprovalReference.trim(), reason = fields.reason.trim();
  if (!uuid.test(requestId) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion > 2147483646 ||
      !['MONTHLY','DAILY'].includes(payBasis) || !['PROBATION','PERMANENT','FIXED_TERM','TEMPORARY'].includes(employmentForm) ||
      !['OFFICE','SITE'].includes(siteKind) || !validDay(startDate) || (endDate !== '' && (!validDay(endDate) || endDate < startDate)) ||
      (projectId !== '' && !uuid.test(projectId)) || !hiringApprovalReference || hiringApprovalReference.length > 200 || !reason || reason.length > 1000) return null;
  return { requestId, expectedVersion, facts: { payBasis, employmentForm, siteKind, startDate, endDate: endDate || null,
    projectId: projectId || null, hiringApprovalReference, reason } };
}
export type EmploymentRevisionBody = NonNullable<ReturnType<typeof buildEmploymentRevision>>;
export function revisionSendAllowed(draftVersion: number, observedVersion: number, pending: EmploymentRevisionBody | null, revalidating: boolean) {
  return !revalidating && (pending !== null ? pending.expectedVersion === draftVersion : draftVersion === observedVersion);
}
export function revisionFailure(status: number | undefined): 'DENIED' | 'REJECTED' | 'UNCERTAIN' {
  if (status === 401 || status === 403 || status === 404) return 'DENIED';
  if (status === 400 || status === 409 || status === 422) return 'REJECTED';
  return 'UNCERTAIN';
}
