import {ConflictException,NotFoundException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import type {AuthenticatedUserContext} from '../../auth/auth.types';
import {PrismaService} from '../../prisma/prisma.service';
import {ApprovalService} from '../../approval/approval.service';
import {AuditService} from '../../audit/audit.service';
import * as input from '../hr-input';
import {requestRoute} from './request-contract';

type Tx=Prisma.TransactionClient;
const entityType='HR_WORK_REQUEST_REVISION';
const deny=()=>new NotFoundException({code:'HR_REQUEST_NOT_FOUND'});
const conflict=()=>new ConflictException({code:'HR_REQUEST_CONFLICT'});
type Scope=Readonly<{companyId:string;projectId:string;workflowCode:string;storeUserId:string;foremanUserId:string;hrUserId:string;foremanRoleId:string;hrRoleId:string}>;
/** First confirmed route only. Internal disposable composition, no runtime
 * registration, real role grants, approval configuration or entitlement rules. */
export class SyntheticSiteLeaveService {
 constructor(private readonly db:PrismaService,private readonly approvals:ApprovalService,private readonly audit:AuditService,private readonly scope:Scope){}
 private transaction<T>(fn:(tx:Tx)=>Promise<T>){return this.db.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});}
 private async actor(tx:Tx,supplied:AuthenticatedUserContext,kind:'STORE'|'FOREMAN'|'HR'){
  const s=this.scope;
  const expected=kind==='STORE'?s.storeUserId:kind==='FOREMAN'?s.foremanUserId:s.hrUserId;
  if(process.env.NODE_ENV!=='test'||supplied.companyId!==s.companyId||supplied.userId!==expected||
    new Set([s.storeUserId,s.foremanUserId,s.hrUserId]).size!==3)throw deny();
  const session=await tx.userSession.findFirst({where:{id:supplied.sessionId,userId:expected,revokedAt:null,expiresAt:{gt:new Date()}}});
  const user=await tx.user.findFirst({where:{id:expected,companyId:s.companyId,isActive:true,company:{isActive:true}},
    include:{employee:true,userRoles:{include:{role:{include:{rolePermissions:{include:{permission:true}}}}}}}});
  if(!session||!user)throw deny();
  const roles=user.userRoles.filter(r=>r.companyId===user.companyId&&r.role.companyId===user.companyId&&r.role.isActive).map(r=>r.role);
  const permissions=[...new Set(roles.flatMap(r=>r.rolePermissions.map(p=>p.permission.permissionCode)))];
  if(!permissions.includes(kind==='STORE'?'hr.request.synthetic.make':'hr.request.synthetic.review'))throw deny();
  if(kind==='HR'){
   if(!roles.some(r=>r.id===s.hrRoleId)||!permissions.includes('hr.employment.view')||
    !await tx.hrCompanyAccess.count({where:{companyId:s.companyId,userId:expected,category:'employment',isActive:true}}))throw deny();
  }else{
   if(kind==='FOREMAN'&&!roles.some(r=>r.id===s.foremanRoleId))throw deny();
   const now=new Date(),today=new Date(new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(now)+'T00:00:00.000Z');
   if(!Number.isFinite(today.getTime())||!user.employee?.isActive||user.employee.companyId!==s.companyId||
    !await tx.projectMember.count({where:{projectId:s.projectId,employeeId:user.employee.id,isActive:true,AND:[{OR:[{startDate:null},{startDate:{lte:today}}]},{OR:[{endDate:null},{endDate:{gte:today}}]}]}}))throw deny();
  }
  if(!await tx.project.count({where:{id:s.projectId,companyId:s.companyId,isActive:true}}))throw deny();
  return {...supplied,email:user.email,displayName:user.displayName,csrfTokenHash:session.csrfTokenHash,roleCodes:roles.map(r=>r.roleCode),permissions};
 }
 private async workflow(tx:Tx){
  const s=this.scope,route=requestRoute('LEAVE','SITE_WORKER');
  const w=await tx.approvalWorkflow.findFirst({where:{companyId:s.companyId,workflowCode:s.workflowCode,entityType,isActive:true},
    include:{steps:{orderBy:{stepNo:'asc'},include:{stepRoles:{include:{role:true}}}}}});
  const expected=[s.foremanRoleId,s.hrRoleId];
  if(!w||route.maker!=='STORE'||route.checkers.join(',')!=='FOREMAN,HR'||w.steps.length!==2||
    w.steps.some((step,i)=>step.stepNo!==i+1||step.requiredApprovals!==1||step.stepRoles.length!==1||
     step.stepRoles[0]?.roleId!==expected[i]||!step.stepRoles[0]?.role.isActive||step.stepRoles[0]?.role.companyId!==s.companyId))throw deny();
  return w;
 }
 submit(supplied:AuthenticatedUserContext,raw:unknown){
  const v=input.object(raw,['requestId','revisionId','expectedVersion','employeeId','leaveType','reason','operation','days']);
  const requestId=input.uuid(v.requestId),revisionId=input.uuid(v.revisionId),employeeId=input.uuid(v.employeeId),expectedVersion=input.integer(v.expectedVersion);
  const operation=input.choice(v.operation,['REQUEST','CORRECTION','CANCELLATION'] as const),leaveType=input.text(v.leaveType,50),reason=input.text(v.reason);
  if(!Array.isArray(v.days)||v.days.length<1||v.days.length>366)input.invalid();
  const days=v.days.map(rawDay=>{const d=input.object(rawDay,['workDate','leavePortion']);return {workDate:input.day(d.workDate),leavePortion:input.choice(d.leavePortion,['FULL_DAY','HALF_AM','HALF_PM'] as const)};}).sort((a,b)=>a.workDate.getTime()-b.workDate.getTime());
  if(new Set(days.map(d=>d.workDate.getTime())).size!==days.length||((expectedVersion===0)!==(operation==='REQUEST')))input.invalid();
  return this.transaction(async tx=>{
   const auth=await this.actor(tx,supplied,'STORE'),s=this.scope,w=await this.workflow(tx);
   const employee=await tx.employee.findFirst({where:{id:employeeId,companyId:s.companyId},select:{projectMembers:{where:{projectId:s.projectId,isActive:true},select:{startDate:true,endDate:true}},hrEmployment:{include:{revisions:{orderBy:{version:'desc'},take:1}}}}});
   if(!employee)throw deny();
   const employment=employee.hrEmployment,rev=employment?.revisions[0];
   if(!rev||rev.version!==employment?.currentVersion||rev.siteKind!=='SITE'||
      days.some(d=>!employee.projectMembers.some(m=>(!m.startDate||m.startDate<=d.workDate)&&(!m.endDate||m.endDate>=d.workDate))))throw deny();
   // Exact immutable revision ID doubles as the idempotency key.
   const existing=await tx.hrWorkRequestRevision.findFirst({where:{id:revisionId,companyId:s.companyId},include:{request:true,days:{orderBy:{workDate:'asc'}},approvalInstance:true}});
   if(existing){
    if(existing.requestId!==requestId||existing.request.employeeId!==employeeId||existing.projectId!==s.projectId||existing.makerUserId!==auth.userId||
     existing.version!==expectedVersion+1||existing.operation!==operation||existing.leaveType!==leaveType||existing.reason!==reason||
     existing.approvalInstance.approvalWorkflowId!==w.id||existing.days.length!==days.length||
     existing.days.some((d,i)=>d.workDate.getTime()!==days[i]!.workDate.getTime()||d.leavePortion!==days[i]!.leavePortion))throw conflict();
    return {requestId,revisionId,version:existing.version,approvalInstanceId:existing.approvalInstanceId};
   }
   const parent=await tx.hrWorkRequest.findFirst({where:{id:requestId,companyId:s.companyId}});
   if((parent?.currentVersion??0)!==expectedVersion||parent&&(parent.kind!=='LEAVE'||parent.employeeId!==employeeId))throw conflict();
   let employmentRevisionId=rev.id;
   if(parent){
    const last=await tx.hrWorkRequestRevision.findUniqueOrThrow({where:{requestId_version:{requestId,version:expectedVersion}}});
    if(last.projectId!==s.projectId||last.makerUserId!==auth.userId)throw deny();
    if(operation==='CANCELLATION'){
     const effective=await tx.hrWorkRequestRevision.findFirst({where:{requestId,approvalInstance:{approvalState:'APPROVED'}},orderBy:{version:'desc'}});
     if(!effective||effective.operation==='CANCELLATION')throw conflict();
     employmentRevisionId=effective.employmentRevisionId;
    }
   }else await tx.hrWorkRequest.create({data:{id:requestId,companyId:s.companyId,employeeId,kind:'LEAVE'}});
   const approval=await this.approvals.start({companyId:s.companyId,workflowCode:s.workflowCode,entityType,entityId:revisionId},tx);
   await tx.hrWorkRequestRevision.create({data:{id:revisionId,companyId:s.companyId,requestId,version:expectedVersion+1,operation,employmentRevisionId,projectId:s.projectId,makerUserId:auth.userId,approvalInstanceId:approval.id,leaveType,reason}});
   await tx.hrWorkRequestDay.createMany({data:days.map(d=>({...d,companyId:s.companyId,revisionId}))});
   await tx.hrWorkRequest.update({where:{id:requestId},data:{currentVersion:expectedVersion+1}});
   await this.audit.record({auth,entityType,entityId:revisionId,action:operation,newValues:{requestId,version:expectedVersion+1,approvalInstanceId:approval.id}},tx);
   return {requestId,revisionId,version:expectedVersion+1,approvalInstanceId:approval.id};
  });
 }
 decide(supplied:AuthenticatedUserContext,revisionId:string,raw:unknown){
  input.uuid(revisionId);const v=input.object(raw,['expectedVersion','expectedStep','action','reason']);
  const version=input.integer(v.expectedVersion,1),step=input.integer(v.expectedStep,1),action=input.choice(v.action,['APPROVE','REJECT'] as const);
  if(step!==1&&step!==2)input.invalid();
  const reason=v.reason===undefined?null:input.text(v.reason);if(action==='REJECT'&&!reason)input.invalid();
  return this.transaction(async tx=>{
   const s=this.scope,auth=await this.actor(tx,supplied,step===1?'FOREMAN':'HR'),w=await this.workflow(tx);
   const row=await tx.hrWorkRequestRevision.findFirst({where:{id:revisionId,companyId:s.companyId,projectId:s.projectId,makerUserId:s.storeUserId},include:{request:true,approvalInstance:{include:{actions:true}}}});
   if(!row||row.version!==version||row.approvalInstance.approvalWorkflowId!==w.id)throw deny();
   const instance=row.approvalInstance,prior=instance.actions.find(a=>a.approvalStepId===w.steps[step-1]!.id&&a.actionByUserId===auth.userId);
   if(prior){
    if(prior.action!==action||prior.comment!==(reason??null))throw conflict();
    return {revisionId,approvalInstanceId:instance.id,recordedAction:action};
   }
   if(row.request.currentVersion!==version||instance.currentStepNo!==step||instance.approvalState!=='SUBMITTED'||instance.actions.some(a=>a.actionByUserId===auth.userId))throw conflict();
   if(action==='APPROVE')await this.approvals.approve(instance.id,auth,row.makerUserId,reason??undefined,undefined,tx);
   else await this.approvals.reject(instance.id,auth,row.makerUserId,reason??undefined,tx);
   await this.audit.record({auth,entityType,entityId:revisionId,action,newValues:{approvalInstanceId:instance.id,step}},tx);
   return {revisionId,approvalInstanceId:instance.id,recordedAction:action};
  });
 }
}
