import assert from 'node:assert/strict';
import test from 'node:test';
import {validXpSinglePoFamily as valid} from '../../dist/authorization/xp-single-po-family.js';
const row=(id,revisionNo,previousRevisionId,state)=>({id,companyId:'co',poNumber:'PO1',scopeKind:'SINGLE_PROJECT',projectId:'p',revisionNo,previousRevisionId,cancelledAt:null,approvalInstanceId:'a-'+id,approvalInstance:{id:'a-'+id,companyId:'co',entityType:'PURCHASE_ORDER',entityId:id,approvalState:state,completedAt:state==='SUBMITTED'?null:new Date('2026-12-03T00:00:00Z')}});
const family=()=>[row('old',0,null,'APPROVED'),row('new',1,'old','SUBMITTED')];
const run=(rows,id='new',mode='PURCHASE_ORDER')=>valid('co','p','PO1',id,rows,mode);
test('latest submitted PO and exact historical approved receipt source are valid',()=>{
 const rows=family();assert.equal(run(rows),true);assert.equal(run(rows,'old','GOODS_RECEIPT'),true);
 rows[1].approvalInstance.approvalState='APPROVED';rows[1].approvalInstance.completedAt=new Date();assert.equal(run(rows,'old','GOODS_RECEIPT'),true);
});
test('pending or rejected receipt source and superseded PO approval target deny',()=>{
 const rows=family();assert.equal(run(rows,'new','GOODS_RECEIPT'),false);assert.equal(run(rows,'old'),false);
 rows[0].approvalInstance.approvalState='REJECTED';assert.equal(run(rows,'old','GOODS_RECEIPT'),false);
 rows[0].approvalInstance.approvalState='APPROVED';rows[0].cancelledAt=new Date();assert.equal(run(rows,'old','GOODS_RECEIPT'),false);
});
test('wrong scope, broken revision ancestry and foreign historical approval deny entire family',()=>{
 for(const mutate of [r=>r[0].companyId='foreign',r=>r[0].projectId='foreign',r=>r[0].scopeKind='CONSOLIDATED',r=>r[0].poNumber='other',r=>r[1].revisionNo=2,r=>r[1].previousRevisionId='other',r=>r[0].approvalInstance.entityId='other',r=>r[0].approvalInstance.completedAt=null,r=>r[0].approvalInstance.id='wrong',r=>r[1].id='old',r=>r.reverse(),r=>r.shift()]){const rows=family();mutate(rows);assert.equal(run(rows),false);}
});
test('unsubmitted draft, unknown target or empty family deny',()=>{
 const rows=family();rows[1].approvalInstanceId=null;rows[1].approvalInstance=null;assert.equal(run(rows),false);assert.equal(run(family(),'missing'),false);assert.equal(run([]),false);
});
