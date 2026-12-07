import test from 'node:test';
import assert from 'node:assert/strict';
import {parseReceiptEvidence,parseSupplierEvidence as parse,reconcileInvoiceAllocationBalance as reconcile} from './supplier-evidence-response.ts';
const fixture=()=>({data:{invoiceId:'I',projectId:'P',currencyCode:'THB',invoiceAmount:'90071992547409.93',approvedAllocated:'1.01',pendingAllocated:'2.02',outstandingAmount:'90071992547408.92',unreservedAmount:'90071992547406.90',bankSettlementVerified:false,rows:[{allocationId:'A',paymentId:'X',paymentNumber:'PAY1',state:'APPROVED',allocatedAmount:'1.01'},{allocationId:'B',paymentId:'Y',paymentNumber:'PAY2',state:'SUBMITTED',allocatedAmount:'2.02'},{allocationId:'C',paymentId:'Z',paymentNumber:'PAY3',state:'CANCELLED',allocatedAmount:'8.00'}]}});
test('exact scope and totals survive without treating cancelled history as settlement',()=>{const v=fixture();assert.deepEqual(parse(v,'P','I'),v);});
test('scope mismatch, settlement assertion, excess fields, inconsistent totals and malformed amounts denied',()=>{for(const change of [d=>d.projectId='Q',d=>d.invoiceId='J',d=>d.bankSettlementVerified=true,d=>d.secret='X',d=>d.outstandingAmount='90071992547408.93',d=>d.rows[0].allocatedAmount='1.02',d=>d.rows[0].allocatedAmount='1.001',d=>d.rows[2].state='APPROVED']){const v=fixture();change(v.data);assert.throws(()=>parse(v,'P','I'),/INVALID/);}});
test('duplicate allocation and contradictory payment identity fail closed',()=>{for(const change of [d=>d.rows.push(d.rows[0]),d=>d.rows[2].paymentId='X',d=>d.rows[2].allocatedAmount='0.00']){const v=fixture();change(v.data);assert.throws(()=>parse(v,'P','I'),/INVALID/);}});
test('receipt evidence shares exact response validation and rejects the wrong invoice',()=>{
 const response=fixture();
 assert.deepEqual(parseReceiptEvidence(response,'P','I'),response);
 assert.throws(()=>parseReceiptEvidence(response,'P','other'),/RECEIPT_EVIDENCE_RESPONSE_INVALID/);
});

import './invoice-allocation-filter.test.mjs';

test('current AP/AR and allocation evidence require exact matching scope and amounts',()=>{
 const data=parse(fixture(),'P','I').data;
 const balance={id:'I',currencyCode:'THB',totalAmount:'90071992547409.93',allocatedAmount:'1.01',outstandingAmount:'90071992547408.92'};
 assert.equal(reconcile('P',balance,data),true);
 for(const delta of [{id:'OTHER'},{currencyCode:'USD'},{totalAmount:'90071992547409.94'},{allocatedAmount:'1.00'},{outstandingAmount:'90071992547408.91'},{allocatedAmount:'1.010'},{allocatedAmount:'-1.01'}])assert.equal(reconcile('P',{...balance,...delta},data),false);
 assert.equal(reconcile('OTHER',balance,data),false);
 const zero={...data,invoiceAmount:'10.00',approvedAllocated:'0.00',outstandingAmount:'10.00'};
 assert.equal(reconcile('P',{...balance,totalAmount:'10',allocatedAmount:'0',outstandingAmount:'10.0'},zero),true);
});

import './invoice-allocation-subtotals.test.mjs';
