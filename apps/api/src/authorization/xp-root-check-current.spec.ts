import assert from 'node:assert/strict';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { ProjectAccessService } from '../projects/project-access.service';
import { assertXpRootCheckerCurrent, XpRootCheckPin } from './xp-root-check-current';
const codes=['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view','projects.access_all'];
const pin:XpRootCheckPin={checkId:'check',revisionId:'revision',projectIds:['a','b'],makerUserIds:['maker']};
function fixture(){
 const role={companyId:'company',isActive:true,roleCode:'PROCUREMENT_OFFICER',
  rolePermissions:codes.map(permissionCode=>({permission:{permissionCode}}))};
 const user={id:'checker',companyId:'company',isActive:true,email:'x@example.invalid',displayName:'Checker',
  company:{isActive:true},employee:{id:'employee',companyId:'company',isActive:true},userRoles:[{companyId:'company',role}]};
 const origin={checkerUserId:'checker',originSessionId:'old-session',authorityEpoch:2n,projectIds:['b','a'],
 roleCodes:['PROCUREMENT_OFFICER'],permissionCodes:codes.filter(c=>c!=='projects.access_all'),
 invalidation:null as null|{checkId:string},checker:user};
 let visible=['a','b'];
 const tx={xpReceivingCheckOrigin:{findFirst:async({where}: {where:unknown})=>{
 assert.deepEqual(where,{checkId:'check',revisionId:'revision',companyId:'company'});return origin;}},
 project:{findMany:async()=>visible.map(id=>({id}))}} as unknown as Prisma.TransactionClient;
 const access={scopeWhere:async(auth:AuthenticatedUserContext,db:unknown)=>{
 assert.equal(auth.userId,'checker');assert.equal(db,tx);
 assert.ok(!auth.permissions.includes('projects.access_all'));return {companyId:'company'};
 }} as unknown as ProjectAccessService;
 const auth:AuthenticatedUserContext={sessionId:'request',userId:'approver',companyId:'company',email:'y@example.invalid',
 displayName:'Approver',roleCodes:[],permissions:[],csrfTokenHash:'synthetic'};
 return {origin,user,role,access,context:{tx,auth,epoch:3n},setVisible:(ids:string[])=>visible=ids};
}
test('durable checker survives ordinary session cleanup without gaining new permissions',async()=>{
 const f=fixture();await assertXpRootCheckerCurrent(f.context,f.access,pin);
});
test('invalidated, future epoch, changed scope, lost authority, inactive checker and maker conflict deny',async()=>{
 for(const change of [(f:ReturnType<typeof fixture>)=>{f.origin.invalidation={checkId:'check'};},
 (f:ReturnType<typeof fixture>)=>{f.origin.authorityEpoch=4n;},
 (f:ReturnType<typeof fixture>)=>{f.origin.projectIds=['a'];},
 (f:ReturnType<typeof fixture>)=>{f.role.isActive=false;},
 (f:ReturnType<typeof fixture>)=>{f.user.employee.isActive=false;},
 (f:ReturnType<typeof fixture>)=>{f.role.rolePermissions=f.role.rolePermissions.filter(p=>p.permission.permissionCode!=='inventory.receiving.check');},
 (f:ReturnType<typeof fixture>)=>{f.setVisible(['a']);}]){
 const f=fixture();change(f);await assert.rejects(assertXpRootCheckerCurrent(f.context,f.access,pin),{name:'ForbiddenException'});
 }
 const f=fixture();await assert.rejects(assertXpRootCheckerCurrent(f.context,f.access,{...pin,makerUserIds:['checker']}),{name:'ForbiddenException'});
});
