/** Internal preparation against HR02 immutable batch/revision/line identifiers.
 * The coordinator must supply current SUBMITTED rows from an authorized server
 * read in the same transaction as eventual evidence persistence. Never accept
 * these source rows from a client or infer OT from a whole attendance interval. */
export type OvertimeRequestDay = Readonly<{
  requestRevisionId: string; companyId: string; projectId: string | null;
  employeeId: string; employmentRevisionId: string; workDate: string;
  requestedMinutes: number;
}>;
export type AttendanceSource = Readonly<{
  batchId: string; revisionId: string; version: number; currentVersion: number;
  state: string; lineId: string; companyId: string; projectId: string | null;
  employeeId: string; employmentRevisionId: string; workDate: string;
  startMinute: number; endMinute: number; allocationId: string | null;
}>;
export type OvertimeSelection = Readonly<{ lineId: string; startMinute: number; endMinute: number }>;
const invalid = (): never => { throw new Error('HR_OVERTIME_EVIDENCE_INVALID'); };
const interval = (start: number, end: number) => Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end <= 1440 && start < end;
const id = (value: string) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
export function prepareActualOvertime(day: OvertimeRequestDay, sources: readonly AttendanceSource[], selections: readonly OvertimeSelection[], excessReason: string | null) {
  if (![day.requestRevisionId, day.companyId, day.employeeId, day.employmentRevisionId].every(id) ||
      (day.projectId !== null && !id(day.projectId)) || !/^\d{4}-\d{2}-\d{2}$/.test(day.workDate) ||
      !Number.isSafeInteger(day.requestedMinutes) || day.requestedMinutes < 1 || day.requestedMinutes > 1440 ||
      !sources.length || new Set(sources.map(s => s.lineId)).size !== sources.length) invalid();
  const date = new Date(day.workDate + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== day.workDate) invalid();
  for (const s of sources) {
    if (![s.batchId,s.revisionId,s.lineId].every(id) || s.state !== 'SUBMITTED' ||
        !Number.isSafeInteger(s.version) || s.version < 1 || s.version !== s.currentVersion ||
        s.companyId !== day.companyId || s.projectId !== day.projectId || s.employeeId !== day.employeeId ||
        s.employmentRevisionId !== day.employmentRevisionId || s.workDate !== day.workDate ||
        !interval(s.startMinute,s.endMinute) || s.allocationId !== null) invalid();
  }
  // Allocation/foreign-project and changed employment pin semantics require the integrated coordinator.
  const orderedSources = [...sources].sort((a,b) => a.startMinute-b.startMinute);
  if (orderedSources.some((s,i) => i > 0 && orderedSources[i-1]!.endMinute > s.startMinute)) invalid();
  const ordered = [...selections].sort((a,b) => a.startMinute-b.startMinute);
  const evidence = ordered.map((selection,i) => {
    const source = sources.find(s => s.lineId === selection.lineId);
    if (!source || !interval(selection.startMinute,selection.endMinute) ||
        selection.startMinute < source.startMinute || selection.endMinute > source.endMinute ||
        (i > 0 && ordered[i-1]!.endMinute > selection.startMinute)) return invalid();
    return { batchId:source.batchId, revisionId:source.revisionId, version:source.version, lineId:source.lineId,
      startMinute:selection.startMinute, endMinute:selection.endMinute };
  });
  const actualMinutes = evidence.reduce((sum,s) => sum+s.endMinute-s.startMinute,0);
  if (excessReason !== null && (typeof excessReason !== 'string' || excessReason.length > 1000 || !excessReason.trim())) invalid();
  if (actualMinutes > day.requestedMinutes && excessReason === null) throw new Error('HR_OVERTIME_EXCESS_REASON_REQUIRED');
  return { ...day, actualMinutes, excessMinutes: Math.max(0,actualMinutes-day.requestedMinutes), excessReason: excessReason?.trim() ?? null,
    attendancePins: orderedSources.map(s => ({batchId:s.batchId,revisionId:s.revisionId,version:s.version,lineId:s.lineId})), evidence };
}
