import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Prisma} from '@prisma/client';
import {PrismaService} from '../../prisma/prisma.service';
import {ApprovalService} from '../../approval/approval.service';
import {AuditService} from '../../audit/audit.service';
import {SyntheticSiteLeaveService} from './synthetic-site-leave.service';
import {hrFixture,hrFacts} from '../hr-test-fixture';
import {Module} from '@nestjs/common';
import {NestFactory,Reflector} from '@nestjs/core';
import {AuthGuard} from '../../auth/auth.guard';
import {CsrfGuard} from '../../auth/csrf.guard';
import {SessionService} from '../../auth/session.service';
import {PermissionGuard} from '../../authorization/permission.guard';
import {AuthorizationService} from '../../authorization/authorization.service';
import {securityHeadersMiddleware} from '../../common/security-headers';
import {ProblemDetailsFilter} from '../../common/problem-details.filter';
import {HR03_SYNTHETIC_SCOPES,Hr03SyntheticRequestController} from './hr03-synthetic-request.controller';

test('HR03 persisted raw request and correction evidence uses canonical approvals',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'erp-hr03-native-'));
  const original={keys:process.env.HR_PRIVATE_KEYS,active:process.env.HR_PRIVATE_ACTIVE_KEY_ID,storage:process.env.STORAGE_ROOT};
  process.env.HR_PRIVATE_KEYS=JSON.stringify({test1:randomBytes(32).toString('base64')});
  process.env.HR_PRIVATE_ACTIVE_KEY_ID='test1';process.env.STORAGE_ROOT=dir;
  const db=new PrismaService();await db.$connect();
  try{
    const f=await hrFixture(db),a=f.actors,companyId=f.company.id;
    await f.service.employment(a.hr.auth,companyId,f.legacy.id,{requestId:randomUUID(),expectedVersion:0,facts:hrFacts({projectId:f.project.id})});
    const employment=await db.hrEmployment.findUniqueOrThrow({where:{companyId_employeeId:{companyId,employeeId:f.legacy.id}},include:{revisions:true}});
    const employmentRevisionId=employment.revisions[0]!.id;
    const workflowCode='HR03_SYNTHETIC_'+f.suffix, entityType='HR_WORK_REQUEST_REVISION';
    await db.approvalWorkflow.create({data:{companyId,workflowCode,entityType,workflowName:'Synthetic site leave only',steps:{create:[
      {stepNo:1,stepName:'Foreman',stepRoles:{create:{roleId:a.foreman.role.id}}},
      {stepNo:2,stepName:'HR',stepRoles:{create:{roleId:a.hr.role.id}}},
    ]}}});
    const approval=new ApprovalService(db);
    const before=await Promise.all([db.payment.count(),db.directCostPosting.count(),db.dailySiteReportManpower.count()]);
    const requestId=randomUUID(),workDate=new Date('2026-11-20');
    type Operation='REQUEST'|'CORRECTION'|'CANCELLATION';
    async function append(version:number,operation:Operation,portion='FULL_DAY',overrides:Partial<Prisma.HrWorkRequestRevisionUncheckedCreateInput>={}){
      const id=randomUUID();
      return db.$transaction(async tx=>{
        if(version===1)await tx.hrWorkRequest.create({data:{id:requestId,companyId,employeeId:f.legacy.id,kind:'LEAVE'}});
        const instance=await approval.start({companyId,workflowCode,entityType,entityId:id},tx);
        const row=await tx.hrWorkRequestRevision.create({data:{id,companyId,requestId,version,operation,employmentRevisionId,projectId:f.project.id,makerUserId:a.store.user.id,approvalInstanceId:instance.id,leaveType:'SYNTHETIC_LEAVE',reason:'Synthetic request evidence',...overrides}});
        await tx.hrWorkRequestDay.create({data:{companyId,revisionId:row.id,workDate,leavePortion:portion}});
        await tx.hrWorkRequest.update({where:{id:requestId},data:{currentVersion:version}});
        return row;
      },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    }
    let first:Awaited<ReturnType<typeof append>>;
    await t.test('request and immutable days with actual ordered canonical approval decisions',async()=>{
      first=await append(1,'REQUEST');
      await assert.rejects(approval.approve(first.approvalInstanceId,a.hr.auth,a.store.user.id));
      await assert.rejects(approval.approve(first.approvalInstanceId,a.store.auth,a.store.user.id));
      await assert.rejects(append(2,'CORRECTION','HALF_AM'));
      await approval.approve(first.approvalInstanceId,a.foreman.auth,a.store.user.id);
      await approval.approve(first.approvalInstanceId,a.hr.auth,a.store.user.id);
      assert.equal((await db.approvalInstance.findUniqueOrThrow({where:{id:first.approvalInstanceId}})).approvalState,'APPROVED');
      await assert.rejects(db.hrWorkRequestRevision.update({where:{id:first.id},data:{reason:'overwrite'}}));
      await assert.rejects(db.hrWorkRequestDay.create({data:{companyId,revisionId:first.id,workDate:new Date('2026-11-21'),leavePortion:'FULL_DAY'}}));
      await assert.rejects(db.hrWorkRequest.update({where:{id:requestId},data:{currentVersion:9}}));
    });
    await t.test('wrong Company and employment pins fail, rejected correction preserves approved base',async()=>{
      await assert.rejects(append(2,'CORRECTION','HALF_AM',{projectId:f.foreignProject.id}));
      await assert.rejects(append(2,'CORRECTION','HALF_AM',{employmentRevisionId:randomUUID()}));
      const correction=await append(2,'CORRECTION','HALF_AM');
      await approval.reject(correction.approvalInstanceId,a.foreman.auth,a.store.user.id,'Synthetic rejection');
      assert.equal((await db.approvalInstance.findUniqueOrThrow({where:{id:first.approvalInstanceId}})).approvalState,'APPROVED');
      await assert.rejects(append(3,'CANCELLATION','HALF_AM'));
      const cancellation=await append(3,'CANCELLATION','FULL_DAY');
      await approval.approve(cancellation.approvalInstanceId,a.foreman.auth,a.store.user.id);
      await approval.approve(cancellation.approvalInstanceId,a.hr.auth,a.store.user.id);
      await assert.rejects(append(4,'CORRECTION','FULL_DAY'));
      assert.equal(await db.hrWorkRequestRevision.count({where:{requestId}}),3);
      assert.equal(await db.approvalAction.count({where:{approvalInstanceId:first.approvalInstanceId}}),2);
      assert.deepEqual(await Promise.all([db.payment.count(),db.directCostPosting.count(),db.dailySiteReportManpower.count()]),before);
    });
    await t.test('scoped site leave service uses live synthetic roles, exact replay and ordered decisions',async()=>{
      const make=await db.permission.upsert({where:{permissionCode:'hr.request.synthetic.make'},create:{permissionCode:'hr.request.synthetic.make',moduleCode:'hr'},update:{}});
      const review=await db.permission.upsert({where:{permissionCode:'hr.request.synthetic.review'},create:{permissionCode:'hr.request.synthetic.review',moduleCode:'hr'},update:{}});
      for(const [roleId,permissionId] of [[a.store.role.id,make.id],[a.foreman.role.id,review.id],[a.hr.role.id,review.id]])await db.rolePermission.create({data:{roleId:roleId!,permissionId:permissionId!}});
      const service=new SyntheticSiteLeaveService(db,approval,new AuditService(db),{companyId,projectId:f.project.id,workflowCode,
        employeeId:f.legacy.id,kind:'LEAVE',worker:'SITE_WORKER',maker:{kind:'STORE',userId:a.store.user.id,roleId:a.store.role.id},checkers:[{kind:'FOREMAN',userId:a.foreman.user.id,roleId:a.foreman.role.id},{kind:'HR',userId:a.hr.user.id,roleId:a.hr.role.id}]});
      const command={requestId:randomUUID(),revisionId:randomUUID(),expectedVersion:0,employeeId:f.legacy.id,operation:'REQUEST',leaveType:'SYNTHETIC',reason:'Synthetic service request',days:[{workDate:'2026-11-20',leavePortion:'FULL_DAY'}]};
      await assert.rejects(service.submit(a.foreman.auth,command));
      await assert.rejects(service.submit(a.store.auth,{...command,employeeId:randomUUID()}));
      const receipt=await service.submit(a.store.auth,command);
      assert.deepEqual(await service.submit(a.store.auth,command),receipt);
      await assert.rejects(service.submit(a.store.auth,{...command,reason:'Altered replay'}));
      const step1={expectedVersion:1,expectedStep:1,action:'APPROVE'};
      await assert.rejects(service.decide(a.hr.auth,receipt.revisionId,step1));
      await assert.rejects(service.decide(a.hr.auth,receipt.revisionId,{...step1,expectedStep:2}));
      const decision=await service.decide(a.foreman.auth,receipt.revisionId,step1);
      assert.deepEqual(await service.decide(a.foreman.auth,receipt.revisionId,step1),decision);
      await assert.rejects(service.decide(a.foreman.auth,receipt.revisionId,{...step1,action:'REJECT',reason:'Altered decision'}));
      await service.decide(a.hr.auth,receipt.revisionId,{...step1,expectedStep:2});
      assert.equal((await db.approvalInstance.findUniqueOrThrow({where:{id:receipt.approvalInstanceId}})).approvalState,'APPROVED');
      const correction={...command,revisionId:randomUUID(),expectedVersion:1,operation:'CORRECTION',reason:'Synthetic correction',days:[{workDate:'2026-11-20',leavePortion:'HALF_AM'}]};
      const corrected=await service.submit(a.store.auth,correction);
      await service.decide(a.foreman.auth,corrected.revisionId,{expectedVersion:2,expectedStep:1,action:'REJECT',reason:'Synthetic rejection'});
      const afterRejection=await service.list(a.store.auth,{requestId:command.requestId});
      const rejected=afterRejection.items[0]!;
      assert.equal(rejected.state,'REJECTED');assert.equal(rejected.canAmend,true);
      assert.equal(rejected.days[0]!.leavePortion,'HALF_AM');
      assert.equal(rejected.effectiveApproved?.revisionId,receipt.revisionId);
      assert.equal(rejected.effectiveApproved?.days[0]!.leavePortion,'FULL_DAY');
      assert.equal((await service.list(a.foreman.auth,{requestId:command.requestId})).items[0]!.effectiveApproved,null);
      assert.equal((await service.list(a.store.auth,{requestId:command.requestId,beforeVersion:'2'})).items[0]!.version,1);
      await assert.rejects(service.list(a.store.auth,{requestId:command.requestId,beforeVersion:'1e0'}));
      await assert.rejects(service.submit(a.store.auth,{...correction,revisionId:randomUUID(),expectedVersion:2,operation:'CANCELLATION'}));
      const cancel=await service.submit(a.store.auth,{...command,revisionId:randomUUID(),expectedVersion:2,operation:'CANCELLATION',reason:'Synthetic cancellation'});
      await service.decide(a.foreman.auth,cancel.revisionId,{...step1,expectedVersion:3});
      await service.decide(a.hr.auth,cancel.revisionId,{...step1,expectedVersion:3,expectedStep:2});
      const cancelledList=await service.list(a.store.auth,{requestId:command.requestId});
      assert.equal(cancelledList.items[0]!.operation,'CANCELLATION');
      assert.equal(cancelledList.items[0]!.canAmend,false);
      assert.equal(cancelledList.items[0]!.effectiveApproved,null);
      const rejectedInitial={...command,requestId:randomUUID(),revisionId:randomUUID()};
      const initial=await service.submit(a.store.auth,rejectedInitial);
      await service.decide(a.foreman.auth,initial.revisionId,{expectedVersion:1,expectedStep:1,action:'REJECT',reason:'Initial rejection'});
      const initialList=await service.list(a.store.auth,{requestId:rejectedInitial.requestId});
      assert.equal(initialList.items[0]!.canAmend,false);
      assert.equal(initialList.items[0]!.effectiveApproved,null);
      assert.equal(await db.hrWorkRequestRevision.count({where:{requestId:command.requestId}}),3);
      assert.equal(await db.approvalAction.count({where:{approvalInstanceId:receipt.approvalInstanceId}}),2);
      const returnedCmd={...command,requestId:randomUUID(),revisionId:randomUUID()};
      const returned=await service.submit(a.store.auth,returnedCmd);
      const returnDecision={expectedVersion:1,expectedStep:1,action:'RETURN',reason:'Correct the leave portion'};
      await assert.rejects(service.decide(a.foreman.auth,returned.revisionId,{...returnDecision,reason:undefined}));
      await assert.rejects(service.decide(a.hr.auth,returned.revisionId,returnDecision));
      const returnReceipt=await service.decide(a.foreman.auth,returned.revisionId,returnDecision);
      assert.deepEqual(await service.decide(a.foreman.auth,returned.revisionId,returnDecision),returnReceipt);
      assert.equal((await db.approvalInstance.findUniqueOrThrow({where:{id:returned.approvalInstanceId}})).approvalState,'RETURNED');
      await assert.rejects(service.decide(a.foreman.auth,returned.revisionId,step1));
      await assert.rejects(db.approvalAction.updateMany({where:{approvalInstanceId:returned.approvalInstanceId},data:{comment:'overwrite'}}));
      await assert.rejects(db.approvalInstance.update({where:{id:returned.approvalInstanceId},data:{approvalState:'SUBMITTED'}}));
      const resubmit={...returnedCmd,revisionId:randomUUID(),expectedVersion:1,operation:'RESUBMISSION',reason:'Corrected portion',days:[{workDate:'2026-11-20',leavePortion:'HALF_AM'}]};
      await assert.rejects(service.submit(a.store.auth,{...resubmit,operation:'CORRECTION'}));
      const resubmitted=await service.submit(a.store.auth,resubmit);
      assert.deepEqual(await service.submit(a.store.auth,resubmit),resubmitted);
      assert.notEqual(resubmitted.approvalInstanceId,returned.approvalInstanceId);
      const linked=await db.hrWorkRequestRevision.findUniqueOrThrow({where:{id:resubmitted.revisionId}});
      assert.equal(linked.operation,'REQUEST');
      assert.equal(linked.resubmittedFromRevisionId,returned.revisionId);
      await assert.rejects(service.decide(a.hr.auth,resubmitted.revisionId,{...step1,expectedVersion:2,expectedStep:2}));
      await service.decide(a.foreman.auth,resubmitted.revisionId,{...step1,expectedVersion:2});
      await service.decide(a.hr.auth,resubmitted.revisionId,{...step1,expectedVersion:2,expectedStep:2});
      assert.equal((await db.approvalInstance.findUniqueOrThrow({where:{id:resubmitted.approvalInstanceId}})).approvalState,'APPROVED');
      assert.equal((await db.approvalInstance.findUniqueOrThrow({where:{id:returned.approvalInstanceId}})).approvalState,'RETURNED');
      const makerList=await service.list(a.store.auth,{requestId:returnedCmd.requestId});
      assert.equal(makerList.canMake,true);
      assert.deepEqual(makerList.items.map(row=>row.state),['APPROVED','RETURNED']);
      assert.equal(makerList.items[0]!.resubmittedFromRevisionId,returned.revisionId);
      assert.equal(makerList.items[0]!.days[0]!.actualOvertimeMinutes,null);
      assert.deepEqual(Object.keys(makerList.items[0]!.days[0]!).sort(),['actualOvertimeMinutes','leavePortion','requestedOvertimeMinutes','workDate']);
      assert.equal((await service.list(a.hr.auth,{requestId:returnedCmd.requestId})).items.length,1);
      await assert.rejects(service.list(a.outsider.auth,{}));
      await assert.rejects(service.list(a.store.auth,{companyId:f.foreignProject.id}));
      // Free-text leave types from the steps above cannot be classified, so no balance is given.
      const heldYear=await service.leaveYear(a.hr.auth,{year:'2026'});
      assert.equal(heldYear.status,'HELD');assert.equal(heldYear.balances,null);
      assert.ok(heldYear.holds.includes('LEAVE_TYPE_UNCLASSIFIED'));
      for(const denied of [a.store,a.foreman,a.outsider])await assert.rejects(service.leaveYear(denied.auth,{year:'2026'}));
      await assert.rejects(service.leaveYear(a.hr.auth,{year:'2026',employeeId:f.legacy.id}));
      await assert.rejects(service.leaveYear(a.hr.auth,{year:'26'}));
      const leave=async(leaveType:string,workDate:string,leavePortion:string)=>{
        const cmd={...command,requestId:randomUUID(),revisionId:randomUUID(),leaveType,days:[{workDate,leavePortion}]};
        const saved=await service.submit(a.store.auth,cmd);
        const waiting=await service.leaveYear(a.hr.auth,{year:'2027'});
        await service.decide(a.foreman.auth,saved.revisionId,step1);
        await service.decide(a.hr.auth,saved.revisionId,{...step1,expectedStep:2});
        return {cmd,waiting};
      };
      const personal=(year:Awaited<ReturnType<typeof service.leaveYear>>)=>year.balances?.find(b=>b.kind==='PERSONAL');
      const annual=(year:Awaited<ReturnType<typeof service.leaveYear>>)=>year.balances?.find(b=>b.kind==='ANNUAL');
      const first=await leave('PERSONAL','2027-03-01','HALF_AM');
      assert.equal(first.waiting.pendingRequests,1);assert.equal(personal(first.waiting)?.usedHalfDays,0);
      await leave('ANNUAL','2027-11-01','FULL_DAY');
      const year2027=await service.leaveYear(a.hr.auth,{year:'2027'});
      // Recorded start 1 October 2026: annual leave opens 1 October 2027 with three counted months.
      assert.equal(year2027.pendingRequests,0);assert.equal(year2027.payrollEffect,false);
      assert.deepEqual([personal(year2027)?.halfDays,personal(year2027)?.remainingHalfDays],[6,5]);
      assert.deepEqual([annual(year2027)?.eligibleFrom,annual(year2027)?.halfDays,annual(year2027)?.remainingHalfDays],['2027-10-01',3,1]);
      const undo={...first.cmd,revisionId:randomUUID(),expectedVersion:1,operation:'CANCELLATION',reason:'Synthetic leave cancelled'};
      const undone=await service.submit(a.store.auth,undo);
      assert.equal(personal(await service.leaveYear(a.hr.auth,{year:'2027'}))?.usedHalfDays,1);
      await service.decide(a.foreman.auth,undone.revisionId,{...step1,expectedVersion:2});
      await service.decide(a.hr.auth,undone.revisionId,{...step1,expectedVersion:2,expectedStep:2});
      assert.equal(personal(await service.leaveYear(a.hr.auth,{year:'2027'}))?.usedHalfDays,0);
      console.log('HR03_LEAVE_YEAR_REVIEW_NATIVE_PASS');
      const pending=await service.submit(a.store.auth,{...command,requestId:randomUUID(),revisionId:randomUUID()});
      assert.equal((await service.list(a.hr.auth,{requestId:pending.requestId})).items.length,0);
      assert.equal((await service.list(a.foreman.auth,{requestId:pending.requestId})).items[0]!.canReview,true);
      // Disposable HTTP composition only: exercise actual cookie sessions and CSRF without production registration.
      const scopeId=randomUUID();
      @Module({controllers:[Hr03SyntheticRequestController],providers:[
        {provide:HR03_SYNTHETIC_SCOPES,useValue:new Map([[scopeId,service]])},
        {provide:SessionService,useValue:f.sessions},AuthGuard,CsrfGuard,PermissionGuard,AuthorizationService,Reflector]})
      class SyntheticRequestHttpModule {}
      const app=await NestFactory.create(SyntheticRequestHttpModule,{logger:false});
      try {
        app.setGlobalPrefix('api/v1');app.use(securityHeadersMiddleware(false));app.useGlobalFilters(new ProblemDetailsFilter());
        await app.listen(0,'127.0.0.1');
        const base=await app.getUrl()+'/api/v1/hr/request-scopes/';
        const call=async(actor:typeof a.store|undefined,route:string,status:number,body?:unknown,csrf=true)=>{
          const res=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{
            ...(actor?{Cookie:'erp_session='+actor.session.sessionToken}:{}),
            ...(actor&&csrf?{'x-csrf-token':actor.session.csrfToken}:{}),
            ...(body===undefined?{}:{'Content-Type':'application/json'})},
            ...(body===undefined?{}:{body:JSON.stringify(body)})});
          assert.equal(res.status,status,await res.clone().text());
          assert.equal(res.headers.get('cache-control'),'private, no-store');
          return await res.json() as {data?:unknown};
        };
        const root=scopeId+'/requests',httpCommand={...command,requestId:randomUUID(),revisionId:randomUUID()};
        await call(undefined,root,401);
        await call(a.outsider,root,404);
        await call(undefined,scopeId+'/leave-year?year=2027',401);
        await call(a.store,scopeId+'/leave-year?year=2027',403);
        await call(a.foreman,scopeId+'/leave-year?year=2027',404);
        assert.equal(JSON.stringify(await call(a.hr,scopeId+'/leave-year?year=2027',200)).includes('"payrollEffect":false'),true);
        await call(a.store,randomUUID()+'/requests',404);
        await call(a.store,root,403,httpCommand,false);
        await call(a.store,root,404,{...httpCommand,employeeId:randomUUID()});
        const submitted=await call(a.store,root,201,httpCommand);
        assert.deepEqual(await call(a.store,root,201,httpCommand),submitted);
        assert.equal((await service.list(a.hr.auth,{requestId:httpCommand.requestId})).items.length,0);
        const decisionRoute=scopeId+'/revisions/'+httpCommand.revisionId+'/decisions';
        await call(a.hr,decisionRoute,404,{expectedVersion:1,expectedStep:1,action:'APPROVE'});
        await call(a.foreman,decisionRoute,403,{expectedVersion:1,expectedStep:1,action:'APPROVE'},false);
        await call(a.foreman,decisionRoute,201,{expectedVersion:1,expectedStep:1,action:'RETURN',reason:'Correct dates'});
        const payload=await call(a.store,root+'?requestId='+httpCommand.requestId,200);
        assert.equal(JSON.stringify(payload).includes('RETURNED'),true);
        assert.equal(JSON.stringify(payload).includes('salary'),false);
        const resubmission={...httpCommand,revisionId:randomUUID(),expectedVersion:1,operation:'RESUBMISSION'};
        await call(a.store,root,201,resubmission);
        const newRoute=scopeId+'/revisions/'+resubmission.revisionId+'/decisions';
        await call(a.foreman,newRoute,201,{expectedVersion:2,expectedStep:1,action:'APPROVE'});
        await call(a.hr,newRoute,201,{expectedVersion:2,expectedStep:2,action:'APPROVE'});
        await db.rolePermission.deleteMany({where:{roleId:a.store.role.id,permissionId:make.id}});
        await call(a.store,root,404);
        await call(a.store,root,403,httpCommand);
      } finally {await app.close();}
      await db.rolePermission.deleteMany({where:{roleId:a.store.role.id,permissionId:make.id}});
      await assert.rejects(service.list(a.store.auth,{}));
      await assert.rejects(service.submit(a.store.auth,command));
      assert.deepEqual(await Promise.all([db.payment.count(),db.directCostPosting.count(),db.dailySiteReportManpower.count()]),before);
    });
    await t.test('confirmed foreman and office leave, site and office requested OT routes',async()=>{
      const make=await db.permission.findUniqueOrThrow({where:{permissionCode:'hr.request.synthetic.make'}});
      const review=await db.permission.findUniqueOrThrow({where:{permissionCode:'hr.request.synthetic.review'}});
      await db.rolePermission.createMany({data:[
        {roleId:a.foreman.role.id,permissionId:make.id},{roleId:a.pm.role.id,permissionId:make.id},
        {roleId:a.pm.role.id,permissionId:review.id},{roleId:a.ben.role.id,permissionId:review.id},
        {roleId:a.outsider.role.id,permissionId:make.id}
      ]});
      const office=await db.employee.create({data:{companyId,employeeCode:'OFFICE-'+f.suffix,employeeName:'Synthetic office worker'}});
      await db.user.update({where:{id:a.outsider.user.id},data:{employeeId:office.id}});
      await f.service.employment(a.hr.auth,companyId,office.id,{requestId:randomUUID(),expectedVersion:0,facts:hrFacts({siteKind:'OFFICE',payBasis:'MONTHLY'})});
      await f.service.employment(a.hr.auth,companyId,a.foreman.employee!.id,{requestId:randomUUID(),expectedVersion:0,facts:hrFacts({projectId:f.project.id})});
      const cases=[
        {kind:'LEAVE',worker:'FOREMAN',employeeId:a.foreman.employee!.id,projectId:f.project.id,maker:a.foreman,makerKind:'SELF',checkers:[a.pm,a.hr,a.ben],checkerKinds:['PM','HR','BEN']},
        {kind:'LEAVE',worker:'OFFICE',employeeId:office.id,projectId:null,maker:a.outsider,makerKind:'SELF',checkers:[a.hr,a.ben],checkerKinds:['HR','BEN']},
        {kind:'OVERTIME',worker:'SITE_WORKER',employeeId:f.legacy.id,projectId:f.project.id,maker:a.pm,makerKind:'PM',checkers:[a.hr,a.ben],checkerKinds:['HR','BEN']},
        {kind:'OVERTIME',worker:'OFFICE',employeeId:office.id,projectId:null,maker:a.outsider,makerKind:'SELF',checkers:[a.hr,a.ben],checkerKinds:['HR','BEN']},
      ] as const;
      for(const [i,c] of cases.entries()){
        const code=workflowCode+'_R'+i;
        await db.approvalWorkflow.create({data:{companyId,workflowCode:code,entityType,workflowName:'Synthetic route '+i,steps:{create:c.checkers.map((actor,j)=>({stepNo:j+1,stepName:c.checkerKinds[j]!,stepRoles:{create:{roleId:actor.role.id}}}))}}});
        const svc=new SyntheticSiteLeaveService(db,approval,new AuditService(db),{companyId,projectId:c.projectId,employeeId:c.employeeId,workflowCode:code,kind:c.kind,worker:c.worker,
          maker:{kind:c.makerKind,userId:c.maker.user.id,roleId:c.maker.role.id},
          checkers:c.checkers.map((actor,j)=>({kind:c.checkerKinds[j]!,userId:actor.user.id,roleId:actor.role.id}))});
        const cmd={requestId:randomUUID(),revisionId:randomUUID(),expectedVersion:0,employeeId:c.employeeId,operation:'REQUEST',reason:'Synthetic route',
          ...(c.kind==='LEAVE'?{leaveType:'SYNTHETIC',days:[{workDate:'2026-11-20',leavePortion:'FULL_DAY'}]}:{days:[{workDate:'2026-11-20',requestedOvertimeMinutes:90}]})};
        await assert.rejects(svc.submit(c.maker.auth,{...cmd,employeeId:randomUUID()}));
        const receipt=await svc.submit(c.maker.auth,cmd);
        await assert.rejects(svc.decide(c.checkers[1]!.auth,receipt.revisionId,{expectedVersion:1,expectedStep:2,action:'APPROVE'}));
        for(const [j,checker] of c.checkers.entries())await svc.decide(checker.auth,receipt.revisionId,{expectedVersion:1,expectedStep:j+1,action:'APPROVE'});
        assert.equal((await db.approvalInstance.findUniqueOrThrow({where:{id:receipt.approvalInstanceId}})).approvalState,'APPROVED');
        const day=await db.hrWorkRequestDay.findFirstOrThrow({where:{revisionId:receipt.revisionId}});
        assert.equal(day.requestedOvertimeMinutes,c.kind==='OVERTIME'?90:null);
        assert.equal(day.leavePortion,c.kind==='LEAVE'?'FULL_DAY':null);
      }
      assert.deepEqual(await Promise.all([db.payment.count(),db.directCostPosting.count(),db.dailySiteReportManpower.count()]),before);
    });
  }finally{
    await db.$disconnect();await rm(dir,{recursive:true,force:true});
    for(const [k,v] of [['HR_PRIVATE_KEYS',original.keys],['HR_PRIVATE_ACTIVE_KEY_ID',original.active],['STORAGE_ROOT',original.storage]] as const){
      if(v===undefined)delete process.env[k];else process.env[k]=v;
    }
  }
});
