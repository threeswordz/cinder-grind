import assert from 'node:assert/strict';
import test from 'node:test';
import {Prisma} from '@prisma/client';
import {allocateXpOrderCost as allocate} from '../../dist/procurement/xp-budget-charge-allocation.js';
import {xpPdfMoney} from '../../dist/procurement/xp-po-pdf.js';
const D=x=>x===null?null:new Prisma.Decimal(x);
const charges=(discount=0,freight=0,vat=0,extra=0)=>({discountAmount:D(discount),freightAmount:D(freight),vatRatePercent:D(vat),additionalChargeAmount:D(extra)});
const items=(...amounts)=>amounts.map((a,i)=>({id:'l'+i,lineage:'a'+i,amount:D(a)}));
const shares=(order,rows)=>{const r=allocate(order,rows);assert.ok(r.shares,r.hold);return [...r.shares.values()];};
const sum=values=>values.reduce((t,v)=>t.plus(v),D(0)).toFixed(2);
test('freight and VAT follow item value and equal the printed order total',()=>{
 assert.deepEqual(shares(charges(0,2000,7),items(70000,30000)),['76398.00','32742.00']);
 assert.deepEqual(shares(charges(0,0,7),items(70000,30000)),['74900.00','32100.00']);
 assert.deepEqual(shares(charges(1000,0,7),items(70000,30000)),['74151.00','31779.00']);
 assert.deepEqual(shares(charges(0,0,7,2000),items(70000,30000)),['76398.00','32742.00']);
 assert.deepEqual(shares(charges(0,1500,7,500),items(70000,30000)),['76398.00','32742.00']);
});
test('leftover satang go to the largest item, tied by stable award rather than row order',()=>{
 assert.deepEqual(shares(charges(0,'0.01'),items(10,20,10)),['10.00','20.01','10.00']);
 const tied=[{id:'x',lineage:'b',amount:D(10)},{id:'y',lineage:'a',amount:D(10)}];
 assert.deepEqual(Object.fromEntries(allocate(charges(0,'0.01'),tied).shares),{x:'10.00',y:'10.01'});
 assert.deepEqual(Object.fromEntries(allocate(charges(0,'0.01'),tied.toReversed()).shares),{x:'10.00',y:'10.01'});
});
test('an order without charges keeps its exact unrounded item values',()=>{
 assert.deepEqual(shares(charges(),items('84.0012','0.00000001')),['84.0012','0.00000001']);
});
test('shares reconcile to the order PDF total for many awkward inputs',()=>{
 let seed=7;const next=n=>(seed=(seed*48271)%2147483647)%n;
 for(let i=0;i<3000;i++){
  const rows=items(...Array.from({length:1+next(6)},()=>D(next(5_000_000)).plus(1).div(10000).mul(next(900)+1)));
  const subtotal=rows.reduce((t,r)=>t.plus(r.amount),D(0));
  const order=charges(subtotal.mul(next(90)).div(100).toDecimalPlaces(2,1),D(next(100000)).div(100),D(next(10001)).div(100),D(next(100000)).div(100));
  const result=shares(order,rows);
  if(Object.keys(order).every(k=>order[k].isZero()))continue;
  assert.equal(sum(result),xpPdfMoney(order,rows.map(r=>r.amount)).total);
  assert.ok(result.every(v=>!D(v).isNegative()));
 }
});
test('unknown, negative, over-precise, or excessive components are held',()=>{
 const rows=items(100,50);
 for(const key of ['discountAmount','freightAmount','vatRatePercent','additionalChargeAmount'])
  for(const value of [null,-1,'0.001'])assert.match(allocate({...charges(),[key]:D(value)},rows).hold,/allocation/);
 assert.match(allocate(charges(0,0,'100.01'),rows).hold,/invalid/);
 assert.match(allocate(charges('150.01',10),rows).hold,/positive cost/);
 assert.match(allocate(charges(150),rows).hold,/positive cost/);
 assert.match(allocate(charges(0,5),items(0)).hold,/positive cost/);
 assert.match(allocate(charges(0,5),[]).hold,/items/);
 assert.match(allocate(charges(0,5),[rows[0],rows[0]]).hold,/items/);
});
