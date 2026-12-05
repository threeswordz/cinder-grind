import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {confirmedPayrollPeriod as period,decodePayrollEvidence as decode} from './hr-payroll-canonical-input.ts';
const pin={batchId:randomUUID(),revisionId:randomUUID(),version:2,lineId:randomUUID()};
test('confirmed half-period boundary and fixed scheduled pay date',()=>{
  assert.deepEqual(period('2026-12-15'),{start:'2026-12-01',end:'2026-12-15',scheduledPayDate:'2026-12-20'});
  assert.deepEqual(period('2026-12-16'),{start:'2026-12-16',end:'2026-12-31',scheduledPayDate:'2027-01-05'});
});
test('February leap and non-leap month end, no inferred holiday adjustment',()=>{
  assert.deepEqual(period('2028-02-29'),{start:'2028-02-16',end:'2028-02-29',scheduledPayDate:'2028-03-05'});
  assert.deepEqual(period('2027-02-28'),{start:'2027-02-16',end:'2027-02-28',scheduledPayDate:'2027-03-05'});
  for(const date of ['2026-02-29','2026-11-31','2026-2-01','0000-01-01','9999-12-31'])assert.throws(()=>period(date),/HR_PAY_PERIOD_INVALID/);
});
test('stored pin decoder preserves exact identity and explicitly captured empty selection',()=>{
  assert.deepEqual(decode([pin],[]),{attendancePins:[pin],selectedIntervals:[]});
  assert.deepEqual(decode([pin],[{...pin,startMinute:1020,endMinute:1080}]),{attendancePins:[pin],selectedIntervals:[{...pin,startMinute:1020,endMinute:1080}]});
  const input=[{...pin}];const result=decode(input,[]);input[0].version=99;assert.equal(result.attendancePins[0].version,2);
});
test('missing malformed duplicate or expanded stored JSON fails closed',()=>{
  for(const [pins,selected] of [[null,[]],[[],[]],[[pin,pin],[]],[[{...pin,secret:'private'}],[]],[[{...pin,version:'2'}],[]],[[pin],null],[[pin],[{...pin,startMinute:1080,endMinute:1020}]],[[pin],[{...pin,startMinute:0,endMinute:1441}]],[[pin],[{...pin,startMinute:0,endMinute:1,other:'unknown'}]]])assert.throws(()=>decode(pins,selected),/HR_PAYROLL_PIN_INVALID/);
});
