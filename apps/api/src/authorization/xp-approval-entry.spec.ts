import assert from 'node:assert/strict';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { ProjectAccessService } from '../projects/project-access.service';
import { assertXpApprovalEntry, XpApprovalSource } from './xp-approval-entry';
import { XpAuthorityReadTransaction } from './xp-authority-transaction';

const auth:AuthenticatedUserContext={sessionId:'session',userId:'checker',companyId:'company',
  email:'synthetic@example.invalid',displayName:'Synthetic',roleCodes:['CHECKER'],permissions:['procurement.po.approve'],csrfTokenHash:'synthetic'};
const source:XpApprovalSource={entityType:'PURCHASE_ORDER',entityId:'po',approvalInstanceId:'approval',
  makerUserIds:['maker'],projectIds:['b','a','b']};
function fixture(){
 const calls:string[]=[];
 const role={companyId:'company',roleCode:'CHECKER',isActive:true};
 const instance={currentStepNo:1,workflow:{companyId:'company',entityType:'PURCHASE_ORDER',isActive:true,
   steps:[{stepNo:1,stepRoles:[{role}]}]}};
 let visible=['a','b'];
 const tx={project:{findMany:async (args:unknown)=>{calls.push('projects');assert.deepEqual(args,
   {where:{AND:[{companyId:'company',members:{some:{employeeId:'employee',isActive:true}}},{companyId:'company',isActive:true,id:{in:['a','b']}}]},select:{id:true}});
   return visible.map(id=>({id}));}},
   approvalInstance:{findFirst:async (args:{where:unknown})=>{calls.push('approval');assert.deepEqual(args.where,
   {id:'approval',companyId:'company',entityType:'PURCHASE_ORDER',entityId:'po',approvalState:'SUBMITTED'});
   return instance;}}} as unknown as Prisma.TransactionClient;
 const context:XpAuthorityReadTransaction={tx,auth:{...auth,permissions:[...auth.permissions],roleCodes:[...auth.roleCodes]},epoch:1n};
 const access={scopeWhere:async (effective:AuthenticatedUserContext,actualTx:unknown)=>{
   calls.push('scope');assert.equal(effective,context.auth);assert.equal(actualTx,tx);
   return {companyId:'company',members:{some:{employeeId:'employee',isActive:true}}};
 }} as unknown as ProjectAccessService;
 return {calls,role,instance,context,access,setVisible:(ids:string[])=>{visible=ids;}};
}
test('XP approval entry uses one effective transaction, exact nonempty Project union and current role',async()=>{
 const f=fixture();await assertXpApprovalEntry(f.context,f.access,source,'APPROVE');
 assert.deepEqual(f.calls,['scope','projects','approval']);
});
test('missing permission, empty scope and any maker self-approval deny before lookup',async()=>{
 for(const input of [{...source,projectIds:[]},{...source,makerUserIds:[]},{...source,makerUserIds:['maker','checker']}]){
  const f=fixture();await assert.rejects(assertXpApprovalEntry(f.context,f.access,input,'APPROVE'),{name:'ForbiddenException'});
  assert.deepEqual(f.calls,[]);
 }
 const f=fixture();await assert.rejects(assertXpApprovalEntry(f.context,f.access,source,'REJECT'),{name:'ForbiddenException'});
 assert.deepEqual(f.calls,[]);
});
test('partial or foreign Project result denies before approval lookup',async()=>{
 for(const ids of [[],['a'],['a','foreign']]){
  const f=fixture();f.setVisible(ids);await assert.rejects(assertXpApprovalEntry(f.context,f.access,source,'APPROVE'),{name:'ForbiddenException'});
  assert.deepEqual(f.calls,['scope','projects']);
 }
});
test('stale, inactive and cross-Company configured approval roles deny',async()=>{
 for(const alter of [(f:ReturnType<typeof fixture>)=>{f.role.isActive=false;},
  (f:ReturnType<typeof fixture>)=>{f.role.companyId='other';},(f:ReturnType<typeof fixture>)=>{f.context.auth.roleCodes=[];},
  (f:ReturnType<typeof fixture>)=>{f.instance.workflow.isActive=false;},(f:ReturnType<typeof fixture>)=>{f.instance.currentStepNo=2;}]){
  const f=fixture();alter(f);await assert.rejects(assertXpApprovalEntry(f.context,f.access,source,'APPROVE'),{name:'ForbiddenException'});
 }
});
