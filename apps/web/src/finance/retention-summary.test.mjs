import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeRetention as summarize, retentionBalanceAvailable as available, currentRetentionEvidence as current } from './retention-summary.ts';
const row=(id,financeState,retentionBalance,currencyCode='THB')=>({id,financeState,retentionBalance,currencyCode});
test('exact current balances, separate currencies and reversed evidence',()=>{
 assert.deepEqual(summarize([row('a','ACTIVE','9007199254740993.01'),row('b','ACTIVE','0.002'),row('c','REVERSED','0'),row('d','ACTIVE','2.00','USD')]),[
  {currencyCode:'THB',verifiedCount:3,unavailableCount:0,verifiedSubtotal:'9007199254740993.012',complete:true},
  {currencyCode:'USD',verifiedCount:1,unavailableCount:0,verifiedSubtotal:'2.00',complete:true}]);
});
test('missing or unsupported evidence never becomes a verified zero or a complete total',()=>{
 const missing=row('m','MISSING_EVIDENCE','0');const unsupported=row('u','UNSUPPORTED_CURRENCY',null,'USD');
 assert.deepEqual(summarize([missing,unsupported,row('a','ACTIVE','4.50')]),[
  {currencyCode:'THB',verifiedCount:1,unavailableCount:1,verifiedSubtotal:'4.50',complete:false},
  {currencyCode:'USD',verifiedCount:0,unavailableCount:1,verifiedSubtotal:null,complete:false}]);
 assert.equal(available(missing),false);assert.equal(available(unsupported),false);assert.equal(available(row('r','REVERSED','0')),true);
});
test('malformed, contradictory or negative balances are unavailable; duplicate keys fail closed',()=>{
 for(const r of [row('a','ACTIVE','0'),row('a','ACTIVE','-0.01'),row('a','REVERSED','1'),row('a','ACTIVE','1e3'),row('a','UNKNOWN','1')])assert.equal(available(r),false);
 assert.equal(summarize([row('a','ACTIVE','1'),row('a','ACTIVE','2')]),null);
 assert.equal(summarize([row('a','ACTIVE','1','thb')]),null);assert.deepEqual(summarize([]),[]);
});
const read=data=>({isSuccess:true,isFetching:false,isPaused:false,data:{data}});
test('withholds retained rows and totals on access loss, scope loss or unresolved reads',()=>{
 const projects=read([{id:'P'}]),retention=read([row('a','ACTIVE','1.25')]);
 assert.equal(current(false,'P',projects,retention),undefined);
 for(const id of ['', 'OTHER'])assert.equal(current(true,id,projects,retention),undefined);
 for(const flags of [{isSuccess:false},{isFetching:true},{isPaused:true}]){
  assert.equal(current(true,'P',{...projects,...flags},retention),undefined);
  assert.equal(current(true,'P',projects,{...retention,...flags}),undefined);
 }
 assert.equal(current(true,'P',read([]),retention),undefined);
 assert.equal(current(true,'P',projects,{...retention,data:undefined}),undefined);
});
test('verified empty evidence, incomplete currency totals and duplicate identities remain distinct',()=>{
 const projects=read([{id:'P'}]);
 assert.deepEqual(current(true,'P',projects,read([])),{rows:[],summary:[]});
 const rows=[row('a','ACTIVE','1.25'),row('b','MISSING_EVIDENCE',null)];
 assert.deepEqual(current(true,'P',projects,read(rows)),{rows,summary:[{currencyCode:'THB',verifiedCount:1,unavailableCount:1,verifiedSubtotal:'1.25',complete:false}]});
 assert.equal(current(true,'P',projects,read([rows[0],rows[0]])),undefined);
});
