import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileExactInvoiceCapacity as reconcile} from './acc02-exact-capacity.ts';
const row=(id,po,receipt,q,ordered=100000n,received=40000n)=>({invoiceLineId:id,poLineId:po,receiptItemId:receipt,quantity:q,orderedQuantity:ordered,receiptQuantity:received});
test('split receipt and PO lines reconcile exact quantities independently and preserve scope',()=>{
 const lines=[row('a','P','R',12500n),row('b','P','R',7500n),row('c','P','S',30000n,100000n,30000n)];
 const result=reconcile(lines);
 assert.deepEqual(result,{poLines:[{id:'P',sourceQuantity:'10.0000',currentInvoiceQuantity:'5.0000',sourceMinusCurrentInvoiceQuantity:'5.0000',invoiceLineCount:3}],receiptItems:[{id:'R',sourceQuantity:'4.0000',currentInvoiceQuantity:'2.0000',sourceMinusCurrentInvoiceQuantity:'2.0000',invoiceLineCount:2,poLineId:'P'},{id:'S',sourceQuantity:'3.0000',currentInvoiceQuantity:'3.0000',sourceMinusCurrentInvoiceQuantity:'0.0000',invoiceLineCount:1,poLineId:'P'}],capacityReserved:false,availableToInvoiceDetermined:false});
 assert.deepEqual(reconcile([...lines].reverse()),result);
});
test('overconsumed receipt, overconsumed PO, duplicate line and inconsistent source pins fail closed',()=>{
 const a=row('a','P','R',20000n);
 for(const lines of [[],[a,a],[a,row('b','P','R',20001n)],[row('a','P','R',30000n,50000n),row('b','P','S',30000n,50000n)],[a,row('b','Q','R',10000n)],[a,row('b','P','R',10000n,100000n,50000n)],[a,row('b','P','S',10000n,90000n)],[{...a,quantity:0n}],[{...a,quantity:2}]])assert.equal(reconcile(lines),null);
});
