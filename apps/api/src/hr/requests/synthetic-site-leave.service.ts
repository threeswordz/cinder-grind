import {assertHrCaptureReadback} from './hr-capture-readback';
import {decodePayrollEvidence} from '../hr-payroll-canonical-input';
import {resolveActualCapture} from './hr-actual-capture-receipt';
import { runHrRequestTransaction } from './hr-request-transaction';
import { matchesCommittedHrRequest, resolveHrRequestReplay } from './hr-request-replay';
import {ConflictException,NotFoundException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import type {AuthenticatedUserContext} from '../../auth/auth.types';
import {PrismaService} from '../../prisma/prisma.service';
import {ApprovalService} from '../../approval/approval.service';
import {AuditService} from '../../audit/audit.service';
import * as input from '../hr-input';
import {prepareCanonicalActualOvertime} from './canonical-actual-overtime-link';
import {reviewLeaveYear} from './leave-entitlement';
import {requestRoute,type WorkerKind,type RequestKind,type HrActor} from './request-contract';

type Tx=Prisma.TransactionClient;
const entityType='HR_WORK_REQUEST_REVISION';
const deny=()=>new NotFoundException({code:'HR_REQUEST_NOT_FOUND'});
const conflict=()=>new ConflictException({code:'HR_REQUEST_CONFLICT'});
type Binding=Readonly<{kind:HrActor;userId:string;roleId:string}>;
type Scope=Readonly<{companyId:string;projectId:string|null;employeeId:string;workflowCode:string;kind:RequestKind;worker:WorkerKind;maker:Binding;checkers:readonly Binding[];allowActualOvertimeEvidence?:true}>;
/** Confirmed leave and requested-OT routes only. Internal disposable composition, no runtime
 * registration, real role grants, approval configuration or entitlement rules. */
export class SyntheticSiteLeaveService {
 constructor(private readonly db:PrismaService,private readonly approvals:ApprovalService,private readonly audit:AuditService,private readonly scope:Scope){}
 private transaction<T>(fn:(tx:Tx)=>Promise<T>){
  return runHrRequestTransaction(()=>this.db.$transaction(fn,{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}),
   error=>error instanceof Prisma.PrismaClientKnownRequestError?{code:error.code,sqlState:String(error.meta?.code??'')}:null,
   ()=>{throw conflict();});
 }
 private assertRoute(){
  const s=this.scope,route=requestRoute(s.kind,s.worker);
  if(route.maker!==s.maker.kind||route.checkers.length!==s.checkers.length||route.checkers.some((r,i)=>r!==s.checkers[i]?.kind)||
    new Set([s.maker.userId,...s.checkers.map(c=>c.userId)]).size!==s.checkers.length+1||
    (s.worker==='OFFICE')!==(s.projectId===null))throw deny();
 }
 private async actor(tx:Tx,supplied:AuthenticatedUserContext,binding:Binding,maker:boolean){
  const s=this.scope,kind=binding.kind,expected=binding.userId;
  this.assertRoute();
  if(process.env.NODE_ENV!=='test'||supplied.companyId!==s.companyId||supplied.userId!==expected)throw deny();
  const session=await tx.userSession.findFirst({where:{id:supplied.sessionId,userId:expected,revokedAt:null,expiresAt:{gt:new Date()}}});
  const user=await tx.user.findFirst({where:{id:expected,companyId:s.companyId,isActive:true,company:{isActive:true}},
    include:{employee:true,userRoles:{include:{role:{include:{rolePermissions:{include:{permission:true}}}}}}}});
  if(!session||!user)throw deny();
  const roles=user.userRoles.filter(r=>r.companyId===user.companyId&&r.role.companyId===user.companyId&&r.role.isActive).map(r=>r.role);
  const permissions=[...new Set(roles.flatMap(r=>r.rolePermissions.map(p=>p.permission.permissionCode)))];
  if(!roles.some(r=>r.id===binding.roleId)||!permissions.includes(maker?'hr.request.synthetic.make':'hr.request.synthetic.review'))throw deny();
  if(kind==='HR'){
   if(!permissions.includes('hr.employment.view')||!await tx.hrCompanyAccess.count({where:{companyId:s.companyId,userId:expected,category:'employment',isActive:true}}))throw deny();
  }
  if(kind==='SELF'&&(!user.employee?.isActive||user.employee.id!==s.employeeId||user.employee.companyId!==s.companyId))throw deny();
  if(kind==='STORE'||kind==='FOREMAN'||kind==='PM'||kind==='SELF'&&s.projectId!==null){
   const today=new Date(new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())+'T00:00:00.000Z');
   if(s.projectId===null||!Number.isFinite(today.getTime())||!user.employee?.isActive||user.employee.companyId!==s.companyId||
    !await tx.projectMember.count({where:{projectId:s.projectId,employeeId:user.employee.id,isActive:true,AND:[{OR:[{startDate:null},{startDate:{lte:today}}]},{OR:[{endDate:null},{endDate:{gte:today}}]}]}}))throw deny();
  }
  if(s.projectId!==null&&!await tx.project.count({where:{id:s.projectId,companyId:s.companyId,isActive:true}}))throw deny();
  return {...supplied,email:user.email,displayName:user.displayName,csrfTokenHash:session.csrfTokenHash,roleCodes:roles.map(r=>r.roleCode),permissions};
 }
 private async workflow(tx:Tx){
  const s=this.scope;this.assertRoute();
  const w=await tx.approvalWorkflow.findFirst({where:{companyId:s.companyId,workflowCode:s.workflowCode,entityType,isActive:true},
    include:{steps:{orderBy:{stepNo:'asc'},include:{stepRoles:{include:{role:true}}}}}});
  const expected=s.checkers.map(c=>c.roleId);
  if(!w||w.steps.length!==expected.length||
    w.steps.some((step,i)=>step.stepNo!==i+1||step.requiredApprovals!==1||step.stepRoles.length!==1||
     step.stepRoles[0]?.roleId!==expected[i]||!step.stepRoles[0]?.role.isActive||step.stepRoles[0]?.role.companyId!==s.companyId))throw deny();
  return w;
 }
 /** One explicitly server-bound synthetic scope. No client-supplied actor, workflow or employee binding. */
 async list(supplied:AuthenticatedUserContext,raw:unknown){
  const q=input.object(raw,['after','requestId','beforeVersion']);
  const after=q.after===undefined?undefined:input.uuid(q.after);
  const requestId=q.requestId===undefined?undefined:input.uuid(q.requestId);
  if(q.beforeVersion!==undefined&&(typeof q.beforeVersion!=='string'||!/^\d+$/.test(q.beforeVersion)))input.invalid();
  const beforeVersion=q.beforeVersion===undefined?undefined:input.integer(Number(q.beforeVersion),1);
  if((requestId&&after)||(!requestId&&beforeVersion!==undefined))input.invalid();
  return this.transaction(async tx=>{
   const s=this.scope,maker=supplied.userId===s.maker.userId;
   const reviewerIndex=s.checkers.findIndex(c=>c.userId===supplied.userId);
   const binding=maker?s.maker:s.checkers[reviewerIndex];
   if(!binding)throw deny();
   const auth=await this.actor(tx,supplied,binding,maker),w=await this.workflow(tx);
   const employee=await tx.employee.findFirst({where:{id:s.employeeId,companyId:s.companyId},select:{employeeCode:true,employeeName:true}});
   if(!employee)throw deny();
   const scopeWhere={companyId:s.companyId,projectId:s.projectId,makerUserId:s.maker.userId,
     request:{employeeId:s.employeeId,kind:s.kind},approvalInstance:{approvalWorkflowId:w.id}};
   const visible:Prisma.HrWorkRequestRevisionWhereInput=maker?scopeWhere:{...scopeWhere,AND:[{OR:[
     {approvalInstance:{currentStepNo:reviewerIndex+1,approvalState:'SUBMITTED'}},
     {approvalInstance:{actions:{some:{actionByUserId:auth.userId}}}}
   ]}]};
   const rows=await tx.hrWorkRequestRevision.findMany({where:{...visible,
    ...(requestId?{requestId,...(beforeVersion===undefined?{}:{version:{lt:beforeVersion}})}:
      after?{id:{gt:after}}:{})},
    orderBy:requestId?{version:'desc'}:{id:'asc'},take:51,
    select:{id:true,requestId:true,version:true,operation:true,resubmittedFromRevisionId:true,leaveType:true,reason:true,
      request:{select:{currentVersion:true}},days:{orderBy:{workDate:'asc'},select:{workDate:true,leavePortion:true,requestedOvertimeMinutes:true}},
      approvalInstance:{select:{approvalState:true,currentStepNo:true,actions:{orderBy:[{actionAt:'asc'},{id:'asc'}],
       select:{action:true,actionAt:true,approvalStepId:true,comment:true}}}}}});
   // The current attempt and effective approved facts are different concepts.
   // Resolve the last approved revision independently of page boundaries, only
   // for the authorized maker and current rejected/approved attempt.
   const items=await Promise.all(rows.slice(0,50).map(async row=>{
    const current=row.version===row.request.currentVersion,state=row.approvalInstance.approvalState;
    const approved=maker&&current&&state==='APPROVED'?row:
      maker&&current&&state==='REJECTED'?await tx.hrWorkRequestRevision.findFirst({
       where:{...scopeWhere,requestId:row.requestId,version:{lt:row.version},
        approvalInstance:{approvalWorkflowId:w.id,approvalState:'APPROVED'}},
       orderBy:{version:'desc'},select:{id:true,version:true,operation:true,leaveType:true,
        days:{orderBy:{workDate:'asc'},select:{workDate:true,leavePortion:true,requestedOvertimeMinutes:true}}}}):null;
    const effectiveApproved=approved&&approved.operation!=='CANCELLATION'?{
      revisionId:approved.id,version:approved.version,leaveType:approved.leaveType,
      days:approved.days.map(d=>({...d,workDate:d.workDate.toISOString().slice(0,10),actualOvertimeMinutes:null}))}:null;
    // Evidence is a separate read-only projection, never payable actual time.
    // The existing row-visibility, live actor and workflow checks precede it.
    const actualEvidence=s.allowActualOvertimeEvidence===true&&s.kind==='OVERTIME'&&s.projectId!==null&&s.maker.kind==='PM'
     ?await Promise.all(row.days.map(async d=>{
      const workDate=d.workDate.toISOString().slice(0,10);
      const saved=await tx.hrActualOvertimeEvidence.findUnique({where:{revisionId_workDate:{revisionId:row.id,workDate:d.workDate}}});
      const eligible=current&&state==='APPROVED'&&row.operation!=='CANCELLATION';
      if(!saved)return {workDate,capturedMinutes:null,status:eligible?'NOT_CAPTURED' as const:'NOT_AVAILABLE' as const};
      try{assertHrCaptureReadback(saved,{companyId:s.companyId,revisionId:row.id,actorUserId:s.maker.userId,workDate:d.workDate,requestedMinutes:d.requestedOvertimeMinutes},decodePayrollEvidence);}
      catch{throw conflict();}
      if(!eligible)return {workDate,capturedMinutes:saved.actualMinutes,status:'HISTORICAL_REQUEST' as const};
      // Recompute validity using canonical source pins in this same snapshot.
      // Do not disclose source IDs, intervals, actor IDs or private reasons.
      let valid=false;
      if(Array.isArray(saved.selectedIntervals)){
       const selections=saved.selectedIntervals.flatMap(v=>{
        if(!v||typeof v!=='object'||Array.isArray(v)||typeof v.lineId!=='string'||typeof v.startMinute!=='number'||typeof v.endMinute!=='number')return [];
        return [{lineId:v.lineId,startMinute:v.startMinute,endMinute:v.endMinute}];
       });
       if(selections.length===saved.selectedIntervals.length){
        try{
         const facts=await prepareCanonicalActualOvertime(tx,{companyId:s.companyId,projectId:s.projectId,employeeId:s.employeeId},row.id,workDate,selections,saved.excessReason);
         valid=facts.actualMinutes===saved.actualMinutes&&facts.requestedMinutes===saved.requestedMinutes&&
          input.stable(facts.attendancePins)===input.stable(saved.attendancePins)&&input.stable(facts.evidence)===input.stable(saved.selectedIntervals);
        }catch(e){if(!(e instanceof Error&&['HR_OVERTIME_SOURCE_UNAVAILABLE','HR_OVERTIME_EVIDENCE_INVALID','HR_OVERTIME_EXCESS_REASON_REQUIRED'].includes(e.message)))throw e;}
       }
      }
      return {workDate,capturedMinutes:saved.actualMinutes,status:valid?'CURRENT_SOURCE' as const:'STALE_SOURCE' as const};
     })):undefined;
    return {revisionId:row.id,requestId:row.requestId,version:row.version,current,operation:row.operation,
     resubmittedFromRevisionId:row.resubmittedFromRevisionId,leaveType:row.leaveType,reason:row.reason,
     state,step:row.approvalInstance.currentStepNo,
     canReview:!maker&&current&&state==='SUBMITTED'&&row.approvalInstance.currentStepNo===reviewerIndex+1,
     canResubmit:maker&&current&&state==='RETURNED',
     canAmend:effectiveApproved!==null,effectiveApproved,...(actualEvidence===undefined?{}:{actualEvidence}),
     days:row.days.map(d=>({...d,workDate:d.workDate.toISOString().slice(0,10),actualOvertimeMinutes:null})),
     decisions:row.approvalInstance.actions.map(a=>({action:a.action,actionAt:a.actionAt.toISOString(),
       step:w.steps.find(st=>st.id===a.approvalStepId)?.stepNo??null,comment:a.comment}))};
   }));
   return {employeeId:s.employeeId,employeeCode:employee.employeeCode,employeeName:employee.employeeName,kind:s.kind,
    canMake:maker,items,nextCursor:!requestId&&rows.length>50?items[49]!.revisionId:null,
    nextBeforeVersion:requestId&&rows.length>50?items[49]!.version:null};
  });
 }
 /** Held leave-year review for the bound HR checker only: who else may see a balance is
  * undecided (requirements 22.3). Reads approved facts; approves, stores and pays nothing. */
 async leaveYear(supplied:AuthenticatedUserContext,raw:unknown){
  const q=input.object(raw,['year']);
  if(typeof q.year!=='string'||!/^2\d{3}$/.test(q.year))input.invalid();
  const year=Number(q.year);
  return this.transaction(async tx=>{
   const s=this.scope,binding=s.checkers.find(c=>c.kind==='HR'&&c.userId===supplied.userId);
   if(!binding||s.kind!=='LEAVE')throw deny();
   await this.actor(tx,supplied,binding,false);
   const employee=await tx.employee.findFirst({where:{id:s.employeeId,companyId:s.companyId},select:{employeeCode:true,employeeName:true}});
   if(!employee)throw deny();
   const employment=await tx.hrEmploymentRevision.findMany({where:{companyId:s.companyId,employment:{employeeId:s.employeeId}},
    orderBy:{version:'desc'},select:{startDate:true,endDate:true}});
   // The entitlement belongs to the employee, so count every request, not only this route's.
   const requests=await tx.hrWorkRequest.findMany({where:{companyId:s.companyId,employeeId:s.employeeId,kind:'LEAVE'},
    select:{currentVersion:true,revisions:{orderBy:{version:'desc'},select:{version:true,operation:true,leaveType:true,
     approvalInstance:{select:{approvalState:true}},days:{select:{workDate:true,leavePortion:true}}}}}});
   const iso=(d:Date)=>d.toISOString().slice(0,10);
   const approved=requests.flatMap(request=>{
    const effective=request.revisions.find(r=>r.approvalInstance.approvalState==='APPROVED');
    return !effective||effective.operation==='CANCELLATION'?[]:
     effective.days.map(d=>({workDate:iso(d.workDate),leaveType:effective.leaveType,portion:d.leavePortion}));
   });
   const pendingRequests=requests.filter(request=>request.revisions.some(r=>r.version===request.currentVersion&&r.approvalInstance.approvalState==='SUBMITTED')).length;
   const latest=employment[0];
   return {employeeId:s.employeeId,employeeCode:employee.employeeCode,employeeName:employee.employeeName,
    ...reviewLeaveYear({startDates:employment.map(r=>iso(r.startDate)),endDate:latest?.endDate?iso(latest.endDate):null,year,approved}),
    pendingRequests,approvedAdjustmentsIncluded:false as const,payrollEffect:false as const};
  });
 }
 /** Explicitly enabled disposable site-PM capture only. This is evidence, not
  * approval of payable OT. No office/allocated or replacement policy inferred. */
 async captureActualOvertime(supplied:AuthenticatedUserContext,revisionId:string,raw:unknown){
  const s=this.scope;
  if(s.allowActualOvertimeEvidence!==true||s.kind!=='OVERTIME'||s.maker.kind!=='PM'||s.projectId===null)throw deny();
  revisionId=input.uuid(revisionId);
  const v=input.object(raw,['evidenceId','workDate','selections','excessReason']);
  const evidenceId=input.uuid(v.evidenceId),workDate=input.day(v.workDate).toISOString().slice(0,10);
  if(!Array.isArray(v.selections)||v.selections.length>1440)input.invalid();
  const selections=v.selections.map(rawSelection=>{
   const item=input.object(rawSelection,['lineId','startMinute','endMinute']);
   return {lineId:input.uuid(item.lineId),startMinute:input.integer(item.startMinute),endMinute:input.integer(item.endMinute)};
  });
  const excessReason=v.excessReason==null?null:input.text(v.excessReason);
  return this.transaction(async tx=>{
   const auth=await this.actor(tx,supplied,s.maker,true),w=await this.workflow(tx);
   const request=await tx.hrWorkRequestRevision.findFirst({where:{id:revisionId,companyId:s.companyId,projectId:s.projectId,
    makerUserId:s.maker.userId,request:{employeeId:s.employeeId,kind:'OVERTIME'},approvalInstance:{approvalWorkflowId:w.id}},select:{id:true}});
   if(!request)throw deny();
   const facts=await prepareCanonicalActualOvertime(tx,{companyId:s.companyId,employeeId:s.employeeId,projectId:s.projectId},revisionId,workDate,selections,excessReason)
    .catch((e:unknown)=>{if(e instanceof Error&&['HR_OVERTIME_SOURCE_UNAVAILABLE','HR_OVERTIME_EVIDENCE_INVALID','HR_OVERTIME_EXCESS_REASON_REQUIRED'].includes(e.message))throw conflict();throw e;});
   const data={id:evidenceId,companyId:s.companyId,revisionId,workDate:input.day(workDate),actorUserId:auth.userId,
    requestedMinutes:facts.requestedMinutes,actualMinutes:facts.actualMinutes,excessReason:facts.excessReason,
    attendancePins:facts.attendancePins,selectedIntervals:facts.evidence};
   // Resolve only the already-authorized request/day slot, never read another
   // Company's evidence by a caller-supplied ID. A global ID collision on
   // create is handled by the existing bounded rollback/conflict path.
   const old=await tx.hrActualOvertimeEvidence.findFirst({where:{companyId:s.companyId,revisionId,workDate:data.workDate}});
   const receipt={evidenceId,revisionId,workDate,requestedMinutes:data.requestedMinutes,actualMinutes:data.actualMinutes,
    excessReason:data.excessReason,attendancePins:data.attendancePins,selectedIntervals:data.selectedIntervals,status:'EVIDENCE_ONLY' as const};
   const resolution=resolveActualCapture(old,data);
   if(resolution==='CONFLICT')throw conflict();
   if(resolution==='EXACT_REPLAY')return receipt;
   await tx.hrActualOvertimeEvidence.create({data});
   await this.audit.record({auth,entityType:'HR_ACTUAL_OVERTIME_EVIDENCE',entityId:evidenceId,action:'CAPTURE_EVIDENCE',
    newValues:{revisionId,workDate,requestedMinutes:data.requestedMinutes,actualMinutes:data.actualMinutes,attendancePins:data.attendancePins}},tx);
   return receipt;
  }).catch((error:unknown)=>{
   if(error instanceof Prisma.PrismaClientKnownRequestError&&['P2034','P2002'].includes(error.code))throw conflict();
   throw error;
  });
 }
 async submit(supplied:AuthenticatedUserContext,raw:unknown){
  const v=input.object(raw,['requestId','revisionId','expectedVersion','employeeId','leaveType','reason','operation','days']);
  const requestId=input.uuid(v.requestId),revisionId=input.uuid(v.revisionId),employeeId=input.uuid(v.employeeId),expectedVersion=input.integer(v.expectedVersion);
  const command=input.choice(v.operation,['REQUEST','CORRECTION','CANCELLATION','RESUBMISSION'] as const),leaveType=this.scope.kind==='LEAVE'?input.text(v.leaveType,50):null,reason=input.text(v.reason);
  if(this.scope.kind==='OVERTIME'&&v.leaveType!==undefined&&v.leaveType!==null)input.invalid();
  if(!Array.isArray(v.days)||v.days.length<1||v.days.length>366)input.invalid();
  const days=v.days.map(rawDay=>{
   if(this.scope.kind==='LEAVE'){const d=input.object(rawDay,['workDate','leavePortion']);return {workDate:input.day(d.workDate),leavePortion:input.choice(d.leavePortion,['FULL_DAY','HALF_AM','HALF_PM'] as const),requestedOvertimeMinutes:null};}
   const d=input.object(rawDay,['workDate','requestedOvertimeMinutes']);const minutes=input.integer(d.requestedOvertimeMinutes,1);if(minutes>1440)input.invalid();
   return {workDate:input.day(d.workDate),leavePortion:null,requestedOvertimeMinutes:minutes};
  }).sort((a,b)=>a.workDate.getTime()-b.workDate.getTime());
  if(new Set(days.map(d=>d.workDate.getTime())).size!==days.length||((expectedVersion===0)!==(command==='REQUEST')))input.invalid();
  return this.transaction(async tx=>{
   const s=this.scope,auth=await this.actor(tx,supplied,s.maker,true),w=await this.workflow(tx);
   if(employeeId!==s.employeeId)throw deny();
   const predecessor=expectedVersion===0?null:await tx.hrWorkRequestRevision.findFirst({
    where:{requestId,version:expectedVersion,companyId:s.companyId},include:{approvalInstance:true}});
   if(command==='RESUBMISSION'&&(!predecessor||predecessor.approvalInstance.approvalState!=='RETURNED'||
      predecessor.projectId!==s.projectId||predecessor.makerUserId!==auth.userId))throw conflict();
   const operation=command==='RESUBMISSION'?predecessor!.operation:command;
   const resubmittedFromRevisionId=command==='RESUBMISSION'?predecessor!.id:null;
   // Exact immutable revision ID doubles as the idempotency key.
   const existing=await tx.hrWorkRequestRevision.findFirst({where:{id:revisionId,companyId:s.companyId},include:{request:true,days:{orderBy:{workDate:'asc'}},approvalInstance:true}});
   return resolveHrRequestReplay(existing,row=>matchesCommittedHrRequest({
      requestId:row.requestId,employeeId:row.request.employeeId,kind:row.request.kind,projectId:row.projectId,
      makerUserId:row.makerUserId,version:row.version,operation:row.operation,resubmittedFromRevisionId:row.resubmittedFromRevisionId,
      leaveType:row.leaveType,reason:row.reason,workflowId:row.approvalInstance.approvalWorkflowId,days:row.days,
    },{requestId,employeeId,kind:s.kind,projectId:s.projectId,makerUserId:auth.userId,version:expectedVersion+1,
      operation,resubmittedFromRevisionId,leaveType,reason,workflowId:w.id,days}),
    row=>({requestId,revisionId,version:row.version,approvalInstanceId:row.approvalInstanceId}),
    ()=>{throw conflict();},async()=>{
   const employee=await tx.employee.findFirst({where:{id:employeeId,companyId:s.companyId},select:{projectMembers:{where:s.projectId===null?{id:{in:[]}}:{projectId:s.projectId,isActive:true},select:{startDate:true,endDate:true}},hrEmployment:{include:{revisions:{orderBy:{version:'desc'},take:1}}}}});
   if(!employee)throw deny();
   const employment=employee.hrEmployment,rev=employment?.revisions[0];
   if(!rev||rev.version!==employment?.currentVersion||rev.siteKind!==(s.projectId===null?'OFFICE':'SITE')||
      days.some(d=>d.workDate<rev.startDate||(rev.endDate!==null&&d.workDate>rev.endDate)||s.projectId!==null&&!employee.projectMembers.some(m=>(!m.startDate||m.startDate<=d.workDate)&&(!m.endDate||m.endDate>=d.workDate))))throw deny();
   const parent=await tx.hrWorkRequest.findFirst({where:{id:requestId,companyId:s.companyId}});
   if((parent?.currentVersion??0)!==expectedVersion||parent&&(parent.kind!==s.kind||parent.employeeId!==employeeId))throw conflict();
   let employmentRevisionId=rev.id;
   if(parent){
    const last=await tx.hrWorkRequestRevision.findUniqueOrThrow({where:{requestId_version:{requestId,version:expectedVersion}}});
    if(last.projectId!==s.projectId||last.makerUserId!==auth.userId)throw deny();
    if(predecessor?.approvalInstance.approvalState==='RETURNED'&&command!=='RESUBMISSION')throw conflict();
    if(operation==='CANCELLATION'){
     const effective=await tx.hrWorkRequestRevision.findFirst({where:{requestId,approvalInstance:{approvalState:'APPROVED'}},orderBy:{version:'desc'}});
     if(!effective||effective.operation==='CANCELLATION')throw conflict();
     employmentRevisionId=effective.employmentRevisionId;
    }
   }else await tx.hrWorkRequest.create({data:{id:requestId,companyId:s.companyId,employeeId,kind:s.kind}});
   const approval=await this.approvals.start({companyId:s.companyId,workflowCode:s.workflowCode,entityType,entityId:revisionId},tx);
   await tx.hrWorkRequestRevision.create({data:{id:revisionId,companyId:s.companyId,requestId,version:expectedVersion+1,operation,resubmittedFromRevisionId,employmentRevisionId,projectId:s.projectId,makerUserId:auth.userId,approvalInstanceId:approval.id,leaveType,reason}});
   await tx.hrWorkRequestDay.createMany({data:days.map(d=>({...d,companyId:s.companyId,revisionId}))});
   await tx.hrWorkRequest.update({where:{id:requestId},data:{currentVersion:expectedVersion+1}});
   await this.audit.record({auth,entityType,entityId:revisionId,action:command,newValues:{requestId,version:expectedVersion+1,approvalInstanceId:approval.id,resubmittedFromRevisionId}},tx);
   return {requestId,revisionId,version:expectedVersion+1,approvalInstanceId:approval.id};
   });
  });
 }
 async decide(supplied:AuthenticatedUserContext,revisionId:string,raw:unknown){
  input.uuid(revisionId);const v=input.object(raw,['expectedVersion','expectedStep','action','reason']);
  const version=input.integer(v.expectedVersion,1),step=input.integer(v.expectedStep,1),action=input.choice(v.action,['APPROVE','REJECT','RETURN'] as const);
  if(step>this.scope.checkers.length)input.invalid();
  const reason=v.reason===undefined?null:input.text(v.reason);if(action!=='APPROVE'&&!reason)input.invalid();
  return this.transaction(async tx=>{
   const s=this.scope,auth=await this.actor(tx,supplied,s.checkers[step-1]!,false),w=await this.workflow(tx);
   const row=await tx.hrWorkRequestRevision.findFirst({where:{id:revisionId,companyId:s.companyId,projectId:s.projectId,makerUserId:s.maker.userId},include:{request:true,approvalInstance:{include:{actions:true}}}});
   if(!row||row.request.employeeId!==s.employeeId||row.request.kind!==s.kind||row.version!==version||row.approvalInstance.approvalWorkflowId!==w.id)throw deny();
   const instance=row.approvalInstance,prior=instance.actions.find(a=>a.approvalStepId===w.steps[step-1]!.id&&a.actionByUserId===auth.userId);
   if(prior){
    if(prior.action!==action||prior.comment!==(reason??null))throw conflict();
    return {revisionId,approvalInstanceId:instance.id,recordedAction:action};
   }
   if(row.request.currentVersion!==version||instance.currentStepNo!==step||instance.approvalState!=='SUBMITTED'||instance.actions.some(a=>a.actionByUserId===auth.userId))throw conflict();
   if(action==='APPROVE')await this.approvals.approve(instance.id,auth,row.makerUserId,reason??undefined,undefined,tx);
   else if(action==='REJECT')await this.approvals.reject(instance.id,auth,row.makerUserId,reason??undefined,tx);
   else await this.approvals.returnHrRequest(instance.id,auth,row.makerUserId,reason!,tx);
   await this.audit.record({auth,entityType,entityId:revisionId,action,newValues:{approvalInstanceId:instance.id,step}},tx);
   return {revisionId,approvalInstanceId:instance.id,recordedAction:action};
  });
 }
}
