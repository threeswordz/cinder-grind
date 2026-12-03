import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ApprovalService } from '../approval/approval.service';
import { SessionService } from '../auth/session.service';
import { AuthGuard } from '../auth/auth.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { PermissionGuard } from '../authorization/permission.guard';
import { AuthorizationService } from '../authorization/authorization.service';
import { DocumentStorage } from '../documents/document-storage';
import { securityHeadersMiddleware } from '../common/security-headers';
import { ProblemDetailsFilter } from '../common/problem-details.filter';
import { HrPrivateCrypto } from './hr-private-crypto';
import { HrService } from './hr.service';
import { hrFixture, hrFacts } from './hr-test-fixture';
import { requireHrRound3DisposableTarget } from './hr-round3-disposable-target';
import { readCurrentAttendanceEvidence } from './attendance-evidence';
import { SyntheticSiteLeaveService } from './requests/synthetic-site-leave.service';
import { HR03_SYNTHETIC_SCOPES, Hr03SyntheticRequestController } from './requests/hr03-synthetic-request.controller';

// Explicit native invocation only: never auto-discover against retained or general CI databases.
// This fixture requires a freshly migrated dedicated database and creates synthetic roles only.
test('HR Round 3 native authenticated lifecycle delta', { timeout: 180000 }, async () => {
  const database = requireHrRound3DisposableTarget(process.env);
  const original = { HR_PRIVATE_KEYS:process.env.HR_PRIVATE_KEYS, HR_PRIVATE_ACTIVE_KEY_ID:process.env.HR_PRIVATE_ACTIVE_KEY_ID, STORAGE_ROOT:process.env.STORAGE_ROOT };
  const dir = await mkdtemp(path.join(tmpdir(),'erp-hr-r3-'));
  process.env.STORAGE_ROOT=dir;
  process.env.HR_PRIVATE_KEYS=JSON.stringify({r3:randomBytes(32).toString('base64')});
  process.env.HR_PRIVATE_ACTIVE_KEY_ID='r3';
  const db = new PrismaService();
  let app:INestApplication|undefined, requestApp:INestApplication|undefined;
  try {
    await db.$connect();
    const rows=await db.$queryRaw<{database:string;serverVersion:string}[]>`SELECT current_database() AS database, current_setting('server_version_num') AS "serverVersion"`;
    assert.deepEqual(rows,[{database,serverVersion:'170011'}]);
    assert.equal(await db.company.count(),0,'HR Round 3 requires empty Company master in fresh disposable database');
    // HR03 is deliberately not admitted to the live permission catalog.
    // Install only the two synthetic definitions in this already-verified empty
    // disposable database, matching the existing request persistence fixture.
    for(const permissionCode of ['hr.request.synthetic.make','hr.request.synthetic.review']) {
      await db.permission.upsert({where:{permissionCode},create:{permissionCode,moduleCode:'hr'},update:{}});
    }
    const f=await hrFixture(db), a=f.actors;
    type Actor=typeof a.hr;
    const grant=async(actor:Actor,code:string)=>{
      const permission=await db.permission.findUnique({where:{permissionCode:code}});
      assert.ok(permission,'Missing required HR fixture permission: '+code);
      await db.rolePermission.create({data:{roleId:actor.role.id,permissionId:permission.id}});
    };
    for(const [actor,code] of [[a.hr,'hr.documents.view'],[a.hr,'hr.documents.manage'],[a.nancy,'hr.documents.view'],
      [a.store,'hr.attendance.site.view'],[a.store,'hr.attendance.site.manage'],[a.hr,'hr.attendance.review'],
      [a.store,'hr.request.synthetic.make'],[a.foreman,'hr.request.synthetic.review'],[a.hr,'hr.request.synthetic.review']] as const) await grant(actor,code);
    for(const actor of [a.hr,a.nancy]) await db.hrCompanyAccess.create({data:{companyId:f.company.id,userId:actor.user.id,
      category:'documents',reasonCode:'OWNER_APPROVED_SCOPE',updatedByUserId:a.admin.user.id}});
    const financialCounts=()=>Promise.all([db.payment.count(),db.directCostPosting.count(),db.stockTransaction.count(),db.dailySiteReportManpower.count()]);
    const beforeFinancial=await financialCounts();
    const startApp=async(instance:INestApplication)=>{
      instance.setGlobalPrefix('api/v1');instance.use(securityHeadersMiddleware(false));instance.useGlobalFilters(new ProblemDetailsFilter());
      await instance.listen(0,'127.0.0.1');return await instance.getUrl()+'/api/v1';
    };
    app=await NestFactory.create(AppModule,{logger:false});
    const base=await startApp(app);
    const cookie=(actor:Actor)=>'erp_session='+actor.session.sessionToken;
    const send=async(baseUrl:string,actor:Actor|undefined,url:string,expected:number,body?:unknown)=>{
      const res=await fetch(baseUrl+url,{method:body===undefined?'GET':'POST',headers:{
        ...(actor?{Cookie:cookie(actor),'x-csrf-token':actor.session.csrfToken}:{}),
        ...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),
        redirect:'error',signal:AbortSignal.timeout(15000)});
      assert.equal(res.status,expected,'Unexpected HR HTTP status for '+url);
      return res;
    };
    const json=async(actor:Actor|undefined,url:string,status:number,body?:unknown)=>{
      const res=await send(base,actor,url,status,body);
      assert.equal(res.headers.get('cache-control'),'private, no-store');
      return await res.json() as {data:any};
    };
    const root='/hr/companies/'+f.company.id, employeeRoot=root+'/employees/'+f.legacy.id, employmentPath=employeeRoot+'/employment';
    const reason='SYNTHETIC_R3_EMPLOYMENT_REASON', approvalRef='SYNTHETIC_R3_APPROVAL_REF';
    const first={requestId:randomUUID(),expectedVersion:0,facts:hrFacts({projectId:f.project.id,reason,hiringApprovalReference:approvalRef})};
    assert.deepEqual((await json(a.hr,employmentPath,201,first)).data,{id:f.legacy.id,version:1});
    const initial=await db.hrEmploymentRevision.findFirstOrThrow({where:{companyId:f.company.id,employment:{employeeId:f.legacy.id}}});
    const correction={requestId:randomUUID(),expectedVersion:1,facts:hrFacts({projectId:f.project.id,reason:'Synthetic correction'})};
    const concurrent=await Promise.all([json(a.hr,employmentPath,201,correction),json(a.hr,employmentPath,201,correction)]);
    assert.deepEqual(concurrent[0],concurrent[1]);
    await json(a.hr,employmentPath,409,{...correction,facts:{...correction.facts,reason:'Changed synthetic retry'}});
    await json(a.hr,employmentPath,409,{...correction,requestId:randomUUID()});
    const history=(await json(a.hr,employmentPath,200)).data;
    assert.deepEqual(history.employment.revisions.map((row:{version:number})=>row.version),[1,2]);
    assert.equal(JSON.stringify(history).includes(reason),false);
    assert.deepEqual(await db.hrEmploymentRevision.findUniqueOrThrow({where:{id:initial.id}}),initial);
    assert.equal(await db.hrReplay.count({where:{companyId:f.company.id,requestId:correction.requestId}}),1);
    const revealPath=employmentPath+'/'+initial.id+'/reveal';
    const revealAudit={companyId:f.company.id,entityType:'HR',entityId:f.legacy.id,action:'EMPLOYMENT_PRIVATE_REVEAL'};
    const revealCount=await db.auditLog.count({where:revealAudit});
    assert.deepEqual((await json(a.nancy,revealPath,201,{})).data,{reason,hiringApprovalReference:approvalRef});
    await json(a.ben,revealPath,403,{});
    await json(a.nancy,root+'/employees/'+randomUUID()+'/employment/'+initial.id+'/reveal',404,{});
    assert.equal(await db.auditLog.count({where:revealAudit}),revealCount+1);
    const revealedAudit=await db.auditLog.findMany({where:revealAudit});
    assert.equal(revealedAudit.at(-1)?.actorUserId,a.nancy.user.id);
    assert.equal(JSON.stringify(revealedAudit).includes(reason),false);
    assert.equal(JSON.stringify(revealedAudit).includes(approvalRef),false);
    console.log('HR_R3_EMPLOYMENT_HTTP_DB_PASS');

    const type=await db.documentType.create({data:{companyId:f.company.id,documentTypeCode:'R3-'+f.suffix,documentTypeName:'Synthetic evidence'}});
    const bytes=Buffer.from('SYNTHETIC_R3_BYTE_CUSTODY_'+f.suffix+'\n\u0e01\u4eba','utf8');
    const fileName='synthetic-r3-private.txt', documentPath=employeeRoot+'/documents', requestId=randomUUID();
    const upload=async()=>{
      const form=new FormData();
      form.set('file',new Blob([new Uint8Array(bytes)],{type:'text/plain'}),fileName);
      form.set('documentTypeId',type.id);form.set('requestId',requestId);form.set('expectedVersion','0');
      const res=await fetch(base+documentPath,{method:'POST',headers:{Cookie:cookie(a.hr),'x-csrf-token':a.hr.session.csrfToken},body:form,redirect:'error',signal:AbortSignal.timeout(15000)});
      assert.equal(res.status,201);return (await res.json() as {data:{id:string;version:number}}).data;
    };
    const receipts=await Promise.all([upload(),upload()]);
    assert.deepEqual(receipts[0],receipts[1]);assert.equal(receipts[0]!.version,1);
    const attachment=await db.hrDocumentAttachment.findUniqueOrThrow({where:{id:receipts[0]!.id},include:{document:true}});
    const downloadPath=documentPath+'/'+attachment.id+'/download';
    assert.equal(await db.hrDocumentAttachment.count({where:{companyId:f.company.id,employeeId:f.legacy.id}}),1);
    assert.equal(await db.hrReplay.count({where:{companyId:f.company.id,requestId}}),1);
    assert.equal((await readdir(dir)).filter(name=>/^[0-9a-f]{8}-/.test(name)).length,1);
    const storage=app.get(DocumentStorage), crypto=app.get(HrPrivateCrypto), audit=app.get(AuditService);
    const ciphertext=await storage.read(attachment.document.storageKey);
    assert.equal(ciphertext.includes(bytes),false);
    assert.equal(createHash('sha256').update(ciphertext).digest('hex'),attachment.document.checksum);
    assert.equal(JSON.stringify(attachment).includes(fileName),false);
    const downloadAudit={companyId:f.company.id,entityType:'HR',entityId:f.legacy.id,action:'DOCUMENT_DOWNLOAD'};
    const baselineAudit=await db.auditLog.count({where:downloadAudit});
    const successful=await send(base,a.nancy,downloadPath,200);
    assert.equal(successful.headers.get('cache-control'),'private, no-store');
    assert.deepEqual(Buffer.from(await successful.arrayBuffer()),bytes);
    assert.match(successful.headers.get('content-disposition')??'',/synthetic-r3-private.txt/);
    assert.equal(await db.auditLog.count({where:downloadAudit}),baselineAudit+1);

    // Real authorized storage read, then real HTTP entitlement revocation before
    // the service's second transaction. No plaintext or audit success on denial.
    const grantRow=await db.hrCompanyAccess.findUniqueOrThrow({where:{companyId_userId_category:{companyId:f.company.id,userId:a.nancy.user.id,category:'documents'}}});
    const read=storage.read.bind(storage);
    let storageReads=0;
    storage.read=async key=>{
      const encrypted=await read(key);storageReads++;
      await json(a.admin,root+'/access',201,{requestId:randomUUID(),userId:a.nancy.user.id,category:'documents',
        isActive:false,expectedVersion:grantRow.version,reasonCode:'ACCESS_REVOKED'});
      return encrypted;
    };
    try {
      const denied=await send(base,a.nancy,downloadPath,404);
      assert.equal((await denied.text()).includes(bytes.toString()),false);assert.equal(storageReads,1);
    } finally {storage.read=read;}
    assert.equal(await db.auditLog.count({where:downloadAudit}),baselineAudit+1);
    // Fail the actual application audit after successful decryption; spy only
    // on the synthetic buffers, without replacing crypto or database reads.
    const open=crypto.open.bind(crypto), record=audit.record.bind(audit), observed:Buffer[]=[];
    crypto.open=(...args:Parameters<typeof crypto.open>)=>{const result=open(...args);observed.push(result);return result;};
    audit.record=async(input,tx)=>{if(input.action==='DOCUMENT_DOWNLOAD')throw new Error('SYNTHETIC_R3_AUDIT_FAILURE');return record(input,tx);};
    try {
      const denied=await send(base,a.hr,downloadPath,500);
      assert.equal((await denied.text()).includes(bytes.toString()),false);
      assert.ok(observed.length>=2,'Must actually decrypt metadata and content before audit failure');
      assert.ok(observed.every(buffer=>buffer.every(byte=>byte===0)),'Aborted download plaintext was not erased');
    } finally {crypto.open=open;audit.record=record;}
    assert.equal(await db.auditLog.count({where:downloadAudit}),baselineAudit+1);
    assert.deepEqual(Buffer.from(await (await send(base,a.hr,downloadPath,200)).arrayBuffer()),bytes);
    assert.equal(await db.auditLog.count({where:downloadAudit}),baselineAudit+2);
    for(const row of await db.auditLog.findMany({where:downloadAudit})){
      assert.equal(JSON.stringify(row).includes(fileName),false);
      assert.equal(JSON.stringify(row).includes(bytes.toString()),false);
    }
    console.log('HR_R3_DOCUMENT_CUSTODY_AUDIT_PASS');

    // Deliberate test-only lost acknowledgement AFTER the actual HR write
    // transaction commits. Retrying the exact HTTP upload must recover the
    // existing receipt without deleting the committed ciphertext object.
    const hr=app.get(HrService) as unknown as {write:(...args:unknown[])=>Promise<{id:string;version:number}>};
    const actualWrite=hr.write.bind(hr), lostKey=randomUUID();
    const lostUpload=async(expected:number)=>{
      const form=new FormData();
      form.set('file',new Blob([new Uint8Array(bytes)],{type:'text/plain'}),fileName);
      form.set('documentTypeId',type.id);form.set('requestId',lostKey);form.set('expectedVersion','1');
      const res=await fetch(base+documentPath,{method:'POST',headers:{Cookie:cookie(a.hr),'x-csrf-token':a.hr.session.csrfToken},body:form,redirect:'error',signal:AbortSignal.timeout(15000)});
      assert.equal(res.status,expected);
      return res;
    };
    hr.write=async(...args)=>{await actualWrite(...args);throw new Error('SYNTHETIC_R3_LOST_COMMIT_ACK');};
    try {await lostUpload(500);} finally {hr.write=actualWrite;}
    const lostAttachment=await db.hrDocumentAttachment.findFirstOrThrow({where:{companyId:f.company.id,employeeId:f.legacy.id,version:2},include:{document:true}});
    assert.equal(await db.hrReplay.count({where:{companyId:f.company.id,requestId:lostKey}}),1);
    assert.equal((await readdir(dir)).filter(name=>/^[0-9a-f]{8}-/.test(name)).length,2);
    const recovered=(await (await lostUpload(201)).json() as {data:{id:string;version:number}}).data;
    assert.deepEqual(recovered,{id:lostAttachment.id,version:2});
    assert.equal(await db.hrDocumentAttachment.count({where:{companyId:f.company.id,employeeId:f.legacy.id}}),2);
    assert.equal((await readdir(dir)).filter(name=>/^[0-9a-f]{8}-/.test(name)).length,2);
    const recoveredBytes=await send(base,a.hr,documentPath+'/'+lostAttachment.id+'/download',200);
    assert.deepEqual(Buffer.from(await recoveredBytes.arrayBuffer()),bytes);
    assert.equal(await db.auditLog.count({where:downloadAudit}),baselineAudit+3);
    console.log('HR_R3_UPLOAD_LOST_COMMIT_CUSTODY_PASS');

    // A single real employment revision now interacts with the existing raw
    // attendance and disposable leave service. No leave balance/payroll inference.
    const attendance='/hr/projects/'+f.project.id+'/attendance/2026-11-16';
    const line={employeeId:f.legacy.id,workDate:'2026-11-20',startMinute:480,endMinute:720,workType:'Synthetic site work'};
    const draft=(await json(a.store,attendance,201,{requestId:randomUUID(),expectedVersion:0,action:'CREATE',lines:[line]})).data;
    const workflowCode='HR_R3_'+f.suffix;
    await db.approvalWorkflow.create({data:{companyId:f.company.id,workflowCode,entityType:'HR_WORK_REQUEST_REVISION',workflowName:'Synthetic leave integration',
      steps:{create:[{stepNo:1,stepName:'Foreman',stepRoles:{create:{roleId:a.foreman.role.id}}},{stepNo:2,stepName:'HR',stepRoles:{create:{roleId:a.hr.role.id}}}]}}});
    const scopeId=randomUUID();
    const svc=new SyntheticSiteLeaveService(db,new ApprovalService(db),new AuditService(db),{companyId:f.company.id,projectId:f.project.id,
      employeeId:f.legacy.id,workflowCode,kind:'LEAVE',worker:'SITE_WORKER',maker:{kind:'STORE',userId:a.store.user.id,roleId:a.store.role.id},
      checkers:[{kind:'FOREMAN',userId:a.foreman.user.id,roleId:a.foreman.role.id},{kind:'HR',userId:a.hr.user.id,roleId:a.hr.role.id}]});
    @Module({controllers:[Hr03SyntheticRequestController],providers:[{provide:HR03_SYNTHETIC_SCOPES,useValue:new Map([[scopeId,svc]])},
      {provide:SessionService,useValue:f.sessions},AuthGuard,CsrfGuard,PermissionGuard,AuthorizationService,Reflector]})
    class Round3RequestModule {}
    requestApp=await NestFactory.create(Round3RequestModule,{logger:false});
    const requestBase=await startApp(requestApp);
    const requestPath='/hr/request-scopes/'+scopeId+'/requests';
    const leave={requestId:randomUUID(),revisionId:randomUUID(),employeeId:f.legacy.id,expectedVersion:0,operation:'REQUEST',
      reason:'Synthetic leave evidence',leaveType:'SYNTHETIC',days:[{workDate:'2026-11-21',leavePortion:'FULL_DAY'}]};
    await send(requestBase,a.store,requestPath,201,leave);
    const decision='/hr/request-scopes/'+scopeId+'/revisions/'+leave.revisionId+'/decisions';
    await send(requestBase,a.foreman,decision,201,{expectedVersion:1,expectedStep:1,action:'APPROVE'});
    await send(requestBase,a.hr,decision,201,{expectedVersion:1,expectedStep:2,action:'APPROVE'});
    const priorLeave=await db.hrWorkRequestRevision.findUniqueOrThrow({where:{id:leave.revisionId}});
    await json(a.hr,employmentPath,201,{requestId:randomUUID(),expectedVersion:2,facts:hrFacts({projectId:f.project.id,endDate:'2026-11-20',reason:'Synthetic end date correction'})});
    const newLeave={...leave,requestId:randomUUID(),revisionId:randomUUID()};
    await send(requestBase,a.store,requestPath,404,newLeave);
    assert.equal(await db.hrWorkRequest.count({where:{id:newLeave.requestId}}),0);
    assert.deepEqual(await db.hrWorkRequestRevision.findUniqueOrThrow({where:{id:leave.revisionId}}),priorLeave);
    assert.equal((await db.approvalInstance.findUniqueOrThrow({where:{id:priorLeave.approvalInstanceId}})).approvalState,'APPROVED');
    const submit={requestId:randomUUID(),expectedVersion:1,action:'SUBMIT'};
    await json(a.store,attendance,409,submit);
    assert.equal(await db.hrAttendanceRevision.count({where:{batchId:draft.id}}),1);
    await json(a.store,attendance,201,{requestId:randomUUID(),expectedVersion:1,action:'EDIT',reason:'Rebind current employment',lines:[line]});
    await json(a.store,attendance,201,{requestId:randomUUID(),expectedVersion:2,action:'SUBMIT'});
    const evidence=await db.$transaction(tx=>readCurrentAttendanceEvidence(tx,{companyId:f.company.id,employeeId:f.legacy.id,sourceProjectId:f.project.id,workDate:line.workDate}));
    const newest=await db.hrEmploymentRevision.findFirstOrThrow({where:{companyId:f.company.id,employment:{employeeId:f.legacy.id}},orderBy:{version:'desc'}});
    assert.equal(evidence.length,1);assert.equal(evidence[0]!.employmentRevisionId,newest.id);assert.equal(evidence[0]!.recordedMinutes,240);
    assert.equal(evidence[0]!.version,3);assert.notEqual(priorLeave.employmentRevisionId,newest.id);
    console.log('HR_R3_ATTENDANCE_LEAVE_EMPLOYMENT_PIN_PASS');

    // Revoke the writer's actual session during a subsequent storage read.
    // A subsequent request using that original cookie must return 401.
    storage.read=async key=>{const encrypted=await read(key);await send(base,a.hr,'/auth/logout',204,{});return encrypted;};
    try {await send(base,a.hr,downloadPath,404);} finally {storage.read=read;}
    await send(base,a.hr,downloadPath,401);
    await send(base,a.hr,employmentPath,401,correction);
    assert.ok((await db.userSession.findUniqueOrThrow({where:{id:a.hr.session.sessionId}})).revokedAt);
    assert.equal(await db.auditLog.count({where:downloadAudit}),baselineAudit+3);
    assert.deepEqual(await financialCounts(),beforeFinancial);
    console.log('HR_R3_SESSION_REVOCATION_PASS');
    console.log('HR_R3_NATIVE_LIFECYCLE_PASS');
  } finally {
    try {await requestApp?.close();} finally {
      try {await app?.close();} finally {
        try {await db.$disconnect();} finally {
          for(const [key,value] of Object.entries(original)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
          await rm(dir,{recursive:true,force:true});
        }
      }
    }
  }
});
