// FM01: prospective, immutable evidence only. A missing, changed or
// retrospective calendar is not evidence of either compliance or lateness.
import { previewWeeklyWorkdays, type SiteCalendar } from './site-weekly-workday';
import { calendarFingerprint } from './site-weekly-operational';

export type DeadlineScope = {
  companyId: string;
  projectId: string;
  reportDate: string; // canonical UTC date-only report identity
};

export type DeadlineSnapshot = DeadlineScope & {
  calendarId: string;
  calendarFingerprint: string;
  timezoneName: string;
  capturedAt: string;
  dueLocalDate: string;
  dueLocalStartTime: string;
  deadlineAt: string;
};

export type SubmissionDeadlineEvidence = DeadlineSnapshot & {
  submittedAt: string;
  status: 'BEFORE_CAPTURED_DEADLINE' | 'AT_OR_AFTER_CAPTURED_DEADLINE';
};

type DraftAuditRow = {
  action: string;
  occurredAt: Date;
  oldValues: unknown;
  newValues: unknown;
};

const DAY_MS = 86_400_000;
const dateTime = (value: unknown): number => {
  if (typeof value !== 'string') return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
};
const validDate = (value: string) => Number.isFinite(dateTime(value + 'T00:00:00.000Z'));
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
const reportDateKey = (value: unknown): string | null =>
  typeof value === 'string' && Number.isFinite(dateTime(value)) &&
  value.endsWith('T00:00:00.000Z') ? value.slice(0, 10) : null;

// A local start can occur twice (fall-back) or not at all (spring-forward).
// Do not choose an offset on the user's behalf. Search minute offsets across
// the modern IANA range and require exactly one matching instant.
function uniqueLocalStart(date: string, time: string, timezone: string): string | null {
  if (!validDate(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  try {
    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    const target = Date.parse(date + 'T' + time + ':00.000Z');
    // Format the target in UTC with the same locale/options (no locale-dependent
    // string construction); compare the configured local wall-clock fields.
    const expected = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).format(target);
    let found: number | null = null;
    for (let offset = -14 * 60; offset <= 14 * 60; offset++) {
      const candidate = target + offset * 60_000;
      if (formatter.format(candidate) !== expected) continue;
      if (found !== null) return null;
      found = candidate;
    }
    return found === null ? null : new Date(found).toISOString();
  } catch {
    return null;
  }
}

export function captureReportDeadline(
  scope: DeadlineScope, calendars: readonly SiteCalendar[], capturedAt: Date,
): DeadlineSnapshot | null {
  if (!validDate(scope.reportDate) || !Number.isFinite(capturedAt.getTime())) return null;
  try {
    const origin = Date.parse(scope.reportDate + 'T00:00:00.000Z');
    const days = Array.from({ length: 7 }, (_, offset) => ({
      date: new Date(origin + offset * DAY_MS).toISOString().slice(0, 10),
      status: 'DRAFT' as const,
    }));
    const preview = previewWeeklyWorkdays(scope.projectId, days, calendars);
    const first = preview.days[0];
    if (preview.status !== 'CONFIGURED' || !first ||
      first.plannedDayKind !== 'PLANNED_WORKDAY' ||
      !first.dueLocalDate || !first.dueLocalStartTime || !preview.timezoneName) return null;
    const calendar = calendars.find(row => row.id === preview.calendarId);
    if (!calendar) return null;
    const dueDay = new Date(first.dueLocalDate + 'T00:00:00.000Z');
    const weekday = ((dueDay.getUTCDay() + 6) % 7) + 1;
    const exception = calendar.exceptions.find(row =>
      row.exceptionDate.toISOString().slice(0, 10) === first.dueLocalDate);
    const start = exception?.startTime ?? calendar.weekdays.find(row => row.weekdayNo === weekday)?.startTime;
    // The current preview has minute precision. Never round a configured
    // sub-minute start into a different submission boundary.
    if (!start || start.getUTCSeconds() !== 0 || start.getUTCMilliseconds() !== 0) return null;
    const deadlineAt = uniqueLocalStart(first.dueLocalDate, first.dueLocalStartTime, preview.timezoneName);
    // No retroactive backdating of evidence (including capture at the cutoff).
    if (!deadlineAt || capturedAt.getTime() >= dateTime(deadlineAt)) return null;
    return {
      ...scope, calendarId: calendar.id, calendarFingerprint: calendarFingerprint(calendar),
      timezoneName: preview.timezoneName, capturedAt: capturedAt.toISOString(),
      dueLocalDate: first.dueLocalDate, dueLocalStartTime: first.dueLocalStartTime, deadlineAt,
    };
  } catch {
    return null;
  }
}

function snapshotFor(value: unknown, scope: DeadlineScope): DeadlineSnapshot | null {
  const row = object(value);
  if (!row || row.companyId !== scope.companyId || row.projectId !== scope.projectId ||
    row.reportDate !== scope.reportDate || typeof row.calendarId !== 'string' || !row.calendarId ||
    typeof row.calendarFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(row.calendarFingerprint) ||
    typeof row.timezoneName !== 'string' || !row.timezoneName ||
    typeof row.capturedAt !== 'string' || typeof row.deadlineAt !== 'string' ||
    typeof row.dueLocalDate !== 'string' || !validDate(row.dueLocalDate) ||
    row.dueLocalDate <= scope.reportDate || typeof row.dueLocalStartTime !== 'string' ||
    !Number.isFinite(dateTime(row.capturedAt)) || !Number.isFinite(dateTime(row.deadlineAt)) ||
    dateTime(row.capturedAt) >= dateTime(row.deadlineAt)) return null;
  if (uniqueLocalStart(row.dueLocalDate, row.dueLocalStartTime, row.timezoneName) !== row.deadlineAt)
    return null;
  return {
    ...scope, calendarId: row.calendarId, calendarFingerprint: row.calendarFingerprint,
    timezoneName: row.timezoneName, capturedAt: row.capturedAt,
    dueLocalDate: row.dueLocalDate, dueLocalStartTime: row.dueLocalStartTime, deadlineAt: row.deadlineAt,
  };
}

// Only CREATE or the newest report-date revision can establish the snapshot.
// Never reuse an earlier date's capture (including change away and back).
// Ordinary draft content edits do not replace evidence. Tied/malformed
// histories fail closed rather than ordering by arbitrary IDs.
export function latestDraftDeadline(
  rows: readonly DraftAuditRow[], scope: DeadlineScope,
): DeadlineSnapshot | null {
  const revisions = rows.filter(row => row.action === 'CREATE' ||
    (row.action === 'UPDATE' && (
      !reportDateKey(object(row.oldValues)?.reportDate) ||
      !reportDateKey(object(row.newValues)?.reportDate) ||
      object(row.oldValues)?.reportDate !== object(row.newValues)?.reportDate
    )));
  if (revisions.filter(row => row.action === 'CREATE').length !== 1 ||
    revisions.some(row => !Number.isFinite(row.occurredAt.getTime()))) return null;
  revisions.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
  const latest = revisions[0];
  if (!latest || revisions[1]?.occurredAt.getTime() === latest.occurredAt.getTime()) return null;
  const values = object(latest.newValues);
  if (reportDateKey(values?.reportDate) !== scope.reportDate) return null;
  const snapshot = snapshotFor(values?.deadlineSnapshot, scope);
  // PostgreSQL audit occurredAt may be the transaction start, not the
  // later app-clock capture; the actual submit instant is checked separately.
  return snapshot;
}

export function assessSubmissionDeadline(
  snapshot: DeadlineSnapshot | null, scope: DeadlineScope,
  calendars: readonly SiteCalendar[], submittedAt: Date,
): SubmissionDeadlineEvidence | null {
  const pinned = snapshotFor(snapshot, scope);
  if (!pinned || !Number.isFinite(submittedAt.getTime()) ||
    submittedAt.getTime() < dateTime(pinned.capturedAt)) return null;
  const current = captureReportDeadline(scope, calendars, new Date(pinned.capturedAt));
  if (!current || current.calendarId !== pinned.calendarId ||
    current.calendarFingerprint !== pinned.calendarFingerprint ||
    current.deadlineAt !== pinned.deadlineAt || current.timezoneName !== pinned.timezoneName ||
    current.dueLocalDate !== pinned.dueLocalDate ||
    current.dueLocalStartTime !== pinned.dueLocalStartTime) return null;
  return {
    ...pinned, submittedAt: submittedAt.toISOString(),
    status: submittedAt.getTime() < dateTime(pinned.deadlineAt)
      ? 'BEFORE_CAPTURED_DEADLINE' : 'AT_OR_AFTER_CAPTURED_DEADLINE',
  };
}

// Weekly projection: bind the immutable SUBMIT event to the actual submitted
// report identity and timestamp; old, duplicate or malformed events do not
// yield a timing assessment. No recomputation with today's calendar.
export function readSubmissionDeadline(
  events: readonly {newValues: unknown}[], scope: DeadlineScope, submittedAt: Date | null,
): SubmissionDeadlineEvidence | null {
  if (events.length !== 1 || !submittedAt || !Number.isFinite(submittedAt.getTime())) return null;
  const values = object(events[0]?.newValues);
  if (values?.status !== 'SUBMITTED' || values.submittedAt !== submittedAt.toISOString()) return null;
  const evidence = object(values.submissionDeadlineEvidence);
  const pinned = snapshotFor(evidence, scope);
  if (!pinned || evidence?.submittedAt !== submittedAt.toISOString() ||
    submittedAt.getTime() < dateTime(pinned.capturedAt)) return null;
  const status = submittedAt.getTime() < dateTime(pinned.deadlineAt)
    ? 'BEFORE_CAPTURED_DEADLINE' : 'AT_OR_AFTER_CAPTURED_DEADLINE';
  return evidence.status === status ? { ...pinned, submittedAt: evidence.submittedAt, status } : null;
}
