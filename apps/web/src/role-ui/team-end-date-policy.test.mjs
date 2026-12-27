import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canChangeLastDay, lastDayChange, lastDayHasPassed, memberLastDay, teamEndDateText, thaiToday,
} from '../projects/team-end-date-policy.ts';

const member = { startDate: '2026-12-01T00:00:00.000Z', endDate: '2026-12-31T00:00:00.000Z' };

test('sends only a real change to the last day', () => {
  assert.equal(memberLastDay(member.endDate), '2026-12-31');
  assert.equal(memberLastDay(null), '');
  assert.equal(lastDayChange(member, '2026-12-31'), null);
  assert.deepEqual(lastDayChange(member, '2027-01-15'), { endDate: '2027-01-15' });
  assert.deepEqual(lastDayChange(member, ''), { endDate: null });
  assert.equal(lastDayChange({ ...member, endDate: null }, ''), null);
  assert.equal(lastDayChange(member, '2026-11-30'), null, 'before the first day');
  assert.equal(lastDayChange(member, '15/01/2027'), null);
});
test('warns only when access would end straight away, on the Thailand date', () => {
  assert.equal(thaiToday(new Date('2026-12-26T16:59:59Z')), '2026-12-26');
  assert.equal(thaiToday(new Date('2026-12-26T17:00:00Z')), '2026-12-27');
  assert.equal(lastDayHasPassed('2026-12-25', '2026-12-26'), true);
  assert.equal(lastDayHasPassed('2026-12-26', '2026-12-26'), false);
  assert.equal(lastDayHasPassed('', '2026-12-26'), false);
});
test('only a team manager can change an active ordinary member', () => {
  const row = { isActive: true, projectRole: 'Site team' };
  assert.equal(canChangeLastDay(row, true), true);
  assert.equal(canChangeLastDay(row, false), false);
  assert.equal(canChangeLastDay({ ...row, isActive: false }, true), false);
  assert.equal(canChangeLastDay({ ...row, projectRole: ' Temporary store COVER ' }, true), false);
});
test('every language has all the wording', () => {
  const keys = Object.keys(teamEndDateText('en'));
  for (const locale of ['th', 'zh-TW']) {
    assert.deepEqual(Object.keys(teamEndDateText(locale)), keys);
    for (const key of keys) assert.ok(teamEndDateText(locale)[key].trim());
  }
});
