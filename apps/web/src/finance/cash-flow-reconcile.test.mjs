import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileCashFlow as check} from './cash-flow-reconcile.ts';
const fixture=()=>({baseCurrencyCode:'THB',totals:{inflowAmount:'9007199254740993.01',outflowAmount:'0.02',netCashFlow:'9007199254740992.99'},rows:[
 {id:'a',currencyCode:'THB',paymentDirection:'INBOUND',amount:'9007199254740993.01',inflowAmount:'9007199254740993.01',outflowAmount:'0',signedAmount:'9007199254740993.01',allocatedAmount:'0.02',unallocatedAmount:'9007199254740992.99',settlementStatus:'PARTIALLY_ALLOCATED',allocations:[{targetType:'CLIENT_INVOICE',targetId:'t1',allocatedAmount:'0.01'},{targetType:'CLIENT_INVOICE',targetId:'t2',allocatedAmount:'0.01'}]},
 {id:'b',currencyCode:'THB',paymentDirection:'OUTBOUND',amount:'0.02',inflowAmount:'0',outflowAmount:'0.02',signedAmount:'-0.02',allocatedAmount:'0.02',unallocatedAmount:'0',settlementStatus:'FULLY_ALLOCATED',allocations:[{targetType:'SUPPLIER_INVOICE',targetId:'t3',allocatedAmount:'0.02'}]}
]});
test('exact amounts beyond safe integer and allocation trace reconcile without double counting',()=>{
 const f=fixture();assert.equal(check(f),true);
 f.rows.reverse();assert.equal(check(f),true);
 assert.equal(check({baseCurrencyCode:'THB',rows:[],totals:{inflowAmount:'0',outflowAmount:'0.00',netCashFlow:'0'}}),true);
});
test('one-satang total drift and incorrect direction or currency hold',()=>{
 for(const field of ['inflowAmount','outflowAmount','netCashFlow']){const f=fixture();f.totals[field]='0.01';assert.equal(check(f),false);}
 for(const change of [{currencyCode:'USD'},{paymentDirection:'OUTBOUND'},{signedAmount:'-9007199254740993.01'},{outflowAmount:'0.01'},{amount:'1e3'}]){
  const f=fixture();Object.assign(f.rows[0],change);assert.equal(check(f),false);
 }
});
test('allocation trace and status inconsistencies or duplicate payment identifiers hold',()=>{
 for(const change of [{targetType:'CLIENT_INVOICE',targetId:'t4',allocatedAmount:'0.03'},{unallocatedAmount:'9007199254740993.00'},{allocations:[{targetType:'CLIENT_INVOICE',targetId:'t5',allocatedAmount:'0.01'}]},{settlementStatus:'FULLY_ALLOCATED'},{allocations:[{targetType:'CLIENT_INVOICE',targetId:'t6',allocatedAmount:'-0.01'},{targetType:'CLIENT_INVOICE',targetId:'t7',allocatedAmount:'0.03'}]}]){
  const f=fixture();Object.assign(f.rows[0],change);assert.equal(check(f),false);
 }
 const f=fixture();f.rows[1].id=f.rows[0].id;assert.equal(check(f),false);
});
