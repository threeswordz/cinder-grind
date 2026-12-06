import assert from 'node:assert/strict';
import test from 'node:test';
import {assertXpBudgetTerminalApprovals as verify} from './xp-budget-approval-proof.ts';
const id=n=>n.toString(16).padStart(8,'0')+'-0000-0000-0000-000000000000';
const co=id(1),at=new Date('2026-12-03T00:00:00Z');
function fixture(){
 const pins=[{entityType:'PURCHASE_ORDER',entityId:id(2),approvalInstanceId:id(3)}];
 const row=(n,stepNo,actorId)=>({id:id(3),companyId:co,entityType:'PURCHASE_ORDER',entityId:id(2),approvalState:'APPROVED',completedAt:at,approvalWorkflowId:id(4),currentStepNo:2,workflowCompanyId:co,workflowEntityType:'PURCHASE_ORDER',actionId:id(n),actionInstanceId:id(3),action:'APPROVE',actionAt:at,actorCompanyId:co,stepWorkflowId:id(4),stepNo,actorId,stepId:id(10+stepNo),withinDecisionWindow:true});
 const rows=[row(20,1,id(5)),row(21,2,id(5)),row(22,2,id(6))];
 const tx={$queryRaw:async(sql,...args)=>{assert.match(sql.join('?'),/i.started_at <= a.action_at AND a.action_at <= i.completed_at/);assert.deepEqual(args,[co,id(3)]);return rows;}};
 return {rows,run:()=>verify(tx,co,pins)};
}
test('same actor on separate steps and different actors on one step remain valid historical evidence',async()=>{
 const f=fixture();assert.deepEqual(await f.run(),{verifiedApprovalIds:[id(3)],runtimeAdmission:false});
});
test('different action IDs cannot disguise duplicate actor-step evidence',async()=>{
 const f=fixture();f.rows[2].actorId=f.rows[1].actorId;await assert.rejects(f.run(),/HOLD/);
});
test('inconsistent repeated instance header or workflow step identity denies',async()=>{
 for(const patch of [{currentStepNo:3},{completedAt:new Date('2026-12-04Z')},{stepId:id(99)}]){const f=fixture();Object.assign(f.rows[2],patch);await assert.rejects(f.run(),/HOLD/);}
});
test('missing actor/step identity and false or missing database decision-window evidence deny',async()=>{
 for(const patch of [{actorId:null},{stepId:null},{withinDecisionWindow:false},{withinDecisionWindow:null}]){const f=fixture();Object.assign(f.rows[2],patch);await assert.rejects(f.run(),/HOLD/);}
});
