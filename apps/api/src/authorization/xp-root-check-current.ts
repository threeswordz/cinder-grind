import { ForbiddenException } from '@nestjs/common';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { ProjectAccessService } from '../projects/project-access.service';
import { XpAuthorityReadTransaction } from './xp-authority-transaction';

const requiredPermissions=['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view'];
const checkerRole='PROCUREMENT_OFFICER';
function deny():never {throw new ForbiddenException({code:'XP_ROOT_CHECK_REQUIRED',detail:'Current verified receiving evidence is required.'});}
function canonical(ids:readonly string[]){return [...new Set(ids)].sort();}
function same(left:readonly string[],right:readonly string[]){
 const l=canonical(left),r=canonical(right);
 return l.length===r.length&&l.every((v,i)=>v===r[i]);
}
export type XpRootCheckPin=Readonly<{
 checkId:string;
 revisionId:string;
 projectIds:readonly string[];
 makerUserIds:readonly string[];
}>;

// Internal-only revalidation of a durable check. The future root adapter MUST
// derive every pin from the locked canonical root/check/child revision and
// complete evidence digest, not from HTTP input or an arbitrary check ID.
// No new check can be created through this function. Legacy receipts do not
// have root checks. Run under the SAME Company fence and tx as the release.
export async function assertXpRootCheckerCurrent(
 context:XpAuthorityReadTransaction, access:ProjectAccessService, pin:XpRootCheckPin,
):Promise<void>{
 const {tx,auth,epoch}=context;
 if(!pin.checkId||!pin.revisionId||!pin.projectIds.length||pin.projectIds.some(p=>!p)||
    !pin.makerUserIds.length||pin.makerUserIds.some(p=>!p))deny();
 const origin=await tx.xpReceivingCheckOrigin.findFirst({
   where:{checkId:pin.checkId,revisionId:pin.revisionId,companyId:auth.companyId},
   select:{checkerUserId:true,originSessionId:true,authorityEpoch:true,projectIds:true,roleCodes:true,
     permissionCodes:true,invalidation:{select:{checkId:true}},
     checker:{select:{id:true,companyId:true,isActive:true,email:true,displayName:true,company:{select:{isActive:true}},
       employee:{select:{id:true,companyId:true,isActive:true}},
       userRoles:{select:{companyId:true,role:{select:{companyId:true,isActive:true,roleCode:true,
         rolePermissions:{select:{permission:{select:{permissionCode:true}}}}}}}}}}
   },
 });
 if(!origin||origin.invalidation||origin.authorityEpoch<0n||origin.authorityEpoch>epoch||
    !origin.originSessionId||!same(origin.projectIds,pin.projectIds)||
    pin.makerUserIds.includes(origin.checkerUserId))deny();
 const user=origin.checker;
 if(user.id!==origin.checkerUserId||user.companyId!==auth.companyId||!user.isActive||!user.company.isActive||
    !user.employee?.isActive||user.employee.companyId!==auth.companyId||
    user.userRoles.some(r=>r.companyId!==auth.companyId||r.role.companyId!==auth.companyId))deny();
 const active=user.userRoles.map(r=>r.role).filter(r=>r.isActive);
 const roles=canonical(active.map(r=>r.roleCode).filter(r=>origin.roleCodes.includes(r)));
 const permissions=canonical(active.flatMap(r=>r.rolePermissions.map(p=>p.permission.permissionCode))
   .filter(p=>origin.permissionCodes.includes(p)));
 if(!roles.includes(checkerRole)||!requiredPermissions.every(p=>permissions.includes(p)))deny();

 // CHECK-01 Owner decision: ordinary logout/expiry/session cleanup does not
 // revoke completed independent evidence. Do NOT look up the old session.
 // Current checker identity, Employee, original capability intersection and
 // Project membership must still be valid; a security invalidation is permanent.
 const checker:AuthenticatedUserContext={sessionId:origin.originSessionId,userId:user.id,companyId:user.companyId,
   email:user.email,displayName:user.displayName,roleCodes:roles,permissions,csrfTokenHash:''};
 const scope=await access.scopeWhere(checker,tx);
 const projects=await tx.project.findMany({where:{AND:[scope,{companyId:auth.companyId,isActive:true,
   id:{in:canonical(pin.projectIds)}}]},select:{id:true}});
 if(!same(projects.map(p=>p.id),pin.projectIds))deny();
 // No checker context is returned or used to execute requester actions.
 // Caller also needs requester authorization, root/child evidence and version
 // checks, exact root FK and immutable binding before any release.
}
