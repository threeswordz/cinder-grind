import test from 'node:test';
import assert from 'node:assert/strict';
import {requirePaymentReceipt as check} from './payment-command-receipt.ts';
const expected={projectId:'P',id:'A',companyId:'C'};
const receipt={data:{...expected,state:'SUBMITTED'}};
test('exact existing payment identity retains original result and accepts later canonical state on replay',()=>{assert.equal(check(receipt,expected),receipt);const later={data:{...receipt.data,state:'APPROVED'}};assert.equal(check(later,expected),later);});
test('substituted project, company, payment or missing identity fails before caller can clear retry key',()=>{for(const change of [{projectId:'Q'},{id:'B'},{companyId:'D'},{id:''},{companyId:''}])assert.throws(()=>check({data:{...receipt.data,...change}},expected),/PAYMENT_COMMAND_RECEIPT_SCOPE_MISMATCH/);assert.throws(()=>check({},expected),/PAYMENT_COMMAND_RECEIPT_SCOPE_MISMATCH/);});
test('new draft receipt is constrained by known project without inventing a preassigned id or company',()=>{assert.equal(check(receipt,{projectId:'P'}),receipt);assert.throws(()=>check(receipt,{projectId:'Q'}),/PAYMENT_COMMAND_RECEIPT_SCOPE_MISMATCH/);});
