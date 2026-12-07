import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeAllocationEvidence as summarize} from './invoice-allocation-subtotals.ts';
const row=(allocationId,paymentId,state,allocatedAmount)=>({allocationId,paymentId,paymentNumber:paymentId,state,allocatedAmount});
test('exact selected amounts by state, with distinct payment and allocation counts',()=>{
 const rows=[row('a','P','APPROVED','9007199254740993.01'),row('b','P','APPROVED','0.02'),row('c','Q','SUBMITTED','2.50'),row('d','R','DRAFT','3.00'),row('e','S','CANCELLED','99.00'),row('f','T','REJECTED','4.00')];
 assert.deepEqual(summarize(rows),[
  {state:'APPROVED',allocationCount:2,paymentCount:1,amount:'9007199254740993.03'},
  {state:'SUBMITTED',allocationCount:1,paymentCount:1,amount:'2.50'},
  {state:'DRAFT',allocationCount:1,paymentCount:1,amount:'3.00'},
  {state:'REJECTED',allocationCount:1,paymentCount:1,amount:'4.00'},
  {state:'CANCELLED',allocationCount:1,paymentCount:1,amount:'99.00'}]);
 assert.deepEqual(summarize([rows[2]]),[{state:'SUBMITTED',allocationCount:1,paymentCount:1,amount:'2.50'}]);
 assert.deepEqual(summarize([]),[]);
});
test('duplicate and contradictory identities fail closed',()=>{
 const a=row('a','P','APPROVED','1.00');
 for(const rows of [[a,a],[a,row('b','P','DRAFT','1.00')],[a,{...row('b','P','APPROVED','1.00'),paymentNumber:'OTHER'}]])assert.equal(summarize(rows),null);
});
test('unknown states and invalid or nonpositive decimal amounts are not evidence',()=>{
 const a=row('a','P','APPROVED','1.00');
 for(const change of [{state:'UNKNOWN'},{allocatedAmount:'0.00'},{allocatedAmount:'-1.00'},{allocatedAmount:'1.001'},{allocatedAmount:'1e2'},{allocatedAmount:1},{paymentId:''},{allocationId:''}])assert.equal(summarize([{...a,...change}]),null);
});
