import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyBillingSourceReadback as verify} from './acc03-billing-r14-readback.ts';
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const h='a'.repeat(64);
const scope={companyId:id(1),projectId:id(2),invoiceId:id(3),confirmationId:id(4),expectedSnapshotHash:h};
const confirm={...scope,kind:'confirmation',actorUserId:id(5),requestKey:'confirm-1',sourceDocumentIds:[id(7),id(6)]};
const issue={...scope,kind:'issuance',actorUserId:id(8),requestKey:'issue-1',issuanceId:id(9)};
const row={confirmationId:id(4),confirmationActor:id(5),confirmationKey:'confirm-1',snapshotHash:h,storedHash:h,
  sourceDocumentIds:[id(6),id(7)],confirmationAuditCount:1,confirmationAuditMatches:1,invoiceState:'ISSUED',approvalInstanceId:null,
  issuanceId:id(9),issuanceActor:id(8),issuanceKey:'issue-1',issuanceHash:h,issuanceConfirmationId:id(4),issuanceAuditCount:1,issuanceAuditMatches:1};
const adapter=(rows,check=()=>{})=>({async $queryRaw(query,...values){check(query,values);return rows;}});
test('exact confirmation and issuance source readback with scoped parameter binding',async()=>{
 for(const req of [confirm,issue]) assert.equal(await verify(adapter([row],(query,values)=>{
  assert.deepEqual(values,[scope.companyId,scope.projectId,scope.invoiceId,scope.confirmationId]);
  const sql=query.join('?');
  assert.match(sql,/c\.company_id=\?::uuid AND c\.project_id=\?::uuid/);
  assert.match(sql,/c\.client_invoice_id=\?::uuid AND c\.id=\?::uuid/);
  assert.match(sql,/sha256\(convert_to\(c\.snapshot::text,'UTF8'\)\)/);
  assert.match(sql,/a\.new_values->>'confirmationId'=c\.id::text/);
  assert.match(sql,/a\.action='BILLING_ISSUED'/);
  assert.doesNotMatch(sql,/client_billing_confirmation_snapshot|FOR UPDATE|\bINSERT\b|\bUPDATE\b|\bDELETE\b/i);
 }),req),true);
});
test('historical confirmation evidence stays distinct from issuance and mutable draft state',async()=>{
 for(const invoiceState of ['DRAFT','ISSUED','APPROVED']) assert.equal(await verify(adapter([{...row,invoiceState,issuanceId:null,issuanceAuditCount:0,issuanceAuditMatches:0}]),confirm),true);
 assert.equal(await verify(adapter([{...row,invoiceState:'DRAFT'}]),issue),false);
});
test('missing, duplicate, corrupt source hash or audit denies either operation',async()=>{
 for(const req of [confirm,issue]){
  for(const rows of [[],[row,row]])assert.equal(await verify(adapter(rows),req),false);
  for(const delta of [{confirmationId:id(99)},{confirmationActor:''},{snapshotHash:'b'.repeat(64)},{storedHash:'b'.repeat(64)},
    {confirmationAuditCount:0},{confirmationAuditCount:2},{confirmationAuditMatches:0},{confirmationAuditMatches:2}])
   assert.equal(await verify(adapter([{...row,...delta}]),req),false);
 }
});
test('confirmation replay rejects changed actor, key or document selection including duplicates',async()=>{
 for(const delta of [{actorUserId:id(99)},{requestKey:'changed'},{sourceDocumentIds:[]},{sourceDocumentIds:[id(6)]},
  {sourceDocumentIds:[id(6),id(99)]},{sourceDocumentIds:[id(6),id(6)]}])assert.equal(await verify(adapter([row]),{...confirm,...delta}),false);
 assert.equal(await verify(adapter([{...row,sourceDocumentIds:[id(6),id(6)]}]),confirm),false);
});
test('issuance replay requires exact receipt, independent actor, no approval instance and exactly one matching audit',async()=>{
 for(const delta of [{invoiceState:'APPROVED'},{approvalInstanceId:id(99)},{issuanceId:null},{issuanceId:id(99)},
  {issuanceActor:id(5)},{issuanceActor:id(99)},{issuanceKey:'changed'},{issuanceHash:'b'.repeat(64)},
  {issuanceConfirmationId:id(99)},{issuanceAuditCount:0},{issuanceAuditCount:2},{issuanceAuditMatches:0}])
   assert.equal(await verify(adapter([{...row,...delta}]),issue),false);
 assert.equal(await verify(adapter([{...row,confirmationActor:issue.actorUserId}]),issue),false);
});
test('invalid hash does not query; query errors propagate instead of becoming successful readback',async()=>{
 const fail={async $queryRaw(){throw Error('database unavailable');}};
 assert.equal(await verify(fail,{...confirm,expectedSnapshotHash:'bad'}),false);
 await assert.rejects(verify(fail,issue),/database unavailable/);
});
