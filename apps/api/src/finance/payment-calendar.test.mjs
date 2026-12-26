import assert from 'node:assert/strict';
import test from 'node:test';
import {isPayDate,payDateFor,payDates,upcomingPayDates} from '../../dist/finance/payment-calendar.js';
const office=(...closed)=>({weekdays:[1,2,3,4,5,6,7].map(n=>({weekdayNo:n,isWorking:n<6})),exceptions:closed.map(d=>({exceptionDate:new Date(d),isWorkingOverride:false}))});
test('the 15th and month end move back to a working day, with documents 7 working days earlier',()=>{
 // 15 January 2026 is a Thursday; 31 January is a Saturday.
 assert.deepEqual(payDates(office(),2026,1),[{nominal:'2026-01-15',payOn:'2026-01-15',documentsBy:'2026-01-06'},{nominal:'2026-01-31',payOn:'2026-01-30',documentsBy:'2026-01-21'}]);
 assert.deepEqual(payDates(office('2026-01-15','2026-01-14','2026-01-06'),2026,1)[0],{nominal:'2026-01-15',payOn:'2026-01-13',documentsBy:'2026-01-01'});
 assert.equal(payDates(office(),2028,2)[1].nominal,'2028-02-29');
});
test('a working weekend set by exception counts as a payment date',()=>{
 const c={...office(),exceptions:[{exceptionDate:new Date('2026-01-31'),isWorkingOverride:true}]};
 assert.equal(isPayDate(c,'2026-01-31'),true);assert.equal(isPayDate(c,'2026-01-30'),false);assert.equal(isPayDate(office(),'2026-01-30'),true);
});
test('items wait for the first date whose document deadline they met; dates cross the year',()=>{
 const rows=upcomingPayDates(office(),'2026-12-16',3);assert.deepEqual(rows.map(r=>r.payOn),['2026-12-31','2027-01-15','2027-01-29']);
 assert.equal(payDateFor(rows,'2026-12-22'),'2026-12-31');assert.equal(payDateFor(rows,'2026-12-23'),'2027-01-15');assert.equal(payDateFor(rows,'2027-06-01'),null);
});
test('an incomplete or fully closed calendar gives no dates',()=>{
 for(const c of [{weekdays:[],exceptions:[]},{weekdays:office().weekdays.slice(1),exceptions:[]},{weekdays:office().weekdays.map(d=>({...d,isWorking:false})),exceptions:[]}]){assert.equal(payDates(c,2026,1),null);assert.equal(isPayDate(c,'2026-01-15'),null);assert.equal(upcomingPayDates(c,'2026-01-01'),null);}
});
