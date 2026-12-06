import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {mkdtemp,realpath,rm,readFile,writeFile} from 'node:fs/promises';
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
import {DocumentStorage} from '../documents/document-storage';
import {securityHeadersMiddleware} from '../common/security-headers';
import {ProblemDetailsFilter} from '../common/problem-details.filter';
import {requireHrRound3DisposableTarget} from './hr-round3-disposable-target';
import {hrFixture,hrFacts} from './hr-test-fixture';
import {HrPrivateCrypto} from './hr-private-crypto';
import {scanHrCustodyInventory} from './hr-custody-inventory';
import {preparePayrollOvertimeSource,type CapturedOvertime} from './hr-payroll-source-readiness';
import {readCurrentAttendanceEvidence} from './attendance-evidence';
import {reconcileHrEncryptedCustody,type DocumentReference} from './hr-orphan-reconciliation';
import {SyntheticSiteLeaveService} from './requests/synthetic-site-leave.service';
import {HR03_SYNTHETIC_SCOPES,Hr03SyntheticRequestController} from './requests/hr03-synthetic-request.controller';

// Separate changed-path delta only; reuse the existing strict disposable DB
// admission guard and use a new erp_hr_r3_round4_* database. No prior suite replay.
test('HR Round 4 native scoped registration, custody report and request replay delta',{timeout:180000},async()=>{
  const database=requireHrRound3DisposableTarget(process.env);
  assert.match(database,/^erp_hr_r3_round4_/);
  const original={HR_PRIVATE_KEYS:process.env.HR_PRIVATE_KEYS,HR_PRIVATE_ACTIVE_KEY_ID:process.env.HR_PRIVATE_ACTIVE_KEY_ID,STORAGE_ROOT:process.env.STORAGE_ROOT};
  const root=await realpath(await mkdtemp(path.join(tmpdir(),'erp-hr-r4-')));
  process.env.STORAGE_ROOT=root;
  process.env.HR_PRIVATE_KEYS=JSON.stringify({r4:randomBytes(32).toString('base64')});process.env.HR_PRIVATE_ACTIVE_KEY_ID='r4';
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
      assert.equal(res.status,status,'Unexpected Round4 HTTP status: '+url);return res;
    };
    const json=async(baseUrl:string,actor:Actor,url:string,status:number,body?:unknown)=>{
      const res=await send(baseUrl,actor,url,status,body);assert.equal(res.headers.get('cache-control'),'private, no-store');
      return await res.json() as {data:any};
    };
    const employeeRoot='/hr/companies/'+f.company.id+'/employees/'+f.legacy.id,employmentPath=employeeRoot+'/employment';
    await json(base,a.hr,employmentPath,201,{requestId:randomUUID(),expectedVersion:0,facts:hrFacts({projectId:f.project.id})});
    const originalEmployee=await db.employee.findUniqueOrThrow({where:{id:f.legacy.id}});
    const originalUser=await db.user.findUniqueOrThrow({where:{id:f.legacyUser.id}});
    const originalMembership=await db.projectMember.findUniqueOrThrow({where:{id:f.legacyMember.id}});
    const createPath='/hr/companies/'+f.other.id+'/employees';
    const command={requestId:randomUUID(),employeeCode:'R4-LINK-'+f.suffix,employeeName:'Synthetic linked episode',
      jobTitle:null,facts:hrFacts({siteKind:'OFFICE',payBasis:'MONTHLY'}),
      predecessor:{companyId:f.company.id,employeeId:f.legacy.id,verificationReason:'Synthetic verified preceding episode'}};
    const created=(await json(base,a.hr,createPath,201,command)).data;
    assert.equal(created.version,1);
    assert.deepEqual((await json(base,a.hr,createPath,201,command)).data,created);
    await json(base,a.hr,createPath,409,{...command,predecessor:{...command.predecessor,verificationReason:'Changed exact replay'}});
    const links=await db.hrPersonLink.findMany({where:{employeeId:{in:[f.legacy.id,created.id]}}});
    assert.equal(links.length,2);assert.equal(new Set(links.map(l=>l.personId)).size,1);
    assert.deepEqual(await db.employee.findUniqueOrThrow({where:{id:f.legacy.id}}),originalEmployee);
    assert.deepEqual(await db.user.findUniqueOrThrow({where:{id:f.legacyUser.id}}),originalUser);
    assert.deepEqual(await db.projectMember.findUniqueOrThrow({where:{id:f.legacyMember.id}}),originalMembership);
    assert.equal(await db.hrReplay.count({where:{companyId:f.other.id,requestId:command.requestId}}),1);
    console.log('HR_R4_LINKED_REGISTRATION_HTTP_PASS');

    // Create one authentic HR attachment using the existing service, one general
    // Document in a different Company, and one encrypted unreferenced fixture.
    const type=await db.documentType.create({data:{companyId:f.company.id,documentTypeCode:'R4-'+f.suffix,documentTypeName:'Synthetic evidence'}});
    const otherType=await db.documentType.create({data:{companyId:f.other.id,documentTypeCode:'R4-OTHER-'+f.suffix,documentTypeName:'Synthetic general evidence'}});
    const storage=app.get(DocumentStorage),crypto=app.get(HrPrivateCrypto),bytes=Buffer.from('Synthetic Round4 private document bytes');
    const form=new FormData();form.set('file',new Blob([new Uint8Array(bytes)],{type:'text/plain'}),'synthetic-r4.txt');
    form.set('documentTypeId',type.id);form.set('expectedVersion','0');form.set('requestId',randomUUID());
    const upload=await fetch(base+employeeRoot+'/documents',{method:'POST',headers:{Cookie:cookie(a.hr),'x-csrf-token':a.hr.session.csrfToken},body:form,redirect:'error',signal:AbortSignal.timeout(15000)});
    assert.equal(upload.status,201);const receipt=(await upload.json() as {data:{id:string;version:number}}).data;
    const attachment=await db.hrDocumentAttachment.findUniqueOrThrow({where:{id:receipt.id},include:{document:true}});
    const generalBytes=Buffer.from('Synthetic general custody'), general=await storage.put(generalBytes);
    await db.document.create({data:{companyId:f.other.id,documentTypeId:otherType.id,fileName:'synthetic-general.txt',mimeType:'text/plain',
      storageProvider:general.storageProvider,storageKey:general.storageKey,fileSizeBytes:generalBytes.length,
      checksum:createHash('sha256').update(generalBytes).digest('hex'),uploadedByUserId:a.otherAdmin.user.id,isActive:false}});
    const orphanCipher=Buffer.from(crypto.seal(bytes,{companyId:f.company.id,employeeId:f.legacy.id,category:'document',recordId:randomUUID(),version:1}),'utf8');
    const orphan=await storage.put(orphanCipher);
    const inventory=await scanHrCustodyInventory(root);
    const references=await db.$transaction(async tx=>{
      const docs=await tx.document.findMany({where:{storageProvider:'LOCAL'},select:{id:true,storageKey:true,checksum:true,fileSizeBytes:true,hrDocumentAttachment:{select:{id:true}}}});
      return docs.map(row=>{
        if(row.checksum===null)throw Error('HR_CUSTODY_REFERENCE_CHECKSUM_HOLD');
        return {key:row.storageKey,checksum:row.checksum,size:row.fileSizeBytes,documentId:row.id,hrAttachment:row.hrDocumentAttachment!==null} satisfies DocumentReference;
      });
    },{isolationLevel:'Serializable'});
    const report=reconcileHrEncryptedCustody({before:inventory,after:await scanHrCustodyInventory(root),references,completeGlobalReferences:true});
    assert.deepEqual(new Map(report.findings.map(row=>[row.key,row.status])),new Map([[attachment.document.storageKey,'REFERENCED_VERIFIED'],[orphan.storageKey,'UNREFERENCED_UNCLASSIFIED_HOLD']]));
    assert.equal(report.deletionAuthorized,false);assert.equal(report.findings.every(row=>row.deletionAuthorized===false),true);
    assert.deepEqual(await scanHrCustodyInventory(root),inventory);
    assert.deepEqual(await readFile(path.join(root,orphan.storageKey)),orphanCipher);
    assert.deepEqual(await readFile(path.join(root,general.storageKey)),generalBytes);
    const cipher=await readFile(path.join(root,attachment.document.storageKey));
    try{
      await writeFile(path.join(root,attachment.document.storageKey),Buffer.from('Synthetic altered ciphertext'));
      const changed=await scanHrCustodyInventory(root);
      assert.equal(reconcileHrEncryptedCustody({before:inventory,after:changed,references,completeGlobalReferences:true}).findings.find(row=>row.key===attachment.document.storageKey)?.status,'INVENTORY_CHANGED_HOLD');
    }finally{await writeFile(path.join(root,attachment.document.storageKey),cipher);}
    assert.deepEqual(await scanHrCustodyInventory(root),inventory);
    console.log('HR_R4_CUSTODY_REPORT_DB_PASS');

    // Exercise exact committed replay after a newer employment end date,
    // without weakening live scope/actor checks or new-request eligibility.
    const scopes=new Map<string,SyntheticSiteLeaveService>(), routes:{scopeId:string;maker:Actor;body:Record<string,unknown>}[]=[];
    for(const [kind,maker,makerKind,checkers,checkerKinds] of [
      ['LEAVE',a.store,'STORE',[a.foreman,a.hr],['FOREMAN','HR']],
      ['OVERTIME',a.pm,'PM',[a.hr,a.ben],['HR','BEN']],
    ] as const){
      const scopeId=randomUUID(),workflowCode='R4-'+kind+'-'+f.suffix;
      await db.approvalWorkflow.create({data:{companyId:f.company.id,workflowCode,entityType:'HR_WORK_REQUEST_REVISION',workflowName:'Synthetic '+kind,
        steps:{create:checkers.map((actor,index)=>({stepNo:index+1,stepName:checkerKinds[index]!,stepRoles:{create:{roleId:actor.role.id}}}))}}});
      scopes.set(scopeId,new SyntheticSiteLeaveService(db,new ApprovalService(db),new AuditService(db),{companyId:f.company.id,projectId:f.project.id,
        employeeId:f.legacy.id,workflowCode,kind,worker:'SITE_WORKER',...(kind==='OVERTIME'?{allowActualOvertimeEvidence:true as const}:{}),maker:{kind:makerKind,userId:maker.user.id,roleId:maker.role.id},
        checkers:checkers.map((actor,index)=>({kind:checkerKinds[index]!,userId:actor.user.id,roleId:actor.role.id}))}));
      routes.push({scopeId,maker,body:{requestId:randomUUID(),revisionId:randomUUID(),expectedVersion:0,employeeId:f.legacy.id,operation:'REQUEST',reason:'Synthetic committed request',
        ...(kind==='LEAVE'?{leaveType:'SYNTHETIC',days:[{workDate:'2026-11-21',leavePortion:'FULL_DAY'}]}:{days:[{workDate:'2026-11-21',requestedOvertimeMinutes:90}]})}});
    }
    @Module({controllers:[Hr03SyntheticRequestController],providers:[{provide:HR03_SYNTHETIC_SCOPES,useValue:scopes},
      {provide:SessionService,useValue:f.sessions},AuthGuard,CsrfGuard,PermissionGuard,AuthorizationService,Reflector]})
    class R4RequestsModule {}
    requests=await NestFactory.create(R4RequestsModule,{logger:false});const requestBase=await start(requests);
    const committed=[];
    for(const route of routes){
      const url='/hr/request-scopes/'+route.scopeId+'/requests';
      const response=await json(requestBase,route.maker,url,201,route.body);
      const revision=await db.hrWorkRequestRevision.findUniqueOrThrow({where:{id:response.data.revisionId},include:{days:true}});
      committed.push({route,response,revision});
    }
    const ot=committed.find(row=>row.route.maker.user.id===a.pm.user.id);
    assert.ok(ot);
    const otRoot='/hr/request-scopes/'+ot.route.scopeId+'/revisions/'+ot.revision.id;
    await json(requestBase,a.hr,otRoot+'/decisions',201,{expectedVersion:1,expectedStep:1,action:'APPROVE'});
    await json(requestBase,a.ben,otRoot+'/decisions',201,{expectedVersion:1,expectedStep:2,action:'APPROVE'});
    const attendance='/hr/projects/'+f.project.id+'/attendance/2026-11-16', workDate='2026-11-21';
    const line={employeeId:f.legacy.id,workDate,startMinute:1020,endMinute:1140,workType:'Synthetic recorded work'};
    await json(base,a.store,attendance,201,{requestId:randomUUID(),expectedVersion:0,action:'CREATE',lines:[line]});
    await json(base,a.store,attendance,201,{requestId:randomUUID(),expectedVersion:1,action:'SUBMIT'});
    const payrollRead=()=>db.$transaction(async tx=>{
      const revision=await tx.hrWorkRequestRevision.findUniqueOrThrow({where:{id:ot.revision.id},include:{request:true,approvalInstance:true,days:{where:{workDate:new Date(workDate+'T00:00:00Z')}}}});
      assert.equal(revision.days.length,1);
      const requestedMinutes=revision.days[0]!.requestedOvertimeMinutes;assert.ok(requestedMinutes!==null);
      const captured=await tx.hrActualOvertimeEvidence.findFirst({where:{revisionId:revision.id,workDate:new Date(workDate+'T00:00:00Z')}});
      const source=await readCurrentAttendanceEvidence(tx,{companyId:f.company.id,employeeId:f.legacy.id,sourceProjectId:f.project.id,workDate});
      let capture:CapturedOvertime|null=null;
      if(captured){
        assert.ok(Array.isArray(captured.attendancePins)&&Array.isArray(captured.selectedIntervals));
        capture={id:captured.id,revisionId:captured.revisionId,companyId:captured.companyId,workDate:captured.workDate.toISOString().slice(0,10),
          requestedMinutes:captured.requestedMinutes,actualMinutes:captured.actualMinutes,excessReason:captured.excessReason,
          attendancePins:captured.attendancePins as unknown as CapturedOvertime['attendancePins'],selectedIntervals:captured.selectedIntervals as unknown as CapturedOvertime['selectedIntervals']};
      }
      return preparePayrollOvertimeSource({revisionId:revision.id,version:revision.version,currentVersion:revision.request.currentVersion,
        approvalState:revision.approvalInstance.approvalState,operation:revision.operation,companyId:revision.companyId,employeeId:revision.request.employeeId,
        employmentRevisionId:revision.employmentRevisionId,projectId:revision.projectId,workDate,requestedMinutes},
        capture,source.map(row=>({...row,projectId:row.sourceProjectId})));
    },{isolationLevel:'Serializable'});
    const missing=await payrollRead();assert.equal(missing.state,'HOLD');if(missing.state==='HOLD')assert.equal(missing.reason,'ACTUAL_EVIDENCE_MISSING');
    const captured=(await json(requestBase,a.pm,otRoot+'/actual-overtime-evidence',201,{evidenceId:randomUUID(),workDate,selections:[],excessReason:null})).data;
    assert.equal(captured.actualMinutes,0);
    const ready=await payrollRead();assert.equal(ready.state,'SOURCE_ONLY');if(ready.state==='SOURCE_ONLY'){assert.equal(ready.recordedActualMinutes,0);assert.equal(ready.actualEvidenceId,captured.evidenceId);}
    assert.equal(ready.calculationAuthorized,false);assert.equal(ready.exportAuthorized,false);
    await json(base,a.hr,attendance,201,{requestId:randomUUID(),expectedVersion:2,action:'RETURN',reason:'Synthetic source withdrawal'});
    assert.equal((await payrollRead()).state,'HOLD');
    console.log('HR_R4_PAYROLL_SOURCE_READBACK_PASS');

    await json(base,a.hr,employmentPath,201,{requestId:randomUUID(),expectedVersion:1,facts:hrFacts({projectId:f.project.id,endDate:'2026-11-20'})});
    for(const {route,response,revision} of committed){
      const url='/hr/request-scopes/'+route.scopeId+'/requests';
      assert.deepEqual(await json(requestBase,route.maker,url,201,route.body),response);
      await json(requestBase,route.maker,url,409,{...route.body,reason:'Changed committed body'});
      const next={...route.body,requestId:randomUUID(),revisionId:randomUUID()};
      await json(requestBase,route.maker,url,404,next);
      assert.equal(await db.hrWorkRequest.count({where:{id:next.requestId}}),0);
      assert.deepEqual(await db.hrWorkRequestRevision.findUniqueOrThrow({where:{id:revision.id},include:{days:true}}),revision);
      await send(base,route.maker,'/auth/logout',204,{});
      await send(requestBase,route.maker,url,401,route.body);
    }
    console.log('HR_R4_REQUEST_REPLAY_EMPLOYMENT_CHANGE_PASS');
    console.log('HR_R4_NATIVE_DELTA_PASS');
  }finally{
    try{await requests?.close();}finally{try{await app?.close();}finally{try{await db.$disconnect();}finally{
      for(const [key,value] of Object.entries(original)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
      await rm(root,{recursive:true,force:true});
    }}}
  }
});
