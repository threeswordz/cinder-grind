import assert from 'node:assert/strict';
import test from 'node:test';
import {hasXpRevisionSourceApproval as source} from '../../dist/authorization/xp-po-approval-ancestry.js';
import {validXpSinglePoFamily as family} from '../../dist/authorization/xp-single-po-family.js';
const at=new Date('2026-12-03T00:00:00Z');
const row=(id,revisionNo,previousRevisionId,state)=>({id,companyId:'co',poNumber:'PO1',scopeKind:'SINGLE_PROJECT',projectId:'p',revisionNo,previousRevisionId,cancelledAt:null,approvalInstanceId:state===null?null:'a-'+id,approvalInstance:state===null?null:{id:'a-'+id,companyId:'co',entityType:'PURCHASE_ORDER',entityId:id,approvalState:state,completedAt:state==='SUBMITTED'?null:at}});
test('only exact approved and rejected terminal decision ancestry can support a revision',()=>{
 for(const state of ['APPROVED','REJECTED'])assert.equal(source(row('old',0,null,state),'co'),true);
 for(const state of [null,'SUBMITTED','RETURNED','CANCELLED','UNKNOWN'])assert.equal(source(row('old',0,null,state),'co'),false);
 const wrong=row('old',0,null,'APPROVED');wrong.approvalInstance.entityId='other';assert.equal(source(wrong,'co'),false);
});
test('valid retained rejected source and approved history preserve existing revision and GR policy',()=>{
 const rows=[row('a',0,null,'APPROVED'),row('b',1,'a','REJECTED'),row('c',2,'b','SUBMITTED')];
 assert.equal(family('co','p','PO1','c',rows,'PURCHASE_ORDER'),true);
 assert.equal(family('co','p','PO1','a',rows,'GOODS_RECEIPT'),true);
});
test('nonterminal historical revision fails both decision and receipt binding',()=>{
 for(const state of [null,'SUBMITTED','RETURNED','CANCELLED']){
  const rows=[row('a',0,null,'APPROVED'),row('b',1,'a',state),row('c',2,'b','SUBMITTED')];
  assert.equal(family('co','p','PO1','c',rows,'PURCHASE_ORDER'),false);
  assert.equal(family('co','p','PO1','a',rows,'GOODS_RECEIPT'),false);
 }
});
test('draft head is not forced into terminal state but cannot be a decision or GR source',()=>{
 const rows=[row('a',0,null,'APPROVED'),row('b',1,'a',null)];
 assert.equal(family('co','p','PO1','a',rows,'GOODS_RECEIPT'),true);
 assert.equal(family('co','p','PO1','b',rows,'PURCHASE_ORDER'),false);
});
