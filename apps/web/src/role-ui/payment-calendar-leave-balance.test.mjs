import assert from 'node:assert/strict';
import test from 'node:test';
import {canSeeCalendar,groups,itemNotes,total} from '../finance/payment-calendar-policy.ts';
import {balanceLines,daysText} from '../hr/leave-balance-policy.ts';
const item=(o={})=>({kind:'BILL',id:'1',amount:'10.10',readyOn:'2026-01-05',dueDate:null,payOn:'2026-01-15',openPayments:[],...o}),dates=[{nominal:'2026-01-15',payOn:'2026-01-15',documentsBy:'2026-01-06'}];
test('payments are grouped by day and totalled to the satang',()=>{
 const rows=groups({today:'2026-01-07',dates,items:[item({payOn:null}),item(),item({kind:'INSTALMENT',payOn:'2026-01-09',dueDate:'2026-01-09'})]});
 assert.deepEqual(rows.map(r=>[r.payOn,r.items.length,!!r.date]),[['2026-01-09',1,false],['2026-01-15',1,true],[null,1,false]]);
 assert.equal(total([item(),item({amount:'0.95'}),item({amount:'999999999999.99'})]),'1000000000011.04');assert.equal(groups({dates:null,items:[]}).length,0);
});
test('late bills, agreed dates and open payments are explained',()=>{
 assert.match(itemNotes(item({dueDate:'2026-01-10',openPayments:['PAY-1']}),'2026-01-07').join(),/before this payment day.*PAY-1/);assert.deepEqual(itemNotes(item({kind:'INSTALMENT',dueDate:'2026-01-01'}),'2026-01-07'),['Overdue since 2026-01-01']);
 assert.equal(canSeeCalendar(['finance.payment.view']),false);
});
test('leave balances show half days, excess and why a figure is held',()=>{
 const b={kind:'ANNUAL',eligibleFrom:'2026-01-01',halfDays:12,usedHalfDays:13,remainingHalfDays:0,excessHalfDays:1},row={waiting:1,holds:[],balances:[b]};
 assert.deepEqual([daysText(1),daysText(2),daysText(5)],['0.5 days','1 day','2.5 days']);assert.match(balanceLines(row)[0],/0 days left of 6 days \(6\.5 days used\)\. 0\.5 days over/);assert.match(balanceLines(row)[1],/1 request waiting/);
 assert.match(balanceLines({waiting:0,holds:['LEAVING_YEAR_RULE_MISSING'],balances:null})[0],/employment ends this year/);
});

test('sick and maternity show the paid days used, also when other balances are held', () => {
  const paid = [{ kind: 'SICK', usedHalfDays: 61, paidHalfDays: 60, beyondHalfDays: 1 }, { kind: 'MATERNITY', usedHalfDays: 0, paidHalfDays: 196, beyondHalfDays: 0 }];
  const lines = balanceLines({ id: 'a', employeeCode: 'E', employeeName: 'N', waiting: 0, status: 'HELD', holds: ['LEAVING_YEAR_RULE_MISSING'], balances: null, paid });
  assert.deepEqual(lines.slice(1), ['Sick leave: 30.5 days used of 30 days paid a year. 0.5 days beyond the paid days: check the pay entry', 'Maternity leave: 0 days used of 98 days paid a year']);
});
