import assert from 'node:assert/strict';
import test from 'node:test';
import {projectXpBudgetReplacement as project} from './xp-budget-replacement.ts';
const line=(orderId,revisionNo,projectId,id,amount,quotationAwardId,wbsId=null,costCodeId='c')=>({orderId,revisionNo,projectId,currencyCode:'THB',quotationAwardId,line:{id,amount,wbsId,costCodeId}});
function fixture(){
 const snapshot={familyHeads:[{poNumber:'PO-X',orderId:'old',revisionNo:1,cancelled:false,currencyCode:'THB',lineCount:2},{poNumber:'PO-Y',orderId:'other',revisionNo:0,cancelled:false,currencyCode:'THB',lineCount:1}],budgets:['a','b','c'].map(projectId=>({id:'budget-'+projectId,companyId:'co',projectId,currencyCode:'THB'})),affectedProjectIds:['a','b','c'],completeBudgetAvailability:false,
 commitments:[line('old',1,'a','old-a','9007199254740993.00000001','x'),line('old',1,'b','old-b','2','y'),line('other',0,'a','other-a','1','z')]};
 const proposal={companyId:'co',poNumber:'PO-X',orderId:'new',revisionNo:3,previousApprovedOrderId:'old',lines:[line('new',3,'b','new-b','1.00000001','y','w'),line('new',3,'c','new-c','3','x')]};return {snapshot,proposal,run:()=>project(snapshot,proposal)};
}
test('replace prior effective approved revision once across removed, retained and added Projects; exact signed decimal deltas',()=>{
 const f=fixture(),r=f.run();assert.deepEqual(r.projects,[
 {projectId:'a',currencyCode:'THB',beforeRaw:'9007199254740994.00000001',afterRaw:'1.00000000',deltaRaw:'-9007199254740993.00000001'},
 {projectId:'b',currencyCode:'THB',beforeRaw:'2.00000000',afterRaw:'1.00000001',deltaRaw:'-0.99999999'},
 {projectId:'c',currencyCode:'THB',beforeRaw:'0.00000000',afterRaw:'3.00000000',deltaRaw:'3.00000000'}]);
 assert.equal(r.dimensions.find(x=>x.projectId==='b'&&x.wbsId===null).afterRaw,'0.00000000');
 assert.equal(r.dimensions.find(x=>x.projectId==='b'&&x.wbsId==='w').beforeRaw,'0.00000000');assert.equal(r.completeBudgetAvailability,false);assert.equal(r.runtimeAdmission,false);
 assert.equal(f.snapshot.commitments.length,3);
});
test('new family adds without subtracting another current commitment',()=>{
 const f=fixture();f.proposal.poNumber='PO-NEW';f.proposal.previousApprovedOrderId=null;f.proposal.lines[0].quotationAwardId='unique1';f.proposal.lines[1].quotationAwardId='unique2';
 assert.equal(f.run().projects[0].deltaRaw,'0.00000000');assert.equal(f.run().projects[1].deltaRaw,'1.00000001');
});
test('missing prior, stale revision, another family award, duplicate line/award, foreign company, out-of-scope or mixed basis deny',()=>{
 for(const mutate of [f=>f.proposal.previousApprovedOrderId='missing',f=>f.proposal.previousApprovedOrderId='other',f=>f.snapshot.familyHeads[0].cancelled=true,f=>f.snapshot.commitments.pop(),f=>f.snapshot.familyHeads[0].revisionNo=2,f=>f.proposal.revisionNo=1,f=>f.proposal.lines[0].quotationAwardId='z',f=>f.proposal.lines[1].quotationAwardId='y',f=>f.proposal.lines[0].line.id='old-a',f=>f.proposal.companyId='foreign',f=>f.proposal.lines[0].projectId='foreign',f=>f.proposal.lines[0].currencyCode='USD',f=>f.proposal.lines[0].line.amount='0.000000001',f=>f.snapshot.affectedProjectIds.push('foreign'),f=>f.snapshot.commitments.push(f.snapshot.commitments[0])]){
  const f=fixture();mutate(f);assert.throws(f.run,/HOLD/);
 }
});
