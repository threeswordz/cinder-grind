import test from 'node:test';
import assert from 'node:assert/strict';
import {cashFlowExportReconciled as check} from './cash-flow-export-integrity.ts';
const d = text => ({toFixed: (...args) => { assert.equal(args.length,0,'must not round'); return text; }});
const fixture = () => ({baseCurrencyCode:'THB',totals:{inflowAmount:d('9007199254740993.01'),outflowAmount:d('0.02'),netCashFlow:d('9007199254740992.99')},rows:[
 {id:'a',currencyCode:'THB',paymentDirection:'INBOUND',amount:d('9007199254740993.01'),inflowAmount:d('9007199254740993.01'),outflowAmount:d('0'),signedAmount:d('9007199254740993.01'),allocatedAmount:d('0.02'),unallocatedAmount:d('9007199254740992.99'),settlementStatus:'PARTIALLY_ALLOCATED',allocations:[{targetType:'CLIENT_INVOICE',targetId:'t1',allocatedAmount:d('0.01')},{targetType:'CLIENT_INVOICE',targetId:'t2',allocatedAmount:d('0.01')}]},
 {id:'b',currencyCode:'THB',paymentDirection:'OUTBOUND',amount:d('0.02'),inflowAmount:d('0'),outflowAmount:d('0.02'),signedAmount:d('-0.02'),allocatedAmount:d('0.02'),unallocatedAmount:d('0'),settlementStatus:'FULLY_ALLOCATED',allocations:[{targetType:'SUPPLIER_INVOICE',targetId:'t3',allocatedAmount:d('0.02')}]}
]});
test('exact signed cash totals and trace reconcile before CSV serialization',()=>{
 const f=fixture();assert.equal(check(f),true);f.rows.reverse();assert.equal(check(f),true);
 assert.equal(check({baseCurrencyCode:'THB',rows:[],totals:{inflowAmount:d('0'),outflowAmount:d('0'),netCashFlow:d('0')}}),true);
});
test('one-satang totals drift, duplicates, unsupported precision, currency and direction reject',()=>{
 for(const change of [{amount:d('9007199254740993.011')},{currencyCode:'USD'},{paymentDirection:'OTHER'},{signedAmount:d('-9007199254740993.01')},{outflowAmount:d('0.01')}]){
  const f=fixture();Object.assign(f.rows[0],change);assert.equal(check(f),false);
 }
 const f=fixture();f.totals.netCashFlow=d('9007199254740993.00');assert.equal(check(f),false);
 const dup=fixture();dup.rows[1].id='a';assert.equal(check(dup),false);
});
test('overallocated, nonpositive allocation, missing trace and wrong settlement status reject',()=>{
 for(const change of [{allocatedAmount:d('0.03'),unallocatedAmount:d('-0.01'),allocations:[{targetType:'SUPPLIER_INVOICE',targetId:'t4',allocatedAmount:d('0.03')}],settlementStatus:'PARTIALLY_ALLOCATED'}, {allocations:[{targetType:'SUPPLIER_INVOICE',targetId:'t5',allocatedAmount:d('0.02')},{targetType:'SUPPLIER_INVOICE',targetId:'t6',allocatedAmount:d('0')}]},{allocations:[]},{settlementStatus:'UNALLOCATED'}]){
  const f=fixture();Object.assign(f.rows[1],change);assert.equal(check(f),false);
 }
 const f=fixture();Object.assign(f.rows[1],{amount:d('0'),outflowAmount:d('0'),signedAmount:d('0'),allocatedAmount:d('0'),unallocatedAmount:d('0'),settlementStatus:'UNALLOCATED',allocations:[]});f.totals.outflowAmount=d('0');f.totals.netCashFlow=d('9007199254740993.01');assert.equal(check(f),false);
});
