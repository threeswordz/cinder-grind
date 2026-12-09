import test from 'node:test';
import assert from 'node:assert/strict';
import {clientReceiptEvidence, supplierPaymentEvidence as evidence} from './supplier-payment-evidence.ts';
const target={id:'I',companyId:'C',projectId:'P',supplierId:'S',currencyCode:'THB',state:'APPROVED',totalAmount:'90071992547409.93',approvedAllocated:'1.01'};
const a=(id,state='APPROVED',amount='1.01',extra={})=>({id,supplierInvoiceId:'I',allocatedAmount:amount,payment:{id:'P'+id,companyId:'C',projectId:'P',supplierId:'S',paymentDirection:'OUTBOUND',currencyCode:'THB',state,amount:'100.00',paymentNumber:'PAY'+id,cancelledAt:state==='CANCELLED'?new Date():null,...extra}});
test('approved and pending reservations separate; rejected/cancelled retain history without reducing outstanding',()=>{const r=evidence(target,[a('1'),a('2','DRAFT','2.02'),a('3','SUBMITTED','3.03'),a('4','REJECTED'),a('5','CANCELLED')]);assert.equal(r.approvedAllocated,'1.01');assert.equal(r.pendingAllocated,'5.05');assert.equal(r.outstandingAmount,'90071992547408.92');assert.equal(r.unreservedAmount,'90071992547403.87');assert.equal(r.rows.length,5);assert.equal(r.bankSettlementVerified,false);});
test('wrong scope, direction, supplier, currency, state, cancellation evidence or duplicate allocation held',()=>{for(const change of [{companyId:'X'},{projectId:'X'},{supplierId:'X'},{paymentDirection:'INBOUND'},{currencyCode:'USD'},{state:'ISSUED'},{cancelledAt:new Date()}])assert.throws(()=>evidence(target,[a('1','APPROVED','1',change)]),/INVALID/);assert.throws(()=>evidence(target,[a('1'),a('1')]),/INVALID/);});
test('sum across repeated payment identity cannot exceed the payment amount or disagree on state',()=>{const first=a('1','APPROVED','60');const second=a('2','APPROVED','60',{id:first.payment.id,paymentNumber:first.payment.paymentNumber});assert.throws(()=>evidence(target,[first,second]),/INVALID/);assert.throws(()=>evidence(target,[first,{...second,allocatedAmount:'1',payment:{...second.payment,state:'DRAFT'}}]),/INVALID/);});
test('invoice ceiling and malformed decimals fail closed; exact zero unreserved is not bank settlement',()=>{const t={...target,totalAmount:'3.03'};assert.throws(()=>evidence(t,[a('1','APPROVED','2.02'),a('2','DRAFT','2.02')]),/INVALID/);for(const amount of ['0','1.001','-1','1e2'])assert.throws(()=>evidence(t,[a('1','APPROVED',amount)]),/INVALID/);const r=evidence(t,[a('1','APPROVED','1.01'),a('2','SUBMITTED','2.02')]);assert.equal(r.unreservedAmount,'0.00');assert.equal(r.outstandingAmount,'2.02');});

test('customer receipt evidence agrees with canonical AR and separates pending and cancelled rows',()=>{
 const invoice={...target,customerId:'CUSTOMER',approvedAllocated:'1.01'};
 const receipt=(id,state,amount)=>({...a(id,state,amount),clientInvoiceId:'I',
  payment:{...a(id,state,amount).payment,customerId:'CUSTOMER',paymentDirection:'INBOUND'}});
 const rows=[receipt('1','APPROVED','1.01'),receipt('2','SUBMITTED','2.02'),receipt('3','CANCELLED','1')];
 const result=clientReceiptEvidence(invoice,rows);
 assert.equal(result.approvedAllocated,'1.01');
 assert.equal(result.pendingAllocated,'2.02');
 assert.equal(result.outstandingAmount,'90071992547408.92');
 assert.equal(result.rows.length,3);
 assert.equal(result.bankSettlementVerified,false);
 assert.throws(()=>clientReceiptEvidence({...invoice,approvedAllocated:'0'},rows),/CLIENT_RECEIPT_EVIDENCE_INVALID/);
 for(const payment of [{companyId:'OTHER'},{projectId:'OTHER'},{customerId:'OTHER'},{paymentDirection:'OUTBOUND'}]){
  assert.throws(()=>clientReceiptEvidence(invoice,[{...rows[0],payment:{...rows[0].payment,...payment}}]),/CLIENT_RECEIPT_EVIDENCE_INVALID/);
 }
});

test('supplier evidence reconciles the independently read canonical approved payable amount',()=>{
 const rows=[a('1','APPROVED','1.01'),a('2','SUBMITTED','2.02'),a('3','CANCELLED','3')];
 assert.equal(evidence(target,rows).approvedAllocated,'1.01');
 for(const approvedAllocated of ['0','1.02','1.001','-1']) assert.throws(()=>evidence({...target,approvedAllocated},rows),/SUPPLIER_PAYMENT_EVIDENCE_INVALID/);
 assert.equal(evidence({...target,approvedAllocated:'0'},[a('3','CANCELLED','3')]).outstandingAmount,target.totalAmount);
});

import './client-invoice-review-pin.test.mjs';

import './invoice-export-integrity.test.mjs';

import './supplier-invoice-review-pin.test.mjs';

import '../accounting/settlement-draft-preview.test.mjs';

import '../accounting/settlement-ledger-boundary.test.mjs';
