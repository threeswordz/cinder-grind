import assert from 'node:assert/strict';
import test from 'node:test';

import { leaveNotes, paidLeaveUse } from '../../dist/hr-requests/leave-policy.js';

const entered = (dates, enteredOn) => dates.map(date => ({ date, enteredOn }));
test('sick leave always needs a certificate and is told the first day', () => {
  assert.deepEqual(leaveNotes('SICK', entered(['2026-03-10'], '2026-03-10')), ['CERTIFICATE_NEEDED']);
  assert.deepEqual(leaveNotes('SICK', entered(['2026-03-10'], '2026-03-12')), ['CERTIFICATE_NEEDED', 'AFTER_FIRST_DAY']);
  assert.deepEqual(leaveNotes('SICK', entered(['2026-03-11', '2026-03-10'], '2026-03-13')), ['CERTIFICATE_NEEDED', 'AFTER_FIRST_DAY', 'ENTERED_LATE']);
});
test('seven days notice for maternity and longer unpaid leave, the same day for one or two unpaid days', () => {
  assert.deepEqual(leaveNotes('MATERNITY', entered(['2026-03-10'], '2026-03-03')), []);
  assert.deepEqual(leaveNotes('MATERNITY', entered(['2026-03-10'], '2026-03-04')), ['SHORT_NOTICE']);
  assert.deepEqual(leaveNotes('UNPAID', entered(['2026-03-10', '2026-03-11'], '2026-03-10')), []);
  assert.deepEqual(leaveNotes('UNPAID', entered(['2026-03-10', '2026-03-11'], '2026-03-11')), ['AFTER_FIRST_DAY']);
  assert.deepEqual(leaveNotes('UNPAID', entered(['2026-03-10', '2026-03-11', '2026-03-12'], '2026-03-04')), ['SHORT_NOTICE']);
  assert.deepEqual(leaveNotes('ANNUAL', entered(['2026-03-10'], '2026-03-12')), []);
  assert.deepEqual(leaveNotes('ANNUAL', entered(['2026-03-10'], '2026-03-13')), ['ENTERED_LATE']);
  assert.deepEqual(leaveNotes(null, entered([], '2026-03-13')), []);
});
test('days a correction adds are judged from when they were added', () => {
  const first = entered(['2026-03-10'], '2026-03-10');
  assert.deepEqual(leaveNotes('SICK', [...first, ...entered(['2026-03-11', '2026-03-12'], '2026-03-20')]), ['CERTIFICATE_NEEDED', 'AFTER_FIRST_DAY', 'ENTERED_LATE']);
  assert.deepEqual(leaveNotes('SICK', [...first, ...entered(['2026-03-11', '2026-03-12'], '2026-03-11')]), ['CERTIFICATE_NEEDED']);
  assert.deepEqual(leaveNotes('MATERNITY', [...entered(['2026-03-10'], '2026-02-01'), ...entered(['2026-03-11'], '2026-03-09')]), ['SHORT_NOTICE']);
});
test('paid sick and maternity days are counted per year, and only the excess is beyond them', () => {
  const days = Array.from({ length: 31 }, (_, i) => ({ workDate: '2026-05-' + String(i + 1).padStart(2, '0'), leaveType: 'SICK', portion: 'FULL_DAY' }));
  const rows = [...days, days[0], { workDate: '2026-06-01', leaveType: 'SICK', portion: 'HALF_AM' }, { workDate: '2025-06-01', leaveType: 'SICK', portion: 'FULL_DAY' }, { workDate: '2026-07-01', leaveType: 'ANNUAL', portion: 'FULL_DAY' }];
  assert.deepEqual(paidLeaveUse(rows, 2026), [{ kind: 'SICK', usedHalfDays: 63, paidHalfDays: 60, beyondHalfDays: 3 }, { kind: 'MATERNITY', usedHalfDays: 0, paidHalfDays: 196, beyondHalfDays: 0 }]);
});
