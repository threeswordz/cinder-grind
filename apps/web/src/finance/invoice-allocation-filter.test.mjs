import test from 'node:test';
import assert from 'node:assert/strict';
import {filterInvoiceAllocations,isAllocationEvidenceFilter} from './invoice-allocation-filter.ts';
test('allocation worklist isolates approved, pending and historical states without changing source amounts',()=>{
 const rows=Object.freeze(['APPROVED','DRAFT','SUBMITTED','REJECTED','CANCELLED'].map((state,i)=>Object.freeze({state,paymentNumber:'PAY-'+i,allocatedAmount:'1.01'})));
 for(const [filter,expected] of [['approved',[0]],['pending',[1,2]],['historical',[3,4]],['all',[0,1,2,3,4]]]){
  assert.deepEqual(filterInvoiceAllocations(rows,filter,'').map(r=>r.paymentNumber),expected.map(i=>'PAY-'+i));
 }
 assert.equal(rows.length,5);
 assert.ok(rows.every(r=>r.allocatedAmount==='1.01'));
 assert.equal(isAllocationEvidenceFilter('unknown'),false);
});
test('payment search combines with allocation status and supports NFC normalized references',()=>{
 const rows=[{state:'APPROVED',paymentNumber:'Café-001'},{state:'CANCELLED',paymentNumber:'Café-002'},{state:'SUBMITTED',paymentNumber:'Other'}];
 assert.deepEqual(filterInvoiceAllocations(rows,'all','  CAFE\u0301 '),rows.slice(0,2));
 assert.deepEqual(filterInvoiceAllocations(rows,'historical','café'),[rows[1]]);
 assert.deepEqual(filterInvoiceAllocations(rows,'pending','café'),[]);
});
