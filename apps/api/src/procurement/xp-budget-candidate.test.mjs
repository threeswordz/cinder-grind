import assert from 'node:assert/strict';
import test from 'node:test';
import {buildXpBudgetCandidate as build} from './xp-budget-candidate.ts';
import {projectXpBudgetReplacement as project} from './xp-budget-replacement.ts';
const line=(id,allocationProjectId,quotationAwardId,amount)=>({id,allocationCompanyId:'co',allocationProjectId,quotationAwardId,amount:{toFixed:()=>amount},wbsId:null,costCodeId:'cost'});
function fixture(){
 const date=new Date('2026-12-03Z');
 const row=(id,revisionNo,previousRevisionId,state,lines)=>({id,companyId:'co',poNumber:'PO-X',revisionNo,previousRevisionId,scopeKind:'CONSOLIDATED',projectId:null,supplierId:'supplier',currencyCode:'THB',cancelledAt:null,approvalInstanceId:state?'approval-'+id:null,approvalInstance:state?{approvalState:state}:null,submittedAt:state?date:null,submittedByUserId:state?'submitter':null,lines});
 const family=[row('approved',0,null,'APPROVED',[line('a0','a','x','10'),line('b0','b','y','2')]),row('rejected',1,'approved','REJECTED',[line('a1','a','x','11'),line('b1','b','y','2')]),row('candidate',2,'rejected','SUBMITTED',[line('b2','b','y','1'),line('c2','c','x','3')])];
 const locks=['a','b','c'];const run=()=>build('co','candidate',family,locks);
 return {family,locks,run};
}
test('persisted pending candidate replaces effective approved revision, never the rejected predecessor',()=>{
 const f=fixture(),p=f.run();assert.equal(p.previousApprovedOrderId,'approved');assert.equal(p.revisionNo,2);
 assert.deepEqual(p.lines.map(l=>[l.projectId,l.quotationAwardId,l.line.amount]),[['b','y','1'],['c','x','3']]);
 const snapshot={familyHeads:[{poNumber:'PO-X',orderId:'approved',revisionNo:0,cancelled:false,currencyCode:'THB',lineCount:2}],budgets:f.locks.map(projectId=>({id:'budget-'+projectId,companyId:'co',projectId,currencyCode:'THB'})),affectedProjectIds:f.locks,completeBudgetAvailability:false,
  commitments:f.family[0].lines.map(l=>({orderId:'approved',revisionNo:0,projectId:l.allocationProjectId,currencyCode:'THB',quotationAwardId:l.quotationAwardId,line:{id:l.id,amount:l.amount.toFixed(),wbsId:l.wbsId,costCodeId:l.costCodeId}}))};
 assert.deepEqual(project(snapshot,p).projects.map(x=>[x.projectId,x.deltaRaw]),[['a','-10.00000000'],['b','-1.00000000'],['c','3.00000000']]);
 snapshot.familyHeads[0].orderId='rejected';assert.throws(()=>project(snapshot,p),/HOLD/);
});
test('a genuine unsubmitted draft is a diagnostic candidate; approved and cancelled candidates are not',()=>{
 const f=fixture();Object.assign(f.family[2],{approvalInstanceId:null,approvalInstance:null,submittedAt:null,submittedByUserId:null});assert.equal(f.run().orderId,'candidate');
 f.family[2].submittedAt=new Date();assert.throws(f.run,/HOLD/);
 const g=fixture();g.family[2].approvalInstance.approvalState='APPROVED';assert.throws(g.run,/HOLD/);
 const h=fixture();h.family[2].cancelledAt=new Date();assert.throws(h.run,/HOLD/);
});
test('entire historical/current Project union, exact chain and same Company/family required',()=>{
 for(const mutate of [f=>f.locks.shift(),f=>f.locks.push('a'),f=>f.family[0].cancelledAt=new Date(),f=>f.family[1].previousRevisionId='wrong',f=>f.family[1].poNumber='OTHER',f=>f.family[1].companyId='foreign',f=>f.family[2].lines[0].allocationCompanyId='foreign',f=>f.family[2].lines[0].allocationProjectId='foreign',f=>f.family[2].lines[1].quotationAwardId='y',f=>f.family[2].lines.pop(),f=>f.family.pop()]){const f=fixture();mutate(f);assert.throws(f.run,/HOLD/);}
});
