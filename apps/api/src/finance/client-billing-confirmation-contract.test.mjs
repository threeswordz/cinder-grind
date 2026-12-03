import assert from 'node:assert/strict';
import test from 'node:test';
import {parseBillingConfirmationSelection as selection,parseBillingConfirmationRequest as parse,matchesBillingConfirmationReplay as matches,billingConfirmationReceipt as receipt} from './client-billing-confirmation-contract.ts';
const id=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const base={projectId:id('1'),invoiceId:id('2'),sourceDocumentIds:[id('4'),id('3')],expectedSnapshotHash:'a'.repeat(64),requestKey:'request-1'};
test('exact confirmation request sorts and freezes document IDs without altering original input',()=>{
 const x=parse(base);assert.deepEqual(x.sourceDocumentIds,[id('3'),id('4')]);assert.deepEqual(base.sourceDocumentIds,[id('4'),id('3')]);
 assert.ok(Object.isFrozen(x)&&Object.isFrozen(x.sourceDocumentIds));
});
test('unknown fields, forged amounts, missing or duplicate source IDs and invalid keys deny',()=>{
 for(const change of [{totalAmount:'1.00'},{issued:true},{sourceDocumentIds:[]},{sourceDocumentIds:[id('3'),id('3')]},{sourceDocumentIds:[null]},{sourceDocumentIds:Array(51).fill(id('3'))},{projectId:'bad'},{expectedSnapshotHash:'x'.repeat(64)},{requestKey:' bad '}])assert.throws(()=>parse({...base,...change}),/BILLING_CONFIRMATION_INVALID/);
});
test('exact replay binds invoice, Project, hash and complete document set',()=>{
 const x=parse(base),row={projectId:x.projectId,clientInvoiceId:x.invoiceId,snapshotHash:x.expectedSnapshotHash,sourceDocumentIds:base.sourceDocumentIds};
 assert.equal(matches(row,x),true);
 for(const changed of [{projectId:id('5')},{clientInvoiceId:id('6')},{snapshotHash:'b'.repeat(64)},{sourceDocumentIds:[id('3')]},{sourceDocumentIds:[id('3'),id('5')]}])assert.equal(matches({...row,...changed},x),false);
});
test('receipt cannot be confused with invoice issuance or AR recognition',()=>{
 const x=receipt({id:id('5'),clientInvoiceId:base.invoiceId,snapshotHash:base.expectedSnapshotHash,confirmedAt:new Date('2026-12-03T00:00:00Z')});
 assert.deepEqual(x,{id:id('5'),invoiceId:base.invoiceId,snapshotHash:base.expectedSnapshotHash,confirmedAt:'2026-12-03T00:00:00.000Z',status:'CONFIRMATION_EVIDENCE_ONLY',arRecognized:false,issued:false});
});
test('preview takes selection only, does not require a fabricated hash, and rejects sparse or injected fields',()=>{
 const {projectId,invoiceId,sourceDocumentIds}=base;const x={projectId,invoiceId,sourceDocumentIds};
 assert.deepEqual(selection(x).sourceDocumentIds,[id('3'),id('4')]);
 assert.throws(()=>selection(base),/BILLING_CONFIRMATION_INVALID/);
 assert.throws(()=>selection({...x,sourceDocumentIds:Array(1)}),/BILLING_CONFIRMATION_INVALID/);
 assert.throws(()=>selection({...x,amount:'1.00'}),/BILLING_CONFIRMATION_INVALID/);
});
