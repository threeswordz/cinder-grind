import assert from 'node:assert/strict';
import test from 'node:test';
import { askBody, clock, closeBody, correctionWords, emptyAsk, hours, subjects } from '../hr/hr-correction-policy.ts';

test('every label exists in Thai and Traditional Chinese', () => {
  for (const [locale, script] of [['th', /\p{Script=Thai}/u], ['zh-TW', /\p{Script=Han}/u]]) { assert.deepEqual(Object.keys(correctionWords[locale]).sort(), Object.keys(correctionWords.en).sort());
    for (const [key, value] of Object.entries(correctionWords[locale])) assert.match(value, script, locale + ' ' + key); }
  for (const name of subjects) assert.ok(correctionWords.en[name]);
});
test('a request is complete before it is sent, and only attendance carries a date', () => {
  const form = { subject: 'ATTENDANCE', workDate: '2026-12-27', detail: ' Left at 18:30 ' };
  assert.deepEqual(askBody(form, '2026-12-27'), { subject: 'ATTENDANCE', workDate: '2026-12-27', detail: 'Left at 18:30' }); assert.deepEqual(askBody({ ...form, subject: 'NAME' }, '2026-12-27'), { subject: 'NAME', detail: 'Left at 18:30' });
  for (const bad of [emptyAsk, { ...form, detail: ' ' }, { ...form, workDate: '' }, { ...form, workDate: '2026-12-28' }]) assert.equal(askBody(bad, '2026-12-27'), null);
  assert.deepEqual([closeBody('DONE', ' '), closeBody('DECLINED', ' '), closeBody('DECLINED', ' No ')], [{ state: 'DONE' }, null, { state: 'DECLINED', note: 'No' }]);
});
test('times are shown as a clock, also past midnight', () => { assert.deepEqual([clock(480), clock(1440), clock(1530), hours(780)], ['08:00', '00:00', '01:30 +1', '13:00']); });
