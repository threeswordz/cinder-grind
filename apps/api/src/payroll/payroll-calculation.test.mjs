import assert from 'node:assert/strict';
import test from 'node:test';
import {calculatePay,roundedMinutes} from '../../dist/payroll/payroll-calculation.js';
// Synthetic percentages only; they are not statutory figures.
const setting={otWorkday:'1.5',workHoliday:'1',otHoliday:'3',ssoEmployeePercent:'5',ssoCompanyPercent:'5',ssoMonthlyCap:'875',ssoComponents:['BASE'],fundEmployeePercent:'1',fundCompanyPercent:'2',fundComponents:['BASE']};
const rates={baseRate:'30000',position:'0',housingFood:'0',telephone:'0',vehicleCare:'0',fundOpeningEmployee:null,fundOpeningCompany:null},none={workedMinutes:null,timeNote:null,time:[],tax:'0',priorSso:null,adjustments:[]};
const run=(c={},input={},r={})=>calculatePay({period:{start:'2026-01-16',end:'2026-01-31'},basis:'MONTHLY',employedFrom:'2025-01-01',employedThrough:null,setting,firstHalfSso:{employee:'0',company:'0'},fundBefore:{employee:'0',company:'0'},...c,rates:{...rates,...r},input:{...none,...input}});
const line=(r,code)=>r.lines.find(l=>l.code===code)?.amount,t=(kind,minutes,date='2026-01-20')=>({date,kind,minutes});
test('the company examples for monthly pay hold in long and short months',()=>{
 assert.equal(line(run({employedFrom:'2026-01-16'}),'BASE'),'15000.00');assert.equal(line(run({period:{start:'2026-02-16',end:'2026-02-28'},employedFrom:'2026-02-16'}),'BASE'),'15000.00');
 const r=run({employedFrom:'2026-01-20'});assert.deepEqual([line(r,'BASE'),r.eligibleDays,r.warnings],['12000.00',12,['PARTIAL_PERIOD_ALLOWANCES']]);
});
test('the company rounding tables for overtime and lateness hold at every boundary',()=>{
 for(const [m,ot,late] of [[0,0,0],[1,0,30],[29,0,30],[30,30,30],[35,30,30],[36,30,60],[55,30,60],[56,60,60],[59,60,60],[60,60,60],[80,60,90],[110,90,120]])assert.deepEqual([roundedMinutes('OT',m),roundedMinutes('LATE',m)],[ot,late],String(m));
});
test('absence, lateness and overtime use the salary divided by 30 and 8',()=>{
 const r=run({},{time:[t('ABSENT',480),t('LATE',20),t('OT_WORKDAY',80),t('OT_WORKDAY',20,'2026-01-21')]});
 assert.deepEqual([line(r,'ABSENT'),line(r,'LATE'),line(r,'OT_WORKDAY')],['-1000.00','-62.50','187.50']);
});
test('a daily worker is paid for real hours and lateness is deducted once',()=>{
 const daily={basis:'DAILY'},r={baseRate:'400',position:'50'};assert.deepEqual([line(run(daily,{workedMinutes:240},r),'BASE'),line(run(daily,{workedMinutes:240},r),'POSITION')],['200.00','25.00']);
 const late=run(daily,{workedMinutes:460,time:[t('LATE',20)]},r);assert.deepEqual([line(late,'BASE'),line(late,'LATE')],['400.00','-25.00']);
 assert.ok(run(daily,{},r).problems.includes('WORKED_TIME_MISSING'));
});
test('allowances follow their own pay dates',()=>{
 const r={position:'1000',housingFood:'800',telephone:'300',vehicleCare:'600'},first=run({period:{start:'2026-01-01',end:'2026-01-15'}},{},r),second=run({},{},r),get=x=>['POSITION','HOUSING_FOOD','TELEPHONE','VEHICLE_CARE'].map(c=>line(x,c));
 assert.deepEqual(get(first),['1000.00','400.00',undefined,undefined]);assert.deepEqual(get(second),[undefined,'400.00','300.00','600.00']);
});
test('social security stops at the monthly limit across both halves',()=>{
 const r=run({firstHalfSso:{employee:'450',company:'450'}},{},{baseRate:'18800'});assert.deepEqual([r.sso,r.company.sso],['425.00','425.00']);
 assert.ok(run({firstHalfSso:null}).problems.includes('FIRST_HALF_SSO_UNKNOWN'));assert.equal(run({firstHalfSso:null},{priorSso:{employee:'800',company:'800'}}).sso,'75.00');
});
test('missing accountant figures stop the payroll instead of counting as zero',()=>{
 const r=run({setting:null},{tax:null});assert.deepEqual(r.problems,['SETTINGS_NOT_APPROVED','TAX_MISSING']);assert.ok(run({},{adjustments:[{amount:'-99999',note:'x'}]}).problems.includes('NEGATIVE_NET'));
});
test('fund totals add earlier balances and say when the opening balance is unknown',()=>{
 const r=run({fundBefore:{employee:'10',company:'20'}},{},{fundOpeningEmployee:'100',fundOpeningCompany:'200'});assert.deepEqual(r.fund,{employee:'260.00',company:'520.00',total:'780.00',complete:true});assert.equal(run().fund.complete,false);
});
test('amounts divide the salary last, so a half satang rounds up',()=>{
 const r=run({},{time:[t('OT_WORKDAY',60)]},{baseRate:'30100'});assert.equal(line(r,'OT_WORKDAY'),'188.13');
});
test('time dated outside the employment stops the payroll',()=>{
 const later=run({employedFrom:'2026-01-20'},{time:[t('ABSENT',480,'2026-01-18')]}),gone=run({employedThrough:'2026-01-25'},{time:[t('OT_WORKDAY',60,'2026-01-26')]});
 for(const r of [later,gone])assert.ok(r.problems.includes('TIME_OUTSIDE_EMPLOYMENT'));
 assert.ok(!run({employedFrom:'2026-01-20'},{time:[t('ABSENT',480)]}).problems.includes('TIME_OUTSIDE_EMPLOYMENT'));
});
