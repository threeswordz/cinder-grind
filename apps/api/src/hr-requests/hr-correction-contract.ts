import * as input from '../hr/hr-input';

export const subjects = ['ATTENDANCE', 'NAME', 'ADDRESS', 'PHONE', 'EMAIL', 'BANK', 'IDENTITY', 'FAMILY', 'OTHER'] as const;
export type Subject = typeof subjects[number];
/** Queue 11: office employees, foremen and storekeepers. */
export const askRights = ['hr.request.self', 'hr.request.foreman', 'hr.request.store'] as const;
/** Bank and identity numbers belong only in the encrypted HR record. Ten digits or more look like one. */
export const hasPrivateNumber = (value: string) => /\d{10}/.test(value.normalize('NFKC').replace(/[๐-๙]/g, digit => String(digit.charCodeAt(0) - 0x0e50)).replace(/[\s().,/_\u00ad\u2010-\u2015-]/g, ''));

export function askInput(raw: unknown, today: string) {
  const v = input.object(raw, ['requestKey', 'subject', 'workDate', 'detail']), subject = input.choice(v.subject, subjects), detail = input.text(v.detail, 500), attendance = subject === 'ATTENDANCE';
  if (attendance !== (v.workDate != null)) input.invalid();
  const workDate = attendance ? input.day(v.workDate) : null;
  if (workDate && workDate.toISOString().slice(0, 10) > today) input.invalid();
  return { id: input.uuid(v.requestKey), subject, workDate, detail, holdsNumber: subject !== 'PHONE' && hasPrivateNumber(detail) };
}
export function closeInput(raw: unknown) {
  const v = input.object(raw, ['state', 'note']), state = input.choice(v.state, ['DONE', 'DECLINED', 'CANCELLED'] as const), note = v.note == null ? null : input.text(v.note, 500);
  if (state === 'DECLINED' && !note || state === 'CANCELLED' && note) input.invalid();
  return { state, note, holdsNumber: note !== null && hasPrivateNumber(note) };
}
