import test from 'node:test';
import assert from 'node:assert/strict';
import {receivableBasis,eligibleClientReceiptTarget} from '../../dist/finance/client-billing-receivable-contract.js';
const scope={companyId:'c',projectId:'p',clientInvoiceId:'i'};
const snapshotHash='a'.repeat(64);
const confirmation={id:'confirm',...scope,confirmedByUserId:'ben',snapshotHash};
const issuance={id:'issue',...scope,confirmationId:'confirm',issuedByUserId:'porn',snapshotHash,confirmation};
const base={id:'i',companyId:'c',projectId:'p',customerId:'customer',currencyCode:'THB',approvalInstanceId:null};
const audit={companyId:'c',entityType:'CLIENT_INVOICE',entityId:'i',action:'BILLING_ISSUED',actorUserId:'porn',newValues:{issuanceId:'issue',confirmationId:'confirm',snapshotHash,glPosted:false}};
const issued={...base,state:'ISSUED',billingIssuances:[issuance],billingConfirmationVerified:true,billingIssuanceAudits:[audit]};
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
test('missing and duplicate issuance audit evidence denies receivable and receipt eligibility',()=>{
 for(const rows of [undefined,[],[audit,audit]]){const invoice={...issued,billingIssuanceAudits:rows};assert.equal(receivableBasis(invoice),'INTEGRITY_HOLD');assert.equal(eligibleClientReceiptTarget(invoice,payment),false);}
});
test('wrong audit scope, action, actor or payload denies eligibility',()=>{
 const deny=rows=>{const invoice={...issued,billingIssuanceAudits:rows};assert.equal(receivableBasis(invoice),'INTEGRITY_HOLD');assert.equal(eligibleClientReceiptTarget(invoice,payment),false);};
 for(const key of ['companyId','entityType','entityId','action','actorUserId'])deny([{...audit,[key]:'foreign'}]);
 for(const delta of [{issuanceId:'other'},{confirmationId:'other'},{snapshotHash:'b'.repeat(64)},{glPosted:true},{unexpected:true}])deny([{...audit,newValues:{...audit.newValues,...delta}}]);
});

test('selected confirmation must be independently verified in the scoped transaction',()=>{
 for(const billingConfirmationVerified of [undefined,false]){
  const invoice={...issued,billingConfirmationVerified};
  assert.equal(receivableBasis(invoice),'INTEGRITY_HOLD');
  assert.equal(eligibleClientReceiptTarget(invoice,payment),false);
 }
});
