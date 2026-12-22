import test from 'node:test';
import assert from 'node:assert/strict';
import {taxPaymentAllocationPin} from '../../dist/accounting/acc05-payment-allocation-pin.js';
const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
const scope={companyId:id(1),projectId:id(2),paymentId:id(3),counterpartyId:id(4),direction:'OUTBOUND',amount:'60.00'};
const row=(n,amount='30.00')=>({id:id(n),paymentId:scope.paymentId,kind:'SUPPLIER',invoiceId:id(n+10),companyId:scope.companyId,projectId:scope.projectId,counterpartyId:scope.counterpartyId,currencyCode:'THB',amount,invoiceAmount:'100.00',invoiceState:'APPROVED',invoiceSourceRevision:String(n).repeat(64)});
test('exact payment allocation composition binds equal totals without asserting settlement',()=>{
 const a=row(5),b=row(6),first=taxPaymentAllocationPin(scope,[a,b]);
 assert.deepEqual(taxPaymentAllocationPin(scope,[b,a]),first);
 assert.equal(first.recordedAllocatedAmount,'60.00');assert.equal(first.recordedUnallocatedAmount,'0.00');assert.equal(first.settlementVerified,false);
 assert.notEqual(taxPaymentAllocationPin(scope,[{...a,amount:'29.00'},{...b,amount:'31.00'}]).pin,first.pin);
 assert.notEqual(taxPaymentAllocationPin(scope,[a,{...b,invoiceId:id(99)}]).pin,first.pin);
 assert.notEqual(taxPaymentAllocationPin(scope,[{...a,invoiceAmount:'99.00'},b]).pin,first.pin);
 assert.notEqual(taxPaymentAllocationPin(scope,[{...a,invoiceSourceRevision:'f'.repeat(64)},b]).pin,first.pin,'same amount and invoice ID cannot conceal a changed reviewed source revision');
 assert.throws(()=>taxPaymentAllocationPin(scope,[{...a,invoiceSourceRevision:undefined},b]),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
});
test('reject missing scope, duplicate targets, mixed directions, unsupported currency, states and excess',()=>{
 const a=row(5),b=row(6);const bad=[{...a,projectId:id(99)},{...a,companyId:id(99)},{...a,counterpartyId:id(99)},{...a,paymentId:id(99)},{...a,kind:'CLIENT'},{...a,currencyCode:'USD'},{...a,invoiceState:'DRAFT'},{...a,amount:'30.001'},{...a,invoiceAmount:'29.99'},{...a,amount:'0.00'}];
 for(const r of bad)assert.throws(()=>taxPaymentAllocationPin(scope,[r]),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
 for(const rows of [[a,a],[a,{...b,invoiceId:a.invoiceId}],[a,{...b,amount:'30.01'}]])assert.throws(()=>taxPaymentAllocationPin(scope,rows),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
});
test('partial/empty observations record unallocated amount without converting it into a settlement claim',()=>{
 const partial=taxPaymentAllocationPin(scope,[row(5)]);assert.equal(partial.recordedUnallocatedAmount,'30.00');assert.equal(partial.settlementVerified,false);
 const empty=taxPaymentAllocationPin(scope,[]);assert.equal(empty.recordedUnallocatedAmount,'60.00');assert.equal(empty.allocationCount,0);
 const inbound={...scope,direction:'INBOUND'};const receipt={...row(5),kind:'CLIENT',invoiceState:'ISSUED'};
 assert.equal(taxPaymentAllocationPin(inbound,[receipt]).recordedAllocatedAmount,'30.00');assert.throws(()=>taxPaymentAllocationPin(inbound,[row(5)]),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
});

test('missing selected allocation entries cannot be pinned as a smaller observed payment population',()=>{
 const sparse=[row(5),,row(6)];
 assert.throws(()=>taxPaymentAllocationPin(scope,sparse),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
 assert.throws(()=>taxPaymentAllocationPin(scope,new Array(2)),/ACC05_SYNTHETIC_TAX_SOURCE_HOLD/);
});
