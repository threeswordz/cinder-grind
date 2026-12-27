import assert from 'node:assert/strict';
import test from 'node:test';
import {advanceActions as actions,advanceBody as body,advanceStatus as status,emptyStep,evidenceKinds} from '../finance/supplier-advance-policy.ts';
const who=(id,...n)=>({id,permissions:['finance.advance.view',...n.map(x=>x.includes('.')?x:'finance.advance.'+x)]});
const jai=who('jai','request'),ben=who('ben','confirm'),porn=who('porn','manage','finance.payment.view','finance.payment.create');
const row=(c={})=>({state:'REQUESTED',requestedBy:{id:'jai'},paid:false,remainingAmount:'0',refundDueReason:null,recovery:'FIRST_BILL',payment:null,...c});
const paid=(c={})=>row({state:'CONFIRMED',paid:true,remainingAmount:'20',payment:{state:'APPROVED',supplierAllocations:[]},...c});
test('a deposit moves from buyer to manager to accounts',()=>{
 assert.deepEqual(actions(row(),jai),['cancel']);assert.deepEqual(actions(row(),ben),['confirm','cancel']);assert.deepEqual(actions(row(),porn),[]);
 assert.deepEqual(actions(row({requestedBy:{id:'ben'}}),ben),['cancel']);assert.deepEqual(actions(row({state:'CONFIRMED'}),porn),['pay']);
 assert.deepEqual(actions(row({state:'CONFIRMED',payment:{state:'SUBMITTED',supplierAllocations:[]}}),porn),[]);
 assert.deepEqual(actions(paid(),porn),['apply','refund','refund-due']);assert.deepEqual(actions(paid({remainingAmount:'0',payment:{state:'APPROVED',supplierAllocations:[1]}}),porn),[]);
 assert.deepEqual(actions(row({state:'CANCELLED'}),ben),[]);
});
test('status names the next person or outcome',()=>{
 assert.equal(status(row()),'Waiting for agreement confirmation');assert.equal(status(paid()),'Paid, waiting for deduction');assert.equal(status(paid({refundDueReason:'x'})),'Refund being followed up');
 assert.equal(status(paid({remainingAmount:'0.00'})),'Fully used');assert.equal(status(row({state:'CONFIRMED',payment:{state:'CANCELLED',supplierAllocations:[]}})),'Payment failed, pay again or close');
});
test('a first-bill deduction has no typed amount and an instalment needs one',()=>{
 const first={version:3,recovery:'FIRST_BILL'},parts={version:3,recovery:'INSTALMENTS'},form={...emptyStep,invoiceId:'b'};
 assert.deepEqual(body('apply',first,{...form,amount:'5'}),{expectedVersion:3,invoiceId:'b'});assert.equal(body('apply',parts,form),null);assert.equal(body('apply',parts,{...form,amount:'5'}).amount,'5');
 for(const action of ['cancel','pay','refund','refund-due','apply'])assert.equal(body(action,first,emptyStep),null,action);
 assert.equal(evidenceKinds(false).length,3);assert.equal(evidenceKinds(true).length,1);
});
