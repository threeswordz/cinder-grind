import assert from 'node:assert/strict';
import test from 'node:test';
import {assertXpBudgetTerminalApprovals as verify} from './xp-budget-approval-proof.ts';
const id=n=>n.toString(16).padStart(8,'0')+'-0000-0000-0000-000000000000';
const co=id(1),at=new Date();
function fixture(){
 const pins=[{entityType:'PURCHASE_ORDER',entityId:id(2),approvalInstanceId:id(3)},{entityType:'BUDGET_REVISION',entityId:id(4),approvalInstanceId:id(5)}];
 const row=(pin,n,stepNo)=>({id:pin.approvalInstanceId,companyId:co,entityType:pin.entityType,entityId:pin.entityId,approvalState:'APPROVED',completedAt:at,approvalWorkflowId:id(n+20),currentStepNo:2,workflowCompanyId:co,workflowEntityType:pin.entityType,actionId:id(n+30+stepNo),actionInstanceId:pin.approvalInstanceId,action:'APPROVE',actionAt:at,actorCompanyId:co,stepWorkflowId:id(n+20),stepNo,actorId:id(n+60),stepId:id(n+80+stepNo),withinDecisionWindow:true});
 const rows=[row(pins[0],10,1),row(pins[0],10,2),row(pins[1],20,2)];let calls=0;
 const tx={$queryRaw:async(sql,...values)=>{calls++;assert.match(sql.join('?'),/LEFT JOIN public.approval_actions/);assert.deepEqual(values,[co,[id(3),id(5)].join(',')]);return rows;}};
 return {pins,rows,run:()=>verify(tx,co,pins),calls:()=>calls};
}
test('both exact terminal action chains verified without consulting current workflow roles',async()=>{
 const f=fixture();assert.deepEqual(await f.run(),{verifiedApprovalIds:[id(3),id(5)],runtimeAdmission:false});assert.equal(f.calls(),1);
});
test('missing terminal action, missing source and duplicate evidence deny',async()=>{
 for(const mutate of [f=>f.rows.splice(1,1),f=>f.rows.pop(),f=>f.rows.push(f.rows[0]),f=>f.rows[1].actionId=null]){const f=fixture();mutate(f);await assert.rejects(f.run(),/HOLD/);}
});
test('foreign workflow, actor, source, instance or step, invalid timestamp and nonapproval deny',async()=>{
 for(const patch of [{workflowCompanyId:id(99)},{workflowEntityType:'OTHER'},{actorCompanyId:id(99)},{entityId:id(99)},{actionInstanceId:id(99)},{stepWorkflowId:id(99)},{stepNo:3},{action:'REJECT'},{completedAt:null},{actionAt:null},{approvalState:'SUBMITTED'}]){const f=fixture();Object.assign(f.rows[1],patch);await assert.rejects(f.run(),/HOLD/);}
});
test('duplicate source pins or invalid IDs deny before any SQL',async()=>{
 const f=fixture();f.pins.push(f.pins[0]);await assert.rejects(f.run(),/HOLD/);assert.equal(f.calls(),0);
 const g=fixture();g.pins[0].entityId='wrong';await assert.rejects(g.run(),/HOLD/);assert.equal(g.calls(),0);
});
