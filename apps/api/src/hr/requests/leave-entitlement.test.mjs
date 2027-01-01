import test from 'node:test';
import assert from 'node:assert/strict';
import {leaveEntitlement,oneYearAfter,reviewLeaveYear} from './leave-entitlement.ts';
const half=(kind,start,year)=>leaveEntitlement(kind,start,year).halfDays;
const day=(workDate,leaveType='ANNUAL',portion='FULL_DAY')=>({workDate,leaveType,portion});
const review=(over={})=>reviewLeaveYear({startDates:['2024-03-01'],endDate:null,year:2026,approved:[],...over});
const of=(result,kind)=>result.balances.find(b=>b.kind===kind);

test('annual leave: nothing before one year, then six-twelfths per counted month, then six days',()=>{
 assert.equal(half('ANNUAL','2025-06-15',2025),0);
 assert.equal(half('ANNUAL','2025-06-15',2026),7); // June counts: 7 months = 3.5 days
 assert.equal(half('ANNUAL','2025-06-16',2026),6); // from July: 6 months = 3 days
 assert.equal(half('ANNUAL','2025-06-15',2027),12);
 assert.equal(half('ANNUAL','2025-01-01',2026),12);
 assert.equal(half('ANNUAL','2025-12-16',2026),0);
 assert.equal(half('ANNUAL','2025-12-15',2026),1);
});
test('personal leave: first calendar year is proportional and rounded up to half a day',()=>{
 assert.equal(half('PERSONAL','2026-04-15',2026),5); // 9 months: 2.25 -> 2.5 days
 assert.equal(half('PERSONAL','2026-01-16',2026),6); // 11 months: 2.75 -> 3 days
 assert.equal(half('PERSONAL','2026-12-15',2026),1);
 assert.equal(half('PERSONAL','2026-12-16',2026),0);
 assert.equal(half('PERSONAL','2026-12-16',2027),6);
 assert.equal(half('PERSONAL','2026-12-16',2025),0);
});
test('leap-day start gives the same entitlement whichever day completes the year',()=>{
 assert.equal(oneYearAfter('2024-02-29'),'2025-03-01');
 assert.equal(half('ANNUAL','2024-02-29',2025),half('ANNUAL','2024-02-28',2025));
});
test('approved days reduce only their own type and year; other leave types are not deducted',()=>{
 const result=review({approved:[day('2026-05-04'),day('2026-05-05','ANNUAL','HALF_AM'),day('2026-05-05','PERSONAL','HALF_PM'),
  day('2026-05-06','SICK'),day('2026-05-07','UNPAID'),day('2025-05-04')]});
 assert.equal(result.status,'REVIEW_ONLY');
 assert.deepEqual([of(result,'ANNUAL').usedHalfDays,of(result,'ANNUAL').remainingHalfDays],[3,9]);
 assert.deepEqual([of(result,'PERSONAL').usedHalfDays,of(result,'PERSONAL').remainingHalfDays],[1,5]);
});
test('excess is reported for a separate unpaid request, never converted or made negative',()=>{
 const approved=['04','05','06','07'].map(d=>day('2026-05-'+d,'PERSONAL'));
 const personal=of(review({approved}),'PERSONAL');
 assert.deepEqual([personal.usedHalfDays,personal.remainingHalfDays,personal.excessHalfDays,personal.excessNeedsUnpaidRequest],[8,0,2,true]);
 assert.equal(of(review({approved}),'ANNUAL').excessNeedsUnpaidRequest,false);
});
test('annual leave taken before one year of service is excess and leaves the later entitlement whole',()=>{
 const annual=of(review({startDates:['2025-07-01'],approved:[day('2026-06-30'),day('2026-07-01')]}),'ANNUAL');
 assert.equal(annual.eligibleFrom,'2026-07-01');
 assert.deepEqual([annual.halfDays,annual.remainingHalfDays,annual.excessHalfDays],[6,4,2]);
});
test('open or inconsistent facts are held without a balance',()=>{
 const held=(over,hold)=>{const r=review(over);assert.equal(r.status,'HELD');assert.equal(r.balances,null);assert.ok(r.holds.includes(hold),r.holds.join());};
 held({startDates:[]},'EMPLOYMENT_START_UNRESOLVED');
 held({startDates:['2024-03-01','2025-01-01']},'EMPLOYMENT_START_UNRESOLVED');
 held({startDates:['2027-01-01']},'NOT_EMPLOYED_IN_YEAR');
 held({endDate:'2025-12-31'},'NOT_EMPLOYED_IN_YEAR');
 held({endDate:'2026-08-31'},'LEAVING_YEAR_RULE_MISSING');
 held({approved:[day('2026-05-04','ลาพักร้อน')]},'LEAVE_TYPE_UNCLASSIFIED');
 held({approved:[day('2026-05-04'),day('2026-05-04','SICK','HALF_AM')]},'LEAVE_DAY_CONFLICT');
 held({approved:[day('2026-05-04','ANNUAL',null)]},'LEAVE_DAY_CONFLICT');
 held({startDates:['2026-03-01'],approved:[day('2026-02-01','PERSONAL')]},'LEAVE_OUTSIDE_EMPLOYMENT');
 assert.equal(review({endDate:'2027-01-31'}).status,'REVIEW_ONLY');
});
test('malformed dates and years are refused',()=>{
 for(const start of ['2026-02-30','2026-2-3','x'])assert.throws(()=>leaveEntitlement('ANNUAL',start,2026),/HR_LEAVE_DATE_INVALID/);
 for(const year of [1999,2026.5,NaN])assert.throws(()=>leaveEntitlement('ANNUAL','2025-01-01',year),/HR_LEAVE_YEAR_INVALID/);
 assert.throws(()=>review({endDate:'2024-01-01'}),/HR_LEAVE_DATE_INVALID/);
});
