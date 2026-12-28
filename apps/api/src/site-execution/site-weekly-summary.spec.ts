import assert from 'node:assert/strict';
import test from 'node:test';

import { buildWeeklySiteSummary, isSevenCalendarDays, type WeeklySiteReportSource } from './site-weekly-summary';

import {
  assessDraftWrittenLate, assessSubmissionDeadline, captureReportDeadline, latestDraftDeadline, readSubmissionDeadline,
  retryNewDailyReport,
  type DeadlineScope,
} from './site-report-deadline';
import type { SiteCalendar } from './site-weekly-workday';
import { weeklyReviewFingerprint } from './site-weekly-operational';
import { sanitizeAuditValue } from '../audit/audit-value';

const from = new Date('2026-10-26T00:00:00.000Z');
const to = new Date('2026-11-01T00:00:00.000Z');
function source(id: string, date: string, status: string, project = 'project-a'): WeeklySiteReportSource {
  void project;
  return {
    id, reportDate: new Date(date + 'T00:00:00.000Z'), status,
    submittedAt: status === 'SUBMITTED' ? new Date(date + 'T09:00:00.000Z') : null,
    updatedAt: new Date(date + 'T09:00:00.000Z'),
    createdBy: { id: 'foreman', displayName: 'Foreman' },
    weatherObservation: 'Rain', generalRemarks: 'Planned work observed',
    totalManpower: 5,
    _count: {
      materialUsage: 2, equipmentUsage: 1, progressLines: 1,
      issues: 2, delays: 1, inspections: 3, corrections: 1,
    },
  };
}

test('FM01-A exact seven-calendar-day coverage includes month boundary and source statuses', () => {
  assert.equal(isSevenCalendarDays(from, to), true);
  assert.equal(isSevenCalendarDays(from, new Date('2026-11-02T00:00:00.000Z')), false);
  assert.equal(isSevenCalendarDays(from, new Date('2026-11-01T00:00:00.001Z')), false);

  const result = buildWeeklySiteSummary('project-a', from, to,
    [source('a', '2026-10-28', 'DRAFT'), source('b', '2026-10-26', 'SUBMITTED')],
    [
      { reportId: 'b', activityId: 'act-1', activityCode: 'A1', activityName: 'Wall',
        percentComplete: '25.00', note: 'Observed' },
      { reportId: 'unrelated', activityId: 'act-2', activityCode: 'SECRET',
        activityName: 'No', percentComplete: '99', note: null },
    ]);
  assert.deepEqual(result.days.map(d => d.status),
    ['SUBMITTED', 'MISSING', 'DRAFT', 'MISSING', 'MISSING', 'MISSING', 'MISSING']);
  assert.equal(result.totals.submittedDays, 1);
  assert.equal(result.totals.draftDays, 1);
  assert.equal(result.totals.missingDays, 5);
  assert.equal(result.totals.issues, 4);
  assert.equal(result.totals.delays, 2);
  assert.equal(result.totals.inspections, 6);
  assert.equal(result.reviewState, 'READ_ONLY_NO_APPROVAL');
  assert.equal(result.missingDayMeaning, 'UNKNOWN_WORKDAY_OR_HOLIDAY');
  assert.equal(result.days[0]?.report?.progressObservations.length, 1);
  assert.equal(result.days[0]?.report?.progressObservations[0]?.note, 'Observed');
  assert.equal(result.days[0]?.report?.detailPath, '/site-execution/reports/b');
  assert.equal(result.days[0]?.report?.totalManpower, 5);
  assert.equal(result.days[1]?.report, null);
  assert.equal('finance' in result, false);
  assert.equal('approvedBy' in result, false);
});

test('FM01-A ignores out-of-range reports and progress, rejects invalid week and duplicate source dates', () => {
  const result = buildWeeklySiteSummary('project-a', from, to,
    [source('out', '2026-10-25', 'SUBMITTED')],
    [{ reportId: 'out', activityId: 'act', activityCode: 'X', activityName: 'Outside',
       percentComplete: '100', note: null }]);
  assert.equal(result.totals.recordedDays, 0);
  assert.equal(result.days.every(day => day.report === null), true);
  assert.throws(() => buildWeeklySiteSummary('p', from, new Date('2026-11-02T00:00:00.000Z'), [], []),
    RangeError);
  assert.throws(() => buildWeeklySiteSummary('p', from, to,
    [source('one', '2026-10-26', 'DRAFT'), source('two', '2026-10-26', 'SUBMITTED')], []),
    RangeError);
});

const scope: DeadlineScope = {
  companyId: 'synthetic-company', projectId: 'synthetic-project', reportDate: '2026-12-25',
};
const cutoffCaptureAt = new Date('2026-12-25T09:30:00.000Z');
const scheduled = (overrides: Partial<SiteCalendar> = {}): SiteCalendar => ({
  id: 'calendar-1', projectId: scope.projectId, isActive: true, isDefault: true,
  calendarName: 'Synthetic working week', timezoneName: 'Asia/Bangkok',
  weekdays: Array.from({length: 7}, (_, i) => ({
    weekdayNo: i + 1, isWorking: i < 5, startTime: new Date('1970-01-01T08:00:00.000Z'),
  })),
  exceptions: [],
  ...overrides,
});
const calendar = scheduled();
const beforeCutoff = new Date('2026-12-28T00:59:59.999Z');
const atCutoff = new Date('2026-12-28T01:00:00.000Z');
const afterCutoff = new Date('2026-12-28T01:00:00.001Z');

function snapshot() {
  const result = captureReportDeadline(scope, [calendar], cutoffCaptureAt);
  assert.ok(result);
  return result;
}
function auditCreate(value: unknown = snapshot()) {
  return {
    action: 'CREATE', occurredAt: cutoffCaptureAt,
    oldValues: null,
    newValues: { reportDate: scope.reportDate + 'T00:00:00.000Z', deadlineSnapshot: value },
  };
}
function auditUpdate(oldDate: string, newDate: string, time: string, value: unknown = null) {
  return {
    action: 'UPDATE', occurredAt: new Date(time),
    oldValues: { reportDate: oldDate + 'T00:00:00.000Z' },
    newValues: { reportDate: newDate + 'T00:00:00.000Z', deadlineSnapshot: value },
  };
}

test('FM01 prospective report evidence uses the Project calendar and exact next workday in its configured timezone', () => {
  const companyDefault = scheduled({
    id: 'company-calendar', projectId: null, timezoneName: 'UTC',
  });
  const foreign = scheduled({
    id: 'foreign-calendar', projectId: 'another-project', timezoneName: 'UTC',
  });
  const result = captureReportDeadline(scope, [foreign, companyDefault, calendar], cutoffCaptureAt);
  assert.ok(result);
  assert.equal(result.calendarId, calendar.id);
  assert.equal(result.dueLocalDate, '2026-12-28');
  assert.equal(result.dueLocalStartTime, '08:00');
  assert.equal(result.deadlineAt, atCutoff.toISOString());
  assert.match(result.calendarFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(captureReportDeadline(scope, [foreign, companyDefault], cutoffCaptureAt)?.calendarId,
    companyDefault.id);
});

test('FM01 next planned shift respects the dated holiday and configured exception start', () => {
  const holiday = scheduled({ exceptions: [
    { exceptionDate: new Date('2026-12-28'), isWorkingOverride: false, startTime: null, reason: 'Synthetic holiday' },
    { exceptionDate: new Date('2026-12-29'), isWorkingOverride: true,
      startTime: new Date('1970-01-01T09:30:00Z'), reason: 'Synthetic changed shift' },
  ] });
  const result = captureReportDeadline(scope, [holiday], cutoffCaptureAt);
  assert.ok(result);
  assert.equal(result.dueLocalDate, '2026-12-29');
  assert.equal(result.deadlineAt, '2026-12-29T02:30:00.000Z');
  assert.equal(captureReportDeadline({ ...scope, reportDate: '2026-12-28' }, [holiday], cutoffCaptureAt), null);
});

test('FM01 before-next-workday is strict: one millisecond before passes; equality and one millisecond after do not', () => {
  const pinned = snapshot();
  assert.equal(assessSubmissionDeadline(pinned, scope, [calendar], beforeCutoff)?.status,
    'BEFORE_CAPTURED_DEADLINE');
  assert.equal(assessSubmissionDeadline(pinned, scope, [calendar], atCutoff)?.status,
    'AT_OR_AFTER_CAPTURED_DEADLINE');
  assert.equal(assessSubmissionDeadline(pinned, scope, [calendar], afterCutoff)?.status,
    'AT_OR_AFTER_CAPTURED_DEADLINE');
  assert.equal(assessSubmissionDeadline(pinned, scope, [calendar], new Date('2026-12-25T09:29:59Z')), null);
});

test('FM01 missing, ambiguous, foreign, incomplete and off-day calendars cannot establish a deadline', () => {
  assert.equal(captureReportDeadline(scope, [], cutoffCaptureAt), null);
  assert.equal(captureReportDeadline(scope, [calendar, scheduled({id:'duplicate'})], cutoffCaptureAt), null);
  assert.equal(captureReportDeadline(scope, [scheduled({projectId:'foreign'})], cutoffCaptureAt), null);
  assert.equal(captureReportDeadline(scope, [scheduled({weekdays: calendar.weekdays.slice(0, 6)})], cutoffCaptureAt), null);
  assert.equal(captureReportDeadline(scope, [scheduled({timezoneName:'not-a-zone'})], cutoffCaptureAt), null);
  assert.equal(captureReportDeadline({...scope, reportDate:'2026-12-26'}, [calendar], cutoffCaptureAt), null);
  assert.equal(captureReportDeadline(scope, [calendar], atCutoff)?.capturedAt, atCutoff.toISOString());
  assert.equal(captureReportDeadline(scope, [calendar], afterCutoff)?.capturedAt, afterCutoff.toISOString());
  const noShift = scheduled({weekdays: calendar.weekdays.map(row => ({...row, startTime:null}))});
  assert.equal(captureReportDeadline(scope, [noShift], cutoffCaptureAt), null);
  const seconds = scheduled({weekdays: calendar.weekdays.map(row => ({
    ...row, startTime: new Date('1970-01-01T08:00:30Z'),
  }))});
  assert.equal(captureReportDeadline(scope, [seconds], cutoffCaptureAt), null);
});

test('FM01 ambiguous and nonexistent DST local start times are not guessed', () => {
  const allDays = (time: string) => scheduled({
    timezoneName: 'America/New_York',
    weekdays: calendar.weekdays.map(row => ({
      ...row, isWorking: true, startTime: new Date('1970-01-01T' + time + ':00Z'),
    })),
  });
  assert.equal(captureReportDeadline({...scope, reportDate:'2026-03-07'}, [allDays('02:30')],
    new Date('2026-03-07T12:00:00Z')), null);
  assert.equal(captureReportDeadline({...scope, reportDate:'2026-10-31'}, [allDays('01:30')],
    new Date('2026-10-31T12:00:00Z')), null);
  const unambiguous = captureReportDeadline({...scope, reportDate:'2026-03-07'}, [allDays('03:30')],
    new Date('2026-03-07T12:00:00Z'));
  assert.equal(unambiguous?.deadlineAt, '2026-03-08T07:30:00.000Z');
});

test('FM01 calendar changes, scope/date mismatch or capture tampering remain unassessed', () => {
  const pinned = snapshot();
  const changed = scheduled({weekdays: calendar.weekdays.map(row => ({
    ...row, startTime: new Date('1970-01-01T07:00:00Z'),
  }))});
  assert.equal(assessSubmissionDeadline(pinned, scope, [changed], beforeCutoff), null);
  assert.equal(assessSubmissionDeadline(pinned, scope, [scheduled({id:'replacement'})], beforeCutoff), null);
  assert.equal(assessSubmissionDeadline(pinned, {...scope, companyId:'foreign'}, [calendar], beforeCutoff), null);
  assert.equal(assessSubmissionDeadline(pinned, {...scope, projectId:'foreign'}, [calendar], beforeCutoff), null);
  assert.equal(assessSubmissionDeadline(pinned, {...scope, reportDate:'2026-12-24'}, [calendar], beforeCutoff), null);
  assert.equal(assessSubmissionDeadline({...pinned, deadlineAt:'2026-12-28T01:01:00.000Z'},
    scope, [calendar], beforeCutoff), null);
  // Reordering equivalent persisted calendar rows is not a change.
  assert.equal(assessSubmissionDeadline(pinned, scope, [
    scheduled({weekdays:[...calendar.weekdays].reverse()}),
  ], beforeCutoff)?.status, 'BEFORE_CAPTURED_DEADLINE');
});

test('FM01 ordinary edits and date round-trips preserve first valid capture; legacy and tied history remain unassessed', () => {
  const pinned = snapshot();
  // PostgreSQL audit timestamp can reflect the transaction start.
  const initial = {...auditCreate(pinned), occurredAt: new Date('2026-12-25T09:29:59Z')};
  const edit = auditUpdate(scope.reportDate, scope.reportDate, '2026-12-26T10:00:00Z');
  assert.deepEqual(latestDraftDeadline([edit, initial], scope), pinned);
  assert.equal(latestDraftDeadline([auditCreate(null)], scope), null);
  const away = auditUpdate(scope.reportDate, '2026-12-24', '2026-12-26T10:00:01Z');
  const back = auditUpdate('2026-12-24', scope.reportDate, '2026-12-28T10:00:00Z');
  assert.deepEqual(latestDraftDeadline([initial, away, back], scope), pinned);
  assert.equal(assessSubmissionDeadline(latestDraftDeadline([initial, away, back], scope),
    scope, [calendar], new Date('2026-12-28T10:01:00Z'))?.status, 'AT_OR_AFTER_CAPTURED_DEADLINE');
  const fresh = {...pinned, capturedAt: '2026-12-26T11:00:00.000Z'};
  const backInTime = auditUpdate('2026-12-24', scope.reportDate, '2026-12-26T11:00:00Z', fresh);
  assert.deepEqual(latestDraftDeadline([backInTime, initial, away], scope), pinned);
  // A broken chain or a different current date must not select an old snapshot.
  assert.equal(latestDraftDeadline([initial, away], scope), null);
  assert.equal(latestDraftDeadline([initial, backInTime], scope), null);
  const legacy = {...initial, newValues: {reportDate:scope.reportDate+'T00:00:00.000Z'}};
  assert.equal(latestDraftDeadline([legacy, away, backInTime], scope), null);
  assert.equal(latestDraftDeadline([initial, away, {...backInTime, occurredAt: away.occurredAt}], scope), null);
  assert.equal(latestDraftDeadline([initial, initial], scope), null);
});

test('FM01 weekly readback binds exactly one immutable submit event to Company, Project, date and submitted timestamp', () => {
  const evidence = assessSubmissionDeadline(snapshot(), scope, [calendar], atCutoff);
  assert.ok(evidence);
  const event = {newValues:{status:'SUBMITTED', submittedAt:atCutoff.toISOString(),
    submissionDeadlineEvidence:evidence}};
  assert.deepEqual(readSubmissionDeadline([event], scope, atCutoff), evidence);
  // No reliance on any live calendar at readback.
  assert.equal(readSubmissionDeadline([], scope, atCutoff), null);
  assert.equal(readSubmissionDeadline([event, event], scope, atCutoff), null);
  assert.equal(readSubmissionDeadline([event], scope, null), null);
  assert.equal(readSubmissionDeadline([event], scope, afterCutoff), null);
  assert.equal(readSubmissionDeadline([event], {...scope, companyId:'foreign'}, atCutoff), null);
  assert.equal(readSubmissionDeadline([event], {...scope, projectId:'foreign'}, atCutoff), null);
  assert.equal(readSubmissionDeadline([event], {...scope, reportDate:'2026-12-24'}, atCutoff), null);
  assert.equal(readSubmissionDeadline([{newValues:{...event.newValues, submissionDeadlineEvidence:{
    ...evidence, status:'BEFORE_CAPTURED_DEADLINE',
  }}}], scope, atCutoff), null);
  assert.equal(readSubmissionDeadline([{newValues:{status:'SUBMITTED', submittedAt:atCutoff.toISOString()}}],
    scope, atCutoff), null);
});

test('FM01 review fingerprint binds assessed timing while preserving the legacy unassessed hash', () => {
  const week = buildWeeklySiteSummary(scope.projectId, new Date('2026-12-21'), new Date('2026-12-27'),
    [{...source('report-a', scope.reportDate, 'SUBMITTED'), submittedAt: atCutoff}], []);
  const old = weeklyReviewFingerprint(week, new Map(), null, ['doc-a']);
  assert.equal(weeklyReviewFingerprint(week, new Map(), null, ['doc-a'], new Map([['report-a', null]])), old);
  const evidence = assessSubmissionDeadline(snapshot(), scope, [calendar], atCutoff);
  assert.ok(evidence);
  assert.notEqual(weeklyReviewFingerprint(week, new Map(), null, ['doc-a'],
    new Map([['report-a', evidence]])), old);
  assert.equal(weeklyReviewFingerprint(week, new Map(), null, ['doc-a'],
    new Map([['foreign-report', evidence]])), old);
});

test('FM01 prospective capture and actual submission survive the canonical audit serialization round trip', () => {
  const capture = snapshot();
  const created = {
    action: 'CREATE', occurredAt: cutoffCaptureAt, oldValues: null,
    newValues: sanitizeAuditValue({reportDate: new Date(scope.reportDate), deadlineSnapshot: capture}),
  };
  const pinned = latestDraftDeadline([created], scope);
  assert.deepEqual(pinned, capture);
  const result = assessSubmissionDeadline(pinned, scope, [calendar], atCutoff);
  assert.ok(result);
  const event = {
    newValues: sanitizeAuditValue({status:'SUBMITTED', submittedAt:atCutoff, submissionDeadlineEvidence:result}),
  };
  assert.deepEqual(readSubmissionDeadline([event], scope, atCutoff), result);
});


test('FM01 written at or after the cutoff is distinct from an early-written late submission', () => {
  for (const writtenAt of [atCutoff, afterCutoff]) {
    const capture = captureReportDeadline(scope, [calendar], writtenAt);
    assert.ok(capture);
    const submittedAt = new Date(writtenAt.getTime() + 1000);
    const result = assessSubmissionDeadline(capture, scope, [calendar], submittedAt);
    assert.equal(result?.status, 'WRITTEN_AT_OR_AFTER_CAPTURED_DEADLINE');
    const event = {newValues:sanitizeAuditValue({status:'SUBMITTED', submittedAt,
      submissionDeadlineEvidence:result})};
    assert.deepEqual(readSubmissionDeadline([event], scope, submittedAt), result);
    assert.equal(readSubmissionDeadline([{newValues:sanitizeAuditValue({status:'SUBMITTED', submittedAt,
      submissionDeadlineEvidence:{...result, status:'AT_OR_AFTER_CAPTURED_DEADLINE'}})}],
    scope, submittedAt), null);
    assert.equal(assessSubmissionDeadline(capture, scope, [calendar], beforeCutoff), null);
  }
});

test('FM01 unrelated future calendar exception preserves resolved cutoff and original audit fingerprint', () => {
  const pinned = snapshot();
  const revised = scheduled({exceptions:[{
    exceptionDate:new Date('2027-04-15'), isWorkingOverride:false, startTime:null, reason:'Unrelated future holiday',
  }]});
  const current = captureReportDeadline(scope, [revised], cutoffCaptureAt);
  assert.notEqual(current?.calendarFingerprint, pinned.calendarFingerprint);
  const evidence = assessSubmissionDeadline(pinned, scope, [revised], afterCutoff);
  assert.equal(evidence?.status, 'AT_OR_AFTER_CAPTURED_DEADLINE');
  assert.equal(evidence?.calendarFingerprint, pinned.calendarFingerprint);
  const changedCutoff = scheduled({exceptions:[{
    exceptionDate:new Date('2026-12-28'), isWorkingOverride:false, startTime:null, reason:'Changes cutoff',
  }]});
  assert.equal(assessSubmissionDeadline(pinned, scope, [changedCutoff], afterCutoff), null);
});

test('FM01 a report written late stays late whatever happens to the calendar afterwards', () => {
  const late = captureReportDeadline(scope, [calendar], afterCutoff);
  assert.ok(late);
  const submittedAt = new Date(afterCutoff.getTime() + 1000);
  const laterCalendars: SiteCalendar[][] = [
    [scheduled({exceptions:[{exceptionDate:new Date('2026-12-28'), isWorkingOverride:false,
      startTime:null, reason:'Holiday added on the due date'}]})],
    [scheduled({weekdays: calendar.weekdays.map(row => ({
      ...row, startTime: new Date('1970-01-01T08:30:00Z'),
    }))})],
    [scheduled({id:'replacement'})],
    [],
  ];
  for (const calendars of laterCalendars) {
    const evidence = assessSubmissionDeadline(late, scope, calendars, submittedAt);
    assert.deepEqual(evidence, {...late, submittedAt: submittedAt.toISOString(),
      status:'WRITTEN_AT_OR_AFTER_CAPTURED_DEADLINE'});
    // Only a proven late capture is exempt: an on-time one is still rechecked.
    assert.equal(assessSubmissionDeadline(snapshot(), scope, calendars, submittedAt), null);
  }
  assert.equal(assessSubmissionDeadline({...late, deadlineAt:'2026-12-28T00:59:00.000Z'},
    scope, [calendar], submittedAt), null);
  assert.equal(assessSubmissionDeadline(late, {...scope, projectId:'foreign'}, [calendar], submittedAt), null);
});

test('FM01 first valid new date entry stays pinned, but an unknown earlier entry cannot be declared retrospectively written late', () => {
  const original = auditCreate(null);
  const away = auditUpdate(scope.reportDate, '2026-12-24', '2026-12-26T10:00:01Z');
  const late = captureReportDeadline(scope, [calendar], afterCutoff);
  assert.ok(late);
  const backLate = auditUpdate('2026-12-24', scope.reportDate, '2026-12-28T10:00:00Z', late);
  assert.equal(latestDraftDeadline([original, away, backLate], scope), null);
  const early = {...snapshot(), capturedAt:'2026-12-26T11:00:00.000Z'};
  const backEarly = auditUpdate('2026-12-24', scope.reportDate, '2026-12-26T11:00:00Z', early);
  assert.deepEqual(latestDraftDeadline([original, away, backEarly], scope), early);
  // First entry for a new date after cutoff is legitimate late-written evidence.
  const initialDifferent = {...auditCreate(null),
    newValues:{reportDate:'2026-12-24T00:00:00.000Z', deadlineSnapshot:null}};
  assert.deepEqual(latestDraftDeadline([initialDifferent, backLate], scope), late);
});

test('FM01 create retries only rolled-back serialization conflicts, at most twice', async () => {
  const conflict = {code:'P2034'};
  const duplicate = {code:'P2002'};
  const isConflict = (error: unknown) => error === conflict;
  let attempts = 0;
  assert.equal(await retryNewDailyReport(async () => {
    if (++attempts < 3) throw conflict;
    return 'one committed report';
  }, isConflict), 'one committed report');
  assert.equal(attempts, 3);
  attempts = 0;
  await assert.rejects(retryNewDailyReport(async () => {
    attempts++; throw conflict;
  }, isConflict), reason => reason === conflict);
  assert.equal(attempts, 3);
  attempts = 0;
  await assert.rejects(retryNewDailyReport(async () => {
    attempts++; throw duplicate;
  }, isConflict), reason => reason === duplicate);
  assert.equal(attempts, 1);
});


test('FM01 late-written draft is warned without inventing a submitted timestamp and binds the weekly review source', () => {
  const capture = captureReportDeadline(scope, [calendar], afterCutoff);
  const draftWarning = assessDraftWrittenLate(capture, scope);
  assert.equal(draftWarning?.status, 'WRITTEN_AT_OR_AFTER_CAPTURED_DEADLINE');
  assert.ok(draftWarning);
  assert.equal('submittedAt' in draftWarning, false);
  assert.equal(assessDraftWrittenLate(snapshot(), scope), null);
  assert.equal(assessDraftWrittenLate(capture, {...scope, companyId:'foreign'}), null);
  assert.equal(assessDraftWrittenLate(capture, {...scope, projectId:'foreign'}), null);
  const week = buildWeeklySiteSummary(scope.projectId, new Date('2026-12-21'), new Date('2026-12-27'),
    [source('draft-a', scope.reportDate, 'DRAFT')], []);
  const old = weeklyReviewFingerprint(week, new Map());
  assert.equal(weeklyReviewFingerprint(week, new Map(), null, [], new Map(), new Map([['draft-a',null]])), old);
  assert.notEqual(weeklyReviewFingerprint(week, new Map(), null, [], new Map(),
    new Map([['draft-a',draftWarning]])), old);
});
