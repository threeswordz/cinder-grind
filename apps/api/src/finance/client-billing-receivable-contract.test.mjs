import test from 'node:test';
import assert from 'node:assert/strict';
import {receivableBasis,eligibleClientReceiptTarget} from './client-billing-receivable-contract.ts';
const scope={companyId:'c',projectId:'p',clientInvoiceId:'i'};
const snapshotHash='a'.repeat(64);
const confirmation={id:'confirm',...scope,confirmedByUserId:'ben',snapshotHash};
const issuance={id:'issue',...scope,confirmationId:'confirm',issuedByUserId:'porn',snapshotHash,confirmation};
const base={id:'i',companyId:'c',projectId:'p',customerId:'customer',currencyCode:'THB',approvalInstanceId:null};
const issued={...base,state:'ISSUED',billingIssuances:[issuance]};
const legacy={...base,state:'APPROVED',approvalInstanceId:'legacy',billingIssuances:[]};
const payment={companyId:'c',projectId:'p',customerId:'customer',currencyCode:'THB',paymentDirection:'INBOUND'};
test('legacy approval and issuance are mutually exclusive recognition bases',()=>{
 assert.equal(receivableBasis(legacy),'LEGACY_APPROVED');assert.equal(receivableBasis(issued),'CONFIRMED_ISSUED');
 assert.equal(receivableBasis({...legacy,billingIssuances:[issuance]}),'INTEGRITY_HOLD');
 assert.equal(receivableBasis({...issued,approvalInstanceId:'fabricated'}),'INTEGRITY_HOLD');
});
test('confirmation alone never creates a receivable',()=>{
 for(const state of ['DRAFT','SUBMITTED','REJECTED','CANCELLED','UNKNOWN']){
  assert.equal(receivableBasis({...base,state,billingIssuances:[]}),'INELIGIBLE');
  assert.equal(receivableBasis({...base,state,billingIssuances:[issuance]}),'INTEGRITY_HOLD');
 }
});
test('missing or duplicate issuance fails closed',()=>{
 for(const billingIssuances of [[],[issuance,issuance]])assert.equal(receivableBasis({...issued,billingIssuances}),'INTEGRITY_HOLD');
});
test('scope, confirmation identity, snapshot and distinct issuer must match',()=>{
 for(const key of ['companyId','projectId','clientInvoiceId']){
  assert.equal(receivableBasis({...issued,billingIssuances:[{...issuance,[key]:'other'}]}),'INTEGRITY_HOLD');
  assert.equal(receivableBasis({...issued,billingIssuances:[{...issuance,confirmation:{...confirmation,[key]:'other'}}]}),'INTEGRITY_HOLD');
 }
 for(const p of [{confirmation:null},{confirmationId:'other'},{snapshotHash:'invalid'},{snapshotHash:'b'.repeat(64)},{issuedByUserId:'ben'}])
  assert.equal(receivableBasis({...issued,billingIssuances:[{...issuance,...p}]}),'INTEGRITY_HOLD');
});
test('payment eligibility retains exact inbound Company Project Customer THB boundary',()=>{
 for(const invoice of [issued,legacy]){
  assert.equal(eligibleClientReceiptTarget(invoice,payment),true);
  for(const p of [{companyId:'other'},{projectId:'other'},{customerId:'other'},{customerId:null},{currencyCode:'USD'},{paymentDirection:'OUTBOUND'}])
   assert.equal(eligibleClientReceiptTarget(invoice,{...payment,...p}),false);
  assert.equal(eligibleClientReceiptTarget({...invoice,currencyCode:'USD'}, {...payment,currencyCode:'USD'}),false);
 }
 assert.equal(eligibleClientReceiptTarget({...issued,billingIssuances:[]},payment),false);
 assert.equal(eligibleClientReceiptTarget({...base,state:'DRAFT',billingIssuances:[]},payment),false);
});
