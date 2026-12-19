import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
const hooks=registerHooks({resolve(s,c,n){if(c.parentURL?.endsWith('.ts')&&s.startsWith('.')&&!/\.[mc]?[jt]s$/.test(s))return n(s+'.ts',c);return n(s,c);}});
const {calculateConfirmedMonthlyAllowances:calculate}=await import('./hr-payroll-confirmed-monthly-allowances.ts');
hooks.deregister();
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const [companyId,employeeId,employmentRevisionId,entitlementRevisionId,approvalInstanceId,payoutId]=Array.from({length:6},(_,i)=>id(i+1));
const e={companyId,employeeId,employmentRevisionId,entitlementRevisionId,approvalInstanceId,position:'MANAGER',effectiveFrom:'2026-11-01',effectiveThrough:null,
 earnedMonth:'2026-11',scheduledPayDate:'2026-12-05',approvalState:'APPROVED',policySource:'DEC-049-2026-11-17-SECTION-1'};
const run=(rows=[e],prior=[],period='2026-11-16')=>calculate(companyId,employeeId,period,rows,prior);
test('all seven Owner-approved monthly role rates; dashes omit lines, two allowances do not imply other additions',()=>{
 const cases=[['MANAGER',['2000.00']],['HEAD_FOREMAN',['1000.00']],['FOREMAN',['300.00']],['STOREKEEPER',['500.00']],['PICKUP_DRIVER',['300.00','600.00']],['SIX_WHEEL_DRIVER',['300.00','1000.00']],['EXCAVATOR_OPERATOR',['1000.00']]];
 for(const [position,amounts] of cases){
  const r=run([{...e,position}]);assert.equal(r.state,'CONFIRMED_FIXED_MONTHLY_ALLOWANCES_CALCULATED');
  assert.deepEqual(r.lines.map(l=>l.amountTHB),amounts);
  assert.equal(r.totalTHB,amounts.reduce((n,s)=>n+Number(s),0).toFixed(2));
  assert.equal(r.calculationAdmission,false);assert.equal(r.postingAuthorized,false);
  assert.match(r.evidencePin,/^[0-9a-f]{64}$/);
 }
});
test('only the approved 5th-date period computes, never infer a bank holiday shift',()=>{
 assert.equal(run([e],[],'2026-11-01').state,'MONTHLY_ALLOWANCE_NOT_DUE_THIS_PERIOD');
 assert.equal(run([{...e,scheduledPayDate:'2026-12-04'}]).reason,'MONTHLY_ALLOWANCE_ENTITLEMENT_HOLD');
 assert.equal(run([{...e,scheduledPayDate:'2027-01-05'}]).state,'MONTHLY_ALLOWANCE_NOT_DUE_THIS_PERIOD');
});
test('missing/stacked or partially effective entitlements hold; no defaults or inferred proration',()=>{
 for(const rows of [[],[e,e],[e,{...e,position:'FOREMAN'}]])assert.equal(run(rows).reason,'MONTHLY_ALLOWANCE_EXACT_ENTITLEMENT_REQUIRED');
 for(const partial of [{effectiveFrom:'2026-11-02'},{effectiveThrough:'2026-11-29'}])
  assert.equal(run([{...e,...partial}]).reason,'MONTHLY_ALLOWANCE_PARTIAL_EFFECTIVITY_HOLD');
 for(const invalid of [{position:'OTHER'},{approvalState:'SUBMITTED'},{policySource:'UNAPPROVED'},{companyId:id(8)},{earnedMonth:'2026-13'},{employmentRevisionId:'unknown'}])
  assert.equal(run([{...e,...invalid}]).reason,'MONTHLY_ALLOWANCE_ENTITLEMENT_HOLD');
});
test('duplicate/foreign payout evidence holds; a prior different month cannot duplicate the selected allowance',()=>{
 const prior={companyId,employeeId,earnedMonth:e.earnedMonth,kind:'TELEPHONE',payoutId};
 assert.equal(run([e],[prior]).reason,'MONTHLY_ALLOWANCE_ALREADY_PAID_HOLD');
 assert.equal(run([e],[prior,prior]).reason,'MONTHLY_ALLOWANCE_DUPLICATE_PAYOUT_HOLD');
 assert.equal(run([e],[{...prior,employeeId:id(7)}]).reason,'MONTHLY_ALLOWANCE_PAYOUT_SCOPE_HOLD');
 assert.equal(run([e],[{...prior,earnedMonth:'2026-10'}]).state,'CONFIRMED_FIXED_MONTHLY_ALLOWANCES_CALCULATED');
});
test('calculation deterministic, pins change for separate retained revision',()=>{
 assert.deepEqual(run(),run());assert.notEqual(run().evidencePin,run([{...e,entitlementRevisionId:id(12)}]).evidencePin);
});
