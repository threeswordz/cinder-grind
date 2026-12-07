import test from 'node:test';
import assert from 'node:assert/strict';
import {requirePaymentReceipt as check,requireAllocationCorrectionReceipt as correction} from './payment-command-receipt.ts';
const expected={projectId:'P',id:'A',companyId:'C'};
const receipt={data:{...expected,state:'SUBMITTED'}};
test('exact existing payment identity retains original result and accepts later canonical state on replay',()=>{assert.equal(check(receipt,expected),receipt);const later={data:{...receipt.data,state:'APPROVED'}};assert.equal(check(later,expected),later);});
test('substituted project, company, payment or missing identity fails before caller can clear retry key',()=>{for(const change of [{projectId:'Q'},{id:'B'},{companyId:'D'},{id:''},{companyId:''}])assert.throws(()=>check({data:{...receipt.data,...change}},expected),/PAYMENT_COMMAND_RECEIPT_SCOPE_MISMATCH/);assert.throws(()=>check({},expected),/PAYMENT_COMMAND_RECEIPT_SCOPE_MISMATCH/);});
test('new draft receipt is constrained by known project without inventing a preassigned id or company',()=>{assert.equal(check(receipt,{projectId:'P'}),receipt);assert.throws(()=>check(receipt,{projectId:'Q'}),/PAYMENT_COMMAND_RECEIPT_SCOPE_MISMATCH/);});

test('allocation correction confirms exact target, new identity and monetary amount',()=>{
 const types=[['SUPPLIER_INVOICE','supplierAllocations','supplierInvoice'],['CLIENT_INVOICE','clientAllocations','clientInvoice'],['SUBCONTRACT_CERTIFICATION','subcontractAllocations','subcontractCertification']];
 for(const [targetType,key,target] of types){
  const command={...expected,targetType,targetId:'T',allocationId:'OLD',amount:'45'};
  const entry={id:'NEW',allocatedAmount:'45.00',[target]:{id:'T'}};
  const good={data:{...receipt.data,supplierAllocations:[],clientAllocations:[],subcontractAllocations:[],[key]:[entry]}};
  assert.equal(correction(good,command),good);
  for(const invalid of [[{...entry,id:'OLD'}],[{...entry,allocatedAmount:'44.99'}],[{...entry,[target]:{id:'WRONG'}}],[entry,{...entry,id:'OTHER'}],[],undefined]){
   assert.throws(()=>correction({data:{...good.data,[key]:invalid}},command),/PAYMENT_ALLOCATION_CORRECTION_RECEIPT_INVALID/);
  }
  assert.throws(()=>correction({data:{...good.data,companyId:'D'}},command),/PAYMENT_COMMAND_RECEIPT_SCOPE_MISMATCH/);
 }
});
