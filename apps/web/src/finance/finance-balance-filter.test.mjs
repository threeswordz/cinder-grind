import test from 'node:test';
import assert from 'node:assert/strict';
import { filterFinanceBalances as filter, isBalanceListFilter } from './finance-balance-summary.ts';
const row = (id, name, totalAmount, allocatedAmount, outstandingAmount, currencyCode = 'THB') => ({id,name,totalAmount,allocatedAmount,outstandingAmount,currencyCode});
const labels = r => [r.id,r.name,r.currencyCode];
const rows = [row('CI-01','Café','9007199254740993.01','9007199254740993','0.01'),row('CI-02','Thai client','1','1.00','0.00'),row('CI-03','Thai client','1','1.01','-0.01'),row('CI-04','Invalid','1','0','0'),row('CI-05','Other','10','0','10','USD')];
test('search is case-insensitive, NFC normalized, and preserves the source list',()=>{
  assert.deepEqual(filter(rows,'  CAFE\u0301  ','all',labels).map(r=>r.id),['CI-01']);
  assert.deepEqual(filter(rows,'ci-02','all',labels).map(r=>r.id),['CI-02']);
  assert.deepEqual(filter(rows,'usd','all',labels).map(r=>r.id),['CI-05']);
  assert.equal(rows.length,5);
});
test('status uses exact decimal arithmetic and distinguishes invalid balances',()=>{
  for(const [status,expected] of [['outstanding',['CI-01','CI-05']],['settled',['CI-02']],['negative',['CI-03']],['invalid',['CI-04']]])assert.deepEqual(filter(rows,'',status,labels).map(r=>r.id),expected);
  assert.deepEqual(filter(rows,'thai','negative',labels).map(r=>r.id),['CI-03']);
});
test('all includes invalid rows and unknown filters are not accepted by the UI guard',()=>{
  assert.deepEqual(filter(rows,'','all',labels),rows);
  for(const value of ['all','outstanding','settled','negative','invalid'])assert.equal(isBalanceListFilter(value),true);
  assert.equal(isBalanceListFilter('unknown'),false);
});
