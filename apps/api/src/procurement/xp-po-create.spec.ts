import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {ForbiddenException} from '@nestjs/common';
import {createConsolidatedPo} from './xp-po-create';
const id=(n:string)=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const request={companyId:id('1'),userId:id('2'),sessionId:id('3'),roleCodes:['PROCUREMENT_OFFICER'],
 permissions:['procurement.po.create'],csrfTokenHash:'synthetic'};
const input={requestKey:id('4'),awardIds:[id('5'),id('6')]};
test('malformed and duplicate award commands deny before entering transaction',async()=>{
 const db={$transaction:async()=>{throw Error('UNEXPECTED_TRANSACTION');}};
 for(const command of [{...input,requestKey:'bad'},{...input,awardIds:[id('5'),id('5')]},{...input,awardIds:[]}]){
  await assert.rejects(createConsolidatedPo(db as never,request as never,{} as never,command),ForbiddenException);
 }
});
function fixture(exact=false){
 const originalProjects=[id('8'),id('9')];
 const visible=[...originalProjects];
 const digest=createHash('sha256').update(JSON.stringify(['XP_PO_CREATE_V1',request.companyId,request.userId,request.sessionId,[...input.awardIds].sort(),null])).digest('hex');
 const calls:string[]=[];
 const user={id:request.userId,companyId:request.companyId,isActive:true,email:'x@example.invalid',displayName:'Synthetic',
  company:{id:request.companyId,isActive:true},employee:{id:id('7'),companyId:request.companyId,isActive:true},
  userRoles:[{companyId:request.companyId,role:{companyId:request.companyId,isActive:true,roleCode:'PROCUREMENT_OFFICER',
    rolePermissions:[{permission:{permissionCode:'procurement.po.create'}}]}}]};
 const tx={$queryRaw:async(parts:TemplateStringsArray)=>{
   if(parts.join('').includes('xp_authority_epoch_shared')){calls.push('fence');return [{epoch:1n}];}
   if(parts.join('').includes('xp_session_effective_expiry'))return [{expiresAt:new Date(Date.now()+60000)}];
   calls.push('key');return [{acquired:true}];
  },userSession:{findUnique:async()=>{calls.push('session');return {revokedAt:null,expiresAt:new Date(Date.now()+60000),user};}},
  xpPoOperation:{findUnique:async()=>{calls.push('receipt');return {action:'CREATE_DRAFT',originSessionId:request.sessionId,bodyDigest:exact?digest:'wrong'};}},
  quotationAward:{findMany:async()=>{calls.push('original-awards');return input.awardIds.map((id,i)=>({id,rfq:{companyId:request.companyId,projectId:originalProjects[i]}}));}},
  project:{findMany:async()=>{calls.push('original-projects');return visible.map(id=>({id}));}},
  purchaseOrder:{findFirst:async()=>{throw Error('UNEXPECTED_ORDER_READ');}},
 };
 const db={$transaction:async(work:(client:typeof tx)=>Promise<unknown>)=>work(tx)};
 const access={scopeWhere:async()=>({companyId:request.companyId,id:{in:visible}})};
 return {calls,user,visible,run:()=>createConsolidatedPo(db as never,request as never,{access} as never,input)};
}
test('stale request capability denies before receipt lookup',async()=>{
 const f=fixture();f.user.userRoles[0]!.role.rolePermissions=[];
 await assert.rejects(f.run(),ForbiddenException);assert.deepEqual(f.calls,['fence','session']);
});
test('changed payload replay denied before any order disclosure or number allocation',async()=>{
 const f=fixture();await assert.rejects(f.run(),ForbiddenException);
 assert.deepEqual(f.calls,['fence','session','key','receipt']);
});

test('exact create replay denies loss of an originally selected Project before order lookup',async()=>{
 const f=fixture(true);f.visible.pop();await assert.rejects(f.run(),ForbiddenException);
 assert.deepEqual(f.calls,['fence','session','key','receipt','original-awards','original-projects']);
});
test('exact create replay revalidates all original awards before proceeding to family authorization',async()=>{
 const f=fixture(true);await assert.rejects(f.run(),/UNEXPECTED_ORDER_READ/);
 assert.deepEqual(f.calls,['fence','session','key','receipt','original-awards','original-projects']);
});
