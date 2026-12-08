import assert from 'node:assert/strict';
import test from 'node:test';
import {sendAllocationCommand as send,pendingAllocationCommand as pending,discardAllocationCommand as discard,requireAllocationCommandReceipt as check} from './payment-allocation-command.ts';
const scope={companyId:'C',projectId:'P',paymentId:'PAY'},context={...scope,fresh:true,draft:true,permissions:['finance.payment.view','finance.payment.edit']};
const add={...scope,kind:'ADD',targetType:'SUPPLIER_INVOICE',targetId:'INV',amount:'12.34'},remove={...scope,kind:'REMOVE',targetType:'SUPPLIER_INVOICE',allocationId:'OLD'};
const row={id:'PAY',companyId:'C',projectId:'P',supplierAllocations:[],clientAllocations:[],subcontractAllocations:[]};
const added={data:{...row,supplierAllocations:[{id:'NEW',allocatedAmount:'12.34',supplierInvoice:{id:'INV'}}]}};
const get=owner=>pending(owner,'C','P','PAY');
test('lost add response retains original immutable command across canonical refresh and retry',async()=>{
 const owner={},input={...add},calls=[];
 await assert.rejects(send(owner,context,input,()=> 'K',async c=>{calls.push(c);throw Error('lost');}),/lost/);
 input.amount='9';assert.equal(get(owner).command.amount,'12.34');assert.ok(Object.isFrozen(get(owner).command));
 await send(owner,{...context,draft:false},null,()=>{throw Error('new key');},async c=>{calls.push(c);return added;});
 assert.equal(calls[0],calls[1]);assert.equal(get(owner),undefined);
});
test('lost removal survives disappearance of original allocation; receipt must prove original id absent',async()=>{
 const owner={};await assert.rejects(send(owner,context,remove,()=> 'R',async()=>{throw Error('lost');}));
 const original=get(owner).command;
 await assert.rejects(send(owner,context,null,()=> 'unused',async()=>({data:{...added.data,supplierAllocations:[{...added.data.supplierAllocations[0],id:'OLD'}]}})),/RECEIPT_INVALID/);
 assert.equal(get(owner).command,original);
 await send(owner,context,null,()=> 'unused',async()=>({data:row}));assert.equal(get(owner),undefined);
});
test('incorrect add receipt rejects wrong identity, target, amount or duplicate allocations',()=>{
 const command={...add,actionKey:'K'},item=added.data.supplierAllocations[0];assert.equal(check(added,command),added);
 for(const patch of [{companyId:'D'},{projectId:'Q'},{id:'OTHER'},{supplierAllocations:[]},{supplierAllocations:[{...item,allocatedAmount:'12.35'}]},{supplierAllocations:[{...item,supplierInvoice:{id:'OTHER'}}]},{supplierAllocations:[item,item]},{clientAllocations:[item]}])assert.throws(()=>check({data:{...added.data,...patch}},command),/RECEIPT_INVALID/);
});
test('scope or permission loss, concurrent send and new command blocked; explicit discard never sends',async()=>{
 const owner={};let resolve,calls=0;
 const first=send(owner,context,add,()=> 'K',()=>new Promise(r=>{resolve=r;}));const command=get(owner).command;
 assert.equal(discard(owner,command),false);await assert.rejects(send(owner,context,null,()=> 'N',async()=>added),/IN_FLIGHT/);
 resolve({data:row});await assert.rejects(first,/RECEIPT_INVALID/);
 for(const c of [{...context,fresh:false},{...context,permissions:[]},{...context,projectId:'Q'}])await assert.rejects(send(owner,c,null,()=> 'N',async()=>{calls++;return added;}),/NOT_AUTHORIZED|NO_RETRY/);
 await assert.rejects(send(owner,context,remove,()=> 'N',async()=>{calls++;return added;}),/OUTSTANDING/);
 assert.equal(calls,0);assert.equal(discard(owner,command),true);assert.equal(get(owner),undefined);
});
