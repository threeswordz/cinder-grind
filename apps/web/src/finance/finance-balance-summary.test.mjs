import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeFinanceBalances as summarize,currentFinanceBalanceRows as current,filterFinanceBalances as filter } from './finance-balance-summary.ts';
const row = (id, currencyCode, totalAmount, allocatedAmount, outstandingAmount) => ({id,currencyCode,totalAmount,allocatedAmount,outstandingAmount});
test('exact aggregate above safe integer, fractional precision, and separate currencies', () => {
  assert.deepEqual(summarize([row('a','THB','9007199254740993.01','0.01','9007199254740993'),row('b','THB','0.002','0','0.002'),row('c','USD','1','1','0')]),[
    {currencyCode:'THB',count:2,invoiceAmount:'9007199254740993.012',allocatedAmount:'0.01',outstandingAmount:'9007199254740993.002'},
    {currencyCode:'USD',count:1,invoiceAmount:'1.00',allocatedAmount:'1.00',outstandingAmount:'0.00'}]);
});
test('negative outstanding is preserved, never silently clamped', () => {
  assert.equal(summarize([row('a','THB','1','1.01','-0.01')])[0].outstandingAmount,'-0.01');
});
test('duplicate, noncanonical currency, invalid precision and inconsistent balances fail closed', () => {
  const valid=row('a','THB','1','0','1');
  for(const rows of [[valid,valid],[{...valid,currencyCode:'thb'}],[{...valid,totalAmount:'1e0'}],[{...valid,totalAmount:'1.0000000000000000001'}],[{...valid,allocatedAmount:'0.01'}],[{...valid,totalAmount:1}]])assert.equal(summarize(rows),null);
  assert.deepEqual(summarize([]),[]);
});

test('current balance read hides cached values on permission/scope loss, failure, pause and refetch; empty differs from unavailable',()=>{
 const rows=[row('a','THB','100','40','60')],q={isSuccess:true,isFetching:false,isPaused:false,data:{data:rows}};
 assert.equal(current(q,true),rows);assert.equal(current(q,false),undefined);
 for(const delta of [{isSuccess:false},{isFetching:true},{isPaused:true},{data:undefined},{data:{data:null}}])assert.equal(current({...q,...delta},true),undefined);
 assert.deepEqual(current({...q,data:{data:[]}},true),[]);
 assert.deepEqual(summarize(current(q,true)),[{currencyCode:'THB',count:1,invoiceAmount:'100.00',allocatedAmount:'40.00',outstandingAmount:'60.00'}]);
});

test('collections worklist combines due-date cutoff, outstanding amounts and counterparty search', () => {
  const invoice = (id, dueDate, customer = 'A Corp', settled = false) => ({
    ...row(id, 'THB', '100', settled ? '100' : '20', settled ? '0' : '80'),
    dueDate, customer,
  });
  const rows = [
    invoice('earlier', '2026-12-01'), invoice('cutoff', '2026-12-07T00:00:00.000Z'),
    invoice('future', '2026-12-08'), invoice('undated', null),
    invoice('settled', '2026-12-07', 'A Corp', true),
    invoice('other', '2026-12-06', 'B Corp'),
  ];
  const labels = row => [row.id, row.customer];
  assert.deepEqual(filter(rows, 'a corp', 'outstanding', labels, '2026-12-07').map(row => row.id), ['earlier', 'cutoff']);
  assert.deepEqual(filter(rows, 'a corp', 'outstanding', labels).map(row => row.id), ['earlier', 'cutoff', 'future', 'undated']);
});

import './finance-aging.test.mjs';

import './retention-summary.test.mjs';

import './counterparty-balances.test.mjs';

import './cash-flow-monthly.test.mjs';

import './payment-command-receipt-r13.test.mjs';

import './payment-draft-header-receipt.test.mjs';

import './payment-allocation-command.test.mjs';

import './client-invoice-scope.test.mjs';
