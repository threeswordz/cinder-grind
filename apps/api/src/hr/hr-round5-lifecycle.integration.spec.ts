import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID,randomBytes} from 'node:crypto';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Module,type INestApplication} from '@nestjs/common';
import {NestFactory,Reflector} from '@nestjs/core';
import {PrismaService} from '../prisma/prisma.service';
import {AppModule} from '../app.module';
import {AuditService} from '../audit/audit.service';
import {ApprovalService} from '../approval/approval.service';
import {SessionService} from '../auth/session.service';
import {AuthGuard} from '../auth/auth.guard';
import {CsrfGuard} from '../auth/csrf.guard';
import {PermissionGuard} from '../authorization/permission.guard';
import {AuthorizationService} from '../authorization/authorization.service';
import {securityHeadersMiddleware} from '../common/security-headers';
import {ProblemDetailsFilter} from '../common/problem-details.filter';
import {requireHrRound3DisposableTarget} from './hr-round3-disposable-target';
import {hrFixture,hrFacts} from './hr-test-fixture';
import {readSyntheticPayrollOvertimeSource} from './hr-payroll-canonical-source';
import {readCurrentAttendanceEvidence} from './attendance-evidence';
import {SyntheticSiteLeaveService} from './requests/synthetic-site-leave.service';
import {HR03_SYNTHETIC_SCOPES,Hr03SyntheticRequestController} from './requests/hr03-synthetic-request.controller';

// Separate changed-path delta only; reuse the existing strict disposable DB
// admission guard and use a new erp_hr_r3_round5_* database. No prior suite replay.
test('HR Round 5 native existing linkage, private correction reason, concurrent requests and payroll source delta',{timeout:180000},async()=>{
  const database=requireHrRound3DisposableTarget(process.env);
  assert.match(database,/^erp_hr_r3_round5_/);
  const original={HR_PRIVATE_KEYS:process.env.HR_PRIVATE_KEYS,HR_PRIVATE_ACTIVE_KEY_ID:process.env.HR_PRIVATE_ACTIVE_KEY_ID,STORAGE_ROOT:process.env.STORAGE_ROOT};
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'erp-hr-r5-')));
  process.env.STORAGE_ROOT=root;
  process.env.HR_PRIVATE_KEYS=JSON.stringify({r5:randomBytes(32).toString('base64')});process.env.HR_PRIVATE_ACTIVE_KEY_ID='r5';
  const db=new PrismaService();let app:INestApplication|undefined,requests:INestApplication|undefined;
  try{
    await db.$connect();
    assert.deepEqual(await db.$queryRaw<{database:string;serverVersion:string}[]>`SELECT current_database() AS database,current_setting('server_version_num') AS "serverVersion"`,[{database,serverVersion:'170011'}]);
    assert.equal(await db.company.count(),0,'Fresh disposable Company master required');
    const f=await hrFixture(db),a=f.actors;
    type Actor=typeof a.hr;
    for(const permissionCode of ['hr.request.synthetic.make','hr.request.synthetic.review']){
      await db.permission.upsert({where:{permissionCode},update:{},create:{permissionCode,moduleCode:'hr'}});
    }
    const grant=async(actor:Actor,permissionCode:string)=>{
      const permission=await db.permission.findUniqueOrThrow({where:{permissionCode}});
      await db.rolePermission.create({data:{roleId:actor.role.id,permissionId:permission.id}});
    };
    for(const [actor,code] of [[a.hr,'hr.documents.view'],[a.hr,'hr.documents.manage'],[a.store,'hr.attendance.site.view'],[a.store,'hr.attendance.site.manage'],[a.hr,'hr.attendance.review'],
      [a.store,'hr.request.synthetic.make'],[a.pm,'hr.request.synthetic.make'],[a.foreman,'hr.request.synthetic.review'],
      [a.hr,'hr.request.synthetic.review'],[a.ben,'hr.request.synthetic.review']] as const)await grant(actor,code);
    await db.hrCompanyAccess.create({data:{companyId:f.company.id,userId:a.hr.user.id,category:'documents',reasonCode:'OWNER_APPROVED_SCOPE',updatedByUserId:a.admin.user.id}});
    const start=async(instance:INestApplication)=>{
      instance.setGlobalPrefix('api/v1');instance.use(securityHeadersMiddleware(false));instance.useGlobalFilters(new ProblemDetailsFilter());
      await instance.listen(0,'127.0.0.1');return await instance.getUrl()+'/api/v1';
    };
    app=await NestFactory.create(AppModule,{logger:false});const base=await start(app);
    const cookie=(actor:Actor)=>'erp_session='+actor.session.sessionToken;
    const send=async(baseUrl:string,actor:Actor,url:string,status:number,body?:unknown)=>{
      const res=await fetch(baseUrl+url,{method:body===undefined?'GET':'POST',headers:{Cookie:cookie(actor),'x-csrf-token':actor.session.csrfToken,
        ...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(15000)});
      assert.equal(res.status,status,'Unexpected Round5 HTTP status: '+url);return res;
    };
    const json=async(baseUrl:string,actor:Actor,url:string,status:number,body?:unknown)=>{
      const res=await send(baseUrl,actor,url,status,body);assert.equal(res.headers.get('cache-control'),'private, no-store');
      return await res.json() as {data:any};
    };
    const employeeRoot='/hr/companies/'+f.company.id+'/employees/'+f.legacy.id;
    const otherRoot='/hr/companies/'+f.other.id+'/employees';
    const existing=await db.employee.create({data:{companyId:f.other.id,employeeCode:'R5-EXISTING-'+f.suffix,employeeName:'Synthetic existing episode'}});
    const targetBefore=await db.employee.findUniqueOrThrow({where:{id:f.legacy.id}});
    const sourceBefore=await db.employee.findUniqueOrThrow({where:{id:existing.id}});
    const link={requestId:randomUUID(),source:{companyId:f.other.id,employeeId:existing.id,verificationReason:'Synthetic verified relationship'}};
    const route=employeeRoot+'/person-link';
    const statusBody={companyId:f.other.id,employeeId:existing.id};
    await send(base,a.nancy,route+'/status',403,statusBody);
    assert.deepEqual((await json(base,a.hr,route+'/status',201,statusBody)).data,{status:'NOT_LINKED'});
    await send(base,a.nancy,route,403,link);
    await send(base,a.hr,route,409,{...link,source:{...link.source,companyId:f.company.id,employeeId:f.legacy.id}});
    const linked=await json(base,a.hr,route,201,link);
    assert.deepEqual(linked.data,{id:f.legacy.id,version:1});
    assert.deepEqual(await json(base,a.hr,route,201,link),linked);
    assert.deepEqual((await json(base,a.hr,route+'/status',201,statusBody)).data,{status:'LINKED'});
    await send(base,a.hr,route,409,{...link,source:{...link.source,verificationReason:'Changed synthetic reason'}});
    const links=await db.hrPersonLink.findMany({where:{employeeId:{in:[f.legacy.id,existing.id]}}});
    assert.equal(links.length,2);assert.equal(new Set(links.map(row=>row.personId)).size,1);
    assert.deepEqual(await db.employee.findUniqueOrThrow({where:{id:f.legacy.id}}),targetBefore);
    assert.deepEqual(await db.employee.findUniqueOrThrow({where:{id:existing.id}}),sourceBefore);
    const linkAudit=await db.auditLog.findMany({where:{entityType:'HR',action:'PERSON_LINK_VERIFIED',entityId:{in:[f.legacy.id,existing.id]}}});
    assert.equal(linkAudit.length,2);assert.equal(JSON.stringify(linkAudit).includes(link.source.verificationReason),false);
    const pair=await db.employee.create({data:{companyId:f.company.id,employeeCode:'R5-PAIR-'+f.suffix,employeeName:'Synthetic separate episode'}});
    const pairSource=await db.employee.create({data:{companyId:f.other.id,employeeCode:'R5-SOURCE-'+f.suffix,employeeName:'Synthetic separate source'}});
    await json(base,a.hr,'/hr/companies/'+f.company.id+'/employees/'+pair.id+'/person-link',201,{requestId:randomUUID(),source:{companyId:f.other.id,employeeId:pairSource.id,verificationReason:'Synthetic separate verified group'}});
    await send(base,a.hr,route,409,{requestId:randomUUID(),source:{companyId:f.other.id,employeeId:pairSource.id,verificationReason:'Do not merge identity groups'}});
    assert.deepEqual((await json(base,a.hr,route+'/status',201,{companyId:f.other.id,employeeId:pairSource.id})).data,{status:'SEPARATE_GROUPS'});
    const allLinks=await db.hrPersonLink.findMany({where:{employeeId:{in:[f.legacy.id,existing.id,pair.id,pairSource.id]}}});
    assert.equal(allLinks.length,4);assert.equal(new Set(allLinks.map(row=>row.personId)).size,2);
    const grantRow=await db.hrCompanyAccess.findUniqueOrThrow({where:{companyId_userId_category:{companyId:f.other.id,userId:a.hr.user.id,category:'identity'}}});
    await json(base,a.otherAdmin,'/hr/companies/'+f.other.id+'/access',201,{requestId:randomUUID(),userId:a.hr.user.id,category:'identity',isActive:false,expectedVersion:grantRow.version,reasonCode:'ACCESS_REVOKED'});
    await send(base,a.hr,route,404,link);
    await send(base,a.hr,route+'/status',404,statusBody);
    const statusAudit=await db.auditLog.findMany({where:{companyId:f.company.id,entityType:'HR',entityId:f.legacy.id,action:'PERSON_LINK_STATUS_CHECK'}});
    assert.equal(statusAudit.length,3);assert.equal(JSON.stringify(statusAudit).includes(existing.id),false);
    const page=(await json(base,a.hr,otherRoot,200)).data;
    assert.ok(page.items.some((row:{id:string})=>row.id===existing.id));
    // Independent employment directory access does not authorize identity linkage.
    assert.equal(await db.hrPersonLink.count({where:{employeeId:{in:[f.legacy.id,existing.id,pair.id,pairSource.id]}}}),4);
    console.log('HR_R5_EXISTING_LINK_SCOPE_PASS');

    const bank=employeeRoot+'/private/bank',reason='SYNTHETIC_R5_BANK_CORRECTION_REASON';
    const privateBody={requestId:randomUUID(),expectedVersion:0,values:{bankName:'Synthetic Bank'},reason};
    const first=(await json(base,a.hr,bank+'/revisions',201,privateBody)).data;
    const second=(await json(base,a.hr,bank+'/revisions',201,{requestId:randomUUID(),expectedVersion:1,values:{accountHolder:'Synthetic Holder'},reason:'Synthetic second reason'})).data;
    assert.equal(first.version,1);assert.equal(second.version,2);
    const masked=await json(base,a.porn,bank,200);
    assert.equal(masked.data.version,2);assert.equal(JSON.stringify(masked).includes(reason),false);
    const history=(await json(base,a.porn,bank+'/history',200)).data;
    assert.deepEqual(history.map((row:{version:number})=>row.version),[1,2]);assert.equal(JSON.stringify(history).includes(reason),false);
    await send(base,a.porn,bank+'/reason',404,{version:1});
    assert.deepEqual((await json(base,a.nancy,bank+'/reason',201,{version:1})).data,{reason});
    await send(base,a.ben,bank+'/reason',404,{version:1});
    const reasonAudits=await db.auditLog.findMany({where:{companyId:f.company.id,entityType:'HR',entityId:f.legacy.id,action:'PRIVATE_REASON_REVEAL'}});
    assert.equal(reasonAudits.length,1);assert.equal(reasonAudits[0]!.actorUserId,a.nancy.user.id);assert.equal(JSON.stringify(reasonAudits).includes(reason),false);
    console.log('HR_R5_PRIVATE_REASON_BOUNDARY_PASS');

    await json(base,a.hr,employeeRoot+'/employment',201,{requestId:randomUUID(),expectedVersion:0,facts:hrFacts({projectId:f.project.id})});
    const scopeId=randomUUID(),workflowCode='R5-OT-'+f.suffix;
    await db.approvalWorkflow.create({data:{companyId:f.company.id,workflowCode,entityType:'HR_WORK_REQUEST_REVISION',workflowName:'Synthetic OT',
      steps:{create:[{stepNo:1,stepName:'HR',stepRoles:{create:{roleId:a.hr.role.id}}},{stepNo:2,stepName:'Ben',stepRoles:{create:{roleId:a.ben.role.id}}}]}}});
    const svc=new SyntheticSiteLeaveService(db,new ApprovalService(db),new AuditService(db),{companyId:f.company.id,projectId:f.project.id,employeeId:f.legacy.id,
      workflowCode,kind:'OVERTIME',worker:'SITE_WORKER',allowActualOvertimeEvidence:true,maker:{kind:'PM',userId:a.pm.user.id,roleId:a.pm.role.id},
      checkers:[{kind:'HR',userId:a.hr.user.id,roleId:a.hr.role.id},{kind:'BEN',userId:a.ben.user.id,roleId:a.ben.role.id}]});
    @Module({controllers:[Hr03SyntheticRequestController],providers:[{provide:HR03_SYNTHETIC_SCOPES,useValue:new Map([[scopeId,svc]])},
      {provide:SessionService,useValue:f.sessions},AuthGuard,CsrfGuard,PermissionGuard,AuthorizationService,Reflector]})
    class R5RequestModule {}
    requests=await NestFactory.create(R5RequestModule,{logger:false});const requestBase=await start(requests);
    const requestRoot='/hr/request-scopes/'+scopeId,workDate='2026-11-21';
    const body={requestId:randomUUID(),revisionId:randomUUID(),expectedVersion:0,employeeId:f.legacy.id,operation:'REQUEST',reason:'Synthetic concurrency',days:[{workDate,requestedOvertimeMinutes:90}]};
    const submitted=await Promise.all([json(requestBase,a.pm,requestRoot+'/requests',201,body),json(requestBase,a.pm,requestRoot+'/requests',201,body)]);
    assert.deepEqual(submitted[0],submitted[1]);
    assert.equal(await db.hrWorkRequestRevision.count({where:{requestId:body.requestId}}),1);
    const decision=requestRoot+'/revisions/'+body.revisionId+'/decisions',step1={expectedVersion:1,expectedStep:1,action:'APPROVE'};
    const reviewed=await Promise.all([json(requestBase,a.hr,decision,201,step1),json(requestBase,a.hr,decision,201,step1)]);
    assert.deepEqual(reviewed[0],reviewed[1]);
    await send(requestBase,a.hr,decision,409,{...step1,action:'REJECT',reason:'Changed decision'});
    await json(requestBase,a.ben,decision,201,{expectedVersion:1,expectedStep:2,action:'APPROVE'});
    const saved=await db.hrWorkRequestRevision.findUniqueOrThrow({where:{id:body.revisionId},include:{approvalInstance:{include:{actions:true}}}});
    assert.equal(saved.approvalInstance.approvalState,'APPROVED');
    assert.equal(saved.approvalInstance.actions.filter(action=>action.action==='APPROVE').length,2);
    assert.equal(await db.auditLog.count({where:{entityType:'HR_WORK_REQUEST_REVISION',entityId:body.revisionId,action:'REQUEST'}}),1);
    assert.equal(await db.auditLog.count({where:{entityType:'HR_WORK_REQUEST_REVISION',entityId:body.revisionId,action:'APPROVE'}}),2);
    console.log('HR_R5_CONCURRENT_REQUEST_DECISION_PASS');

    const attendance='/hr/projects/'+f.project.id+'/attendance/2026-11-16';
    await json(base,a.store,attendance,201,{requestId:randomUUID(),expectedVersion:0,action:'CREATE',lines:[{employeeId:f.legacy.id,workDate,startMinute:1020,endMinute:1140,workType:'Synthetic source'}]});
    await json(base,a.store,attendance,201,{requestId:randomUUID(),expectedVersion:1,action:'SUBMIT'});
    const scope={companyId:f.company.id,employeeId:f.legacy.id,projectId:f.project.id};
    const source=await db.$transaction(tx=>readCurrentAttendanceEvidence(tx,{...scope,sourceProjectId:scope.projectId,workDate}),{isolationLevel:'Serializable'});
    assert.equal(source.length,1);
    const evidence=(await json(requestBase,a.pm,requestRoot+'/revisions/'+body.revisionId+'/actual-overtime-evidence',201,{evidenceId:randomUUID(),workDate,selections:[{lineId:source[0]!.lineId,startMinute:1020,endMinute:1080}],excessReason:null})).data;
    const read=(target=scope)=>db.$transaction(tx=>readSyntheticPayrollOvertimeSource(tx,target,body.revisionId,workDate),{isolationLevel:'Serializable'});
    const result=await read();
    assert.equal(result.state,'SOURCE_ONLY');
    if(result.state==='SOURCE_ONLY'){
      assert.equal(result.recordedActualMinutes,60);assert.equal(result.actualEvidenceId,evidence.evidenceId);
      assert.deepEqual(result.period,{start:'2026-11-16',end:'2026-11-30',scheduledPayDate:'2026-12-05'});
    }
    assert.equal(result.calculationAuthorized,false);assert.equal(result.exportAuthorized,false);
    assert.equal((await read({...scope,companyId:f.other.id})).state,'HOLD');
    assert.equal((await read({...scope,employeeId:existing.id})).state,'HOLD');
    assert.equal((await db.$transaction(tx=>readSyntheticPayrollOvertimeSource(tx,scope,body.revisionId,workDate),{isolationLevel:'ReadCommitted'})).state,'HOLD');
    await json(base,a.hr,attendance,201,{requestId:randomUUID(),expectedVersion:2,action:'RETURN',reason:'Synthetic source withdrawn'});
    assert.equal((await read()).state,'HOLD');
    console.log('HR_R5_CANONICAL_PAYROLL_ADAPTER_PASS');
    console.log('HR_R5_NATIVE_DELTA_PASS');
  }finally{
    try{await requests?.close();}finally{try{await app?.close();}finally{try{await db.$disconnect();}finally{
      for(const [key,value] of Object.entries(original)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
      await rm(root,{recursive:true,force:true});
    }}}
  }
});
