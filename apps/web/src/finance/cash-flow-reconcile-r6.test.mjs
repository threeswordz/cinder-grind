import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileCashFlow as check} from './cash-flow-reconcile.ts';
const make=(amount,allocated,remaining,allocations,status='PARTIALLY_ALLOCATED')=>({baseCurrencyCode:'THB',totals:{inflowAmount:amount,outflowAmount:'0',netCashFlow:amount},rows:[{id:'p',currencyCode:'THB',paymentDirection:'INBOUND',amount,inflowAmount:amount,outflowAmount:'0',signedAmount:amount,allocatedAmount:allocated,unallocatedAmount:remaining,settlementStatus:status,allocations:allocations.map((allocatedAmount,i)=>({allocatedAmount,targetType:'CLIENT_INVOICE',targetId:'t'+i}))}]});
test('balanced but overallocated report is withheld',()=>assert.equal(check(make('10.00','10.01','-0.01',['10.01'])),false));
test('zero Payment or zero allocation is not canonical evidence',()=>{assert.equal(check(make('0','0','0',[],'UNALLOCATED')),false);assert.equal(check(make('10','1','9',['1','0'])),false);});
test('sub-satang amounts are denied even when every total agrees',()=>assert.equal(check(make('1.001','0.001','1.00',['0.001'])),false));
test('valid exact satang and historical currency remain supported',()=>{const f=make('9007199254740993.01','0.01','9007199254740993.00',['0.01']);assert.equal(check(f),true);f.baseCurrencyCode='SGD';f.rows[0].currencyCode='SGD';assert.equal(check(f),true);});
