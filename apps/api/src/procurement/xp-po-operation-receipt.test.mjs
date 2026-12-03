import assert from 'node:assert/strict';
import test from 'node:test';
import {matchesXpPoOperation as matches,matchesXpPoEditVersion as edit,matchesXpPoLifecycleResult as result} from '../../dist/procurement/xp-po-operation-receipt.js';
const id=n=>n.toString(16).padStart(8,'0')+'-0000-0000-0000-000000000000';
const t0='2026-12-03T00:00:00.000Z',t1=new Date('2026-12-03T00:00:00.001Z'),t2=new Date('2026-12-03T00:00:00.002Z');
const pin=(action='CREATE_REVISION')=>({companyId:id(1),actorUserId:id(2),requestKey:id(3),originSessionId:id(4),action,bodyDigest:'a'.repeat(64),purchaseOrderId:id(5)});
const receipt=(p=pin())=>({...p,createdAt:new Date(t0),affectedProjectIds:p.action==='EDIT_DRAFT'?[id(7),id(8)]:[],editedVersionAt:p.action==='EDIT_DRAFT'?t1:null});
const revision=(p=pin())=>({id:id(6),companyId:p.companyId,previousRevisionId:null,revisionNo:0,revisionReason:null,createdByUserId:p.actorUserId,submittedByUserId:null,submittedAt:null,approvalInstanceId:null});
test('exact stored operation receipt matches all columns and action-specific default shape',()=>{
 for(const action of ['CREATE_REVISION','SUBMIT','EDIT_DRAFT']){const p=pin(action);assert.equal(matches(receipt(p),p),true);}
 const p=pin();for(const patch of [{affectedProjectIds:[id(7)]},{editedVersionAt:t1},{createdAt:new Date(NaN)}])assert.equal(matches({...receipt(p),...patch},p),false);
});
test('same digest cannot disguise mismatched actor, Company, session, key, action or result ID',()=>{
 const p=pin();for(const [key,value] of Object.entries({companyId:id(99),actorUserId:id(99),originSessionId:id(99),requestKey:id(99),action:'SUBMIT',purchaseOrderId:id(99),bodyDigest:'b'.repeat(64)}))assert.equal(matches({...receipt(p),[key]:value},p),false,key);
});
test('draft replay requires a real monotonic historical edit version and canonical original scope',()=>{
 const p=pin('EDIT_DRAFT'),r=receipt(p);assert.equal(edit(r,p,t0,t2),true);assert.equal(edit(r,p,t0,t1,[id(7),id(8)]),true);
 for(const patch of [{editedVersionAt:new Date(t0)},{editedVersionAt:new Date(t2.getTime()+1)},{editedVersionAt:null},{affectedProjectIds:[]},{affectedProjectIds:[id(8),id(7)]},{affectedProjectIds:[id(7),id(7)]},{affectedProjectIds:['invalid']}])assert.equal(edit({...r,...patch},p,t0,t2),false);
 assert.equal(edit(r,p,t0,t2,[id(7),id(8)]),false);assert.equal(edit(r,p,t0,t1,[id(7),id(9)]),false);assert.equal(edit(r,p,'invalid',t2),false);
});
test('revision replay proves exact predecessor, consecutive revision, maker and recorded reason; later edits remain eligible',()=>{
 const p=pin(),s=revision(p),r={...s,id:p.purchaseOrderId,previousRevisionId:s.id,revisionNo:1,revisionReason:'Original reason'};
 assert.equal(result(p,s,r,'Original reason'),true);assert.equal(result(p,s,{...r,submittedAt:t2,approvalInstanceId:id(10)},'Original reason'),true);
 for(const patch of [{previousRevisionId:id(99)},{revisionNo:2},{revisionReason:'other'},{createdByUserId:id(99)},{companyId:id(99)},{id:id(99)}])assert.equal(result(p,s,{...r,...patch},'Original reason'),false);
});
test('submission replay needs exact submitted source, maker, timestamp and approval pin',()=>{
 const p=pin('SUBMIT'),s={...revision(p),id:p.purchaseOrderId},r={...s,submittedByUserId:p.actorUserId,submittedAt:t1,approvalInstanceId:id(10)};
 assert.equal(result(p,s,r,'PO'),true);for(const patch of [{submittedByUserId:id(99)},{submittedAt:null},{submittedAt:new Date(NaN)},{approvalInstanceId:null},{approvalInstanceId:'wrong'},{id:id(99)}])assert.equal(result(p,s,{...r,...patch},'PO'),false);
});
