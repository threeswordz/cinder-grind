import test from 'node:test';
import assert from 'node:assert/strict';
import {parseBillingIssuanceRequest,matchesBillingIssuanceReplayConfirmation as matches} from './client-billing-issuance-contract.ts';
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const h='a'.repeat(64),scope={companyId:id(1),userId:id(2)};
const req=parseBillingIssuanceRequest({projectId:id(3),invoiceId:id(4),confirmationId:id(5),expectedSnapshotHash:h,requestKey:'issue-1'});
const row={companyId:scope.companyId,projectId:req.projectId,clientInvoiceId:req.invoiceId,confirmationId:req.confirmationId,issuedByUserId:scope.userId,requestKey:req.requestKey,snapshotHash:h};
const pin={id:req.confirmationId,companyId:scope.companyId,projectId:req.projectId,clientInvoiceId:req.invoiceId,confirmedByUserId:id(6),snapshotHash:h};
test('exact durable issuance and distinct confirmation match without a current draft snapshot',()=>assert.equal(matches(scope,req,row,pin),true));
test('missing confirmation, wrong scope, identity, confirmer or immutable hash deny replay',()=>{
 assert.equal(matches(scope,req,row,null),false);
 for(const delta of [{id:id(9)},{companyId:id(9)},{projectId:id(9)},{clientInvoiceId:id(9)},{confirmedByUserId:scope.userId},{confirmedByUserId:''},{snapshotHash:'b'.repeat(64)}])assert.equal(matches(scope,req,row,{...pin,...delta}),false);
});
test('a valid confirmation cannot rescue a mismatched issuance replay',()=>{
 for(const delta of [{companyId:id(9)},{projectId:id(9)},{clientInvoiceId:id(9)},{confirmationId:id(9)},{issuedByUserId:id(9)},{requestKey:'different'},{snapshotHash:'b'.repeat(64)}])assert.equal(matches(scope,req,{...row,...delta},pin),false);
});
