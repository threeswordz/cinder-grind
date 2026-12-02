// Retained-role evidence must never certify nested private data as an operational field.
const keys = 'createdAt,employmentForm,endDate,id,payBasis,projectId,siteKind,startDate,version';
const text = value => typeof value === 'string' && value.length > 0;
const nullableText = value => value === null || text(value);
export function safeHrEmploymentRevision(row) {
  return !!row && typeof row === 'object' && !Array.isArray(row) &&
    Object.keys(row).sort().join(',') === keys &&
    text(row.id) && Number.isSafeInteger(row.version) && row.version >= 1 &&
    text(row.payBasis) && text(row.employmentForm) && text(row.siteKind) &&
    text(row.startDate) && nullableText(row.endDate) && nullableText(row.projectId) &&
    text(row.createdAt);
}
