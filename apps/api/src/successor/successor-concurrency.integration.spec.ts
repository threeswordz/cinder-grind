import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {NestFactory} from '@nestjs/core';
import {PrismaService} from '../prisma/prisma.service';
import {ApprovalService} from '../approval/approval.service';
import {AuditService} from '../audit/audit.service';
import {ProblemDetailsFilter} from '../common/problem-details.filter';
import {securityHeadersMiddleware} from '../common/security-headers';
import {hrFixture,hrFacts} from '../hr/hr-test-fixture';
import {readCurrentAttendanceEvidence} from '../hr/attendance-evidence';
import {SyntheticSiteLeaveService} from '../hr/requests/synthetic-site-leave.service';
import {SyntheticLedgerService} from '../accounting/synthetic-ledger.service';
import {successorDisposableModule} from './successor-disposable.module';

test('successor remaining concurrent capture, source tamper and scope denial',async()=>{
 assert.equal(process.env.NODE_ENV,'test');
 const dir=await mkdtemp(path.join(tmpdir(),'successor-integration-'));
 const saved={HR_PRIVATE_KEYS:process.env.HR_PRIVATE_KEYS,HR_PRIVATE_ACTIVE_KEY_ID:process.env.HR_PRIVATE_ACTIVE_KEY_ID,STORAGE_ROOT:process.env.STORAGE_ROOT};
 process.env.HR_PRIVATE_KEYS=JSON.stringify({test1:randomBytes(32).toString('base64')});
 process.env.HR_PRIVATE_ACTIVE_KEY_ID='test1';process.env.STORAGE_ROOT=dir;
 const db=new PrismaService();await db.$connect();
 try{
  const f=await hrFixture(db),a=f.actors,companyId=f.company.id,projectId=f.project.id;
  const grant=async(who:typeof a.hr,code:string)=>{
   const p=await db.permission.upsert({where:{permissionCode:code},create:{permissionCode:code,moduleCode:code.startsWith('accounting.')?'accounting':'hr'},update:{}});
   await db.rolePermission.create({data:{roleId:who.role.id,permissionId:p.id}});
  };
  for(const [who,code] of [[a.pm,'hr.request.synthetic.make'],[a.hr,'hr.request.synthetic.review'],[a.ben,'hr.request.synthetic.review'],[a.store,'hr.attendance.site.manage'],[a.store,'hr.attendance.site.view'],[a.hr,'hr.attendance.correct'],[a.hr,'hr.attendance.review'],[a.porn,'accounting.synthetic.view']] as const)await grant(who,code);
  await f.service.employment(a.hr.auth,companyId,f.legacy.id,{requestId:randomUUID(),expectedVersion:0,facts:hrFacts({projectId})});
  const workflowCode='INTEGRATED_OT_'+f.suffix;
  await db.approvalWorkflow.create({data:{companyId,workflowCode,entityType:'HR_WORK_REQUEST_REVISION',workflowName:'Synthetic integrated OT',steps:{create:[
   {stepNo:1,stepName:'HR',stepRoles:{create:{roleId:a.hr.role.id}}},
   {stepNo:2,stepName:'Ben',stepRoles:{create:{roleId:a.ben.role.id}}},
  ]}}});
  const audit=new AuditService(db),hr=new SyntheticSiteLeaveService(db,new ApprovalService(db),audit,{companyId,projectId,employeeId:f.legacy.id,workflowCode,kind:'OVERTIME',worker:'SITE_WORKER',
   maker:{kind:'PM',userId:a.pm.user.id,roleId:a.pm.role.id},checkers:[{kind:'HR',userId:a.hr.user.id,roleId:a.hr.role.id},{kind:'BEN',userId:a.ben.user.id,roleId:a.ben.role.id}],allowActualOvertimeEvidence:true});
  const hrId=randomUUID(),glId=randomUUID(),gl=new SyntheticLedgerService(db,audit,{companyId,ruleRevisionId:randomUUID()});
  const app=await NestFactory.create(successorDisposableModule(f.sessions,new Map([[hrId,hr]]),new Map([[glId,gl]])),{logger:false});
  try{
   app.setGlobalPrefix('api/v1');app.use(securityHeadersMiddleware(false));app.useGlobalFilters(new ProblemDetailsFilter());
   await app.listen(0,'127.0.0.1');
   const base=await app.getUrl()+'/api/v1';
   const call=async(who:typeof a.hr|undefined,route:string,status:number,body?:unknown,csrf=true)=>{
    const res=await fetch(base+route,{method:body===undefined?'GET':'POST',headers:{
     ...(who?{Cookie:'erp_session='+who.session.sessionToken}:{}),...(who&&csrf?{'x-csrf-token':who.session.csrfToken}:{}),
     ...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    assert.equal(res.status,status,await res.clone().text());
    if(status===200||status===201)assert.equal(res.headers.get('cache-control'),'private, no-store');
    return await res.json() as {data?:unknown};
   };
   const financial=()=>Promise.all([db.payment.count(),db.directCostPosting.count(),db.stockTransaction.count(),db.glJournal.count()]);
   const before=await financial();
   const root='/hr/request-scopes/'+hrId,glRoot='/accounting/synthetic-scopes/'+glId;
   const requestId=randomUUID(),revisionId=randomUUID(),workDate='2026-11-20',zeroDate='2026-11-21',allocationDate='2026-11-22';
   const request={requestId,revisionId,expectedVersion:0,employeeId:f.legacy.id,operation:'REQUEST',reason:'Synthetic overtime',days:[{workDate,requestedOvertimeMinutes:60},{workDate:zeroDate,requestedOvertimeMinutes:30},{workDate:allocationDate,requestedOvertimeMinutes:30}]};
   const rev=root+'/revisions/'+revisionId,route=rev+'/actual-overtime-evidence';
   await call(a.pm,root+'/requests',201,request);
   await call(a.hr,rev+'/decisions',201,{expectedVersion:1,expectedStep:1,action:'APPROVE'});
   await call(a.ben,rev+'/decisions',201,{expectedVersion:1,expectedStep:2,action:'APPROVE'});
   const row={employeeId:f.legacy.id,workDate,startMinute:480,endMinute:1020,workType:'Synthetic site'};
   const allocation=await db.hrAttendanceAllocation.create({data:{sourceCompanyId:companyId,sourceProjectId:projectId,targetCompanyId:f.other.id,targetProjectId:f.foreignProject.id,validFrom:new Date('2026-11-16'),validThrough:new Date('2026-11-30'),authorizationReference:'Synthetic cross-company assignment'}});
   const attendanceRows=[row,{...row,workDate:zeroDate},{...row,workDate:allocationDate,allocationId:allocation.id}];
   const storeAuth=await f.sessions.resolve(a.store.session.sessionToken);assert.ok(storeAuth);
   const hrAuth=await f.sessions.resolve(a.hr.session.sessionToken);assert.ok(hrAuth);
   await f.service.attendanceWrite(storeAuth,projectId,'2026-11-16',{requestId:randomUUID(),expectedVersion:0,action:'CREATE',lines:attendanceRows});
   await f.service.attendanceWrite(storeAuth,projectId,'2026-11-16',{requestId:randomUUID(),expectedVersion:1,action:'SUBMIT'});
   const read=(day=workDate)=>db.$transaction(tx=>readCurrentAttendanceEvidence(tx,{companyId,employeeId:f.legacy.id,sourceProjectId:projectId,workDate:day}),{isolationLevel:'Serializable'});
   const source=(await read())[0];assert.ok(source);

   // An allocated source is real and current, but deliberately not eligible for
   // this bounded same-site evidence path, even with an explicit zero selection.
   const allocated=(await read(allocationDate))[0];assert.ok(allocated);assert.equal(allocated.workCompanyId,f.other.id);
   await call(a.pm,route,409,{evidenceId:randomUUID(),workDate:allocationDate,selections:[]});
   // Client cannot provide its own scope or source facts.
   await call(a.pm,route,422,{evidenceId:randomUUID(),workDate,selections:[],companyId:f.other.id});
   await call(a.pm,'/hr/request-scopes/'+randomUUID()+'/revisions/'+revisionId+'/actual-overtime-evidence',404,{evidenceId:randomUUID(),workDate,selections:[]});
   await call(a.pm,root+'/revisions/'+randomUUID()+'/actual-overtime-evidence',404,{evidenceId:randomUUID(),workDate,selections:[]});
   // Same capability but not the pinned maker; no foreign Company discovery.
   await grant(a.otherAdmin,'hr.request.synthetic.make');
   await call(a.otherAdmin,route,404,{evidenceId:randomUUID(),workDate,selections:[]});
   const office=new SyntheticSiteLeaveService(db,new ApprovalService(db),audit,{companyId,projectId:null,employeeId:f.legacy.id,workflowCode,kind:'OVERTIME',worker:'OFFICE',
    maker:{kind:'SELF',userId:a.pm.user.id,roleId:a.pm.role.id},checkers:[{kind:'HR',userId:a.hr.user.id,roleId:a.hr.role.id},{kind:'BEN',userId:a.ben.user.id,roleId:a.ben.role.id}],allowActualOvertimeEvidence:true});
   await assert.rejects(office.captureActualOvertime(a.pm.auth,revisionId,{evidenceId:randomUUID(),workDate,selections:[]}),{status:404});
   const pin={batchId:source.batchId,revisionId:source.revisionId,version:source.version,lineId:source.lineId};
   const interval={...pin,startMinute:960,endMinute:1020};
   const raw={id:randomUUID(),companyId,revisionId,workDate:new Date(workDate),actorUserId:a.pm.user.id,requestedMinutes:60,actualMinutes:60,attendancePins:[pin],selectedIntervals:[interval]};
   for(const altered of [
    {...raw,actualMinutes:59},
    {...raw,attendancePins:[{...pin,lineId:randomUUID()}]},
    {...raw,selectedIntervals:[{...interval,endMinute:1021}]},
    {...raw,actorUserId:a.ben.user.id},
    {...raw,companyId:f.other.id},
   ])await assert.rejects(db.hrActualOvertimeEvidence.create({data:altered}));
   assert.equal(await db.hrActualOvertimeEvidence.count({where:{revisionId}}),0);
   // Real concurrent HTTP requests for one immutable day: one durable row/audit.
   const concurrent={evidenceId:randomUUID(),workDate:zeroDate,selections:[]};
   const post=async(body:unknown)=>{
    const res=await fetch(base+route,{method:'POST',headers:{Cookie:'erp_session='+a.pm.session.sessionToken,'x-csrf-token':a.pm.session.csrfToken,'Content-Type':'application/json'},body:JSON.stringify(body)});
    const bodyText=await res.text();assert.ok([201,409].includes(res.status),bodyText);return {status:res.status,body:bodyText};
   };
   const duplicates=await Promise.all([post(concurrent),post(concurrent)]);
   assert.ok(duplicates.some(x=>x.status===201));
   assert.equal(await db.hrActualOvertimeEvidence.count({where:{revisionId,workDate:new Date(zeroDate)}}),1);
   assert.equal(await db.auditLog.count({where:{entityType:'HR_ACTUAL_OVERTIME_EVIDENCE',entityId:concurrent.evidenceId}}),1);
   // Concurrent canonical correction and capture: either serialization order is
   // valid, but never a mixed snapshot or stale-source success after correction.
   const capture={evidenceId:randomUUID(),workDate,selections:[{lineId:source.lineId,startMinute:960,endMinute:1020}]};
   const correction={requestId:randomUUID(),expectedVersion:2,action:'HR_CORRECT',reason:'Synthetic concurrent correction',lines:attendanceRows};
   const [result,corrected]=await Promise.all([post(capture),f.service.attendanceWrite(hrAuth,projectId,'2026-11-16',correction,companyId)]);
   assert.equal(corrected.version,3);
   const current=(await read())[0];assert.ok(current);assert.equal(current.version,3);assert.notEqual(current.lineId,source.lineId);
   const persisted=await db.hrActualOvertimeEvidence.findUnique({where:{id:capture.evidenceId}});
   if(result.status===201){assert.ok(persisted);assert.equal(persisted.actualMinutes,60);assert.deepEqual(persisted.attendancePins,[pin]);}
   else assert.equal(persisted,null);
   await call(a.pm,route,409,capture);
   assert.equal(await db.auditLog.count({where:{entityType:'HR_ACTUAL_OVERTIME_EVIDENCE',entityId:capture.evidenceId}}),persisted?1:0);
   const member=await db.projectMember.findFirstOrThrow({where:{projectId,employeeId:a.pm.employee!.id}});
   await db.projectMember.update({where:{id:member.id},data:{isActive:false}});
   await call(a.pm,route,404,concurrent);
   assert.deepEqual(await financial(),before);
   // A nonempty successor GL record is required for recovery readback. This is
   // only a synthetic chart entry, no journal or operational posting.
   await db.glAccount.create({data:{companyId,code:'RECOVERY-SYNTHETIC',name:'Synthetic recovery chart',accountType:'ASSET'}});
   console.log('SUCCESSOR_CONCURRENCY_DENIAL_PASS captureStatus='+result.status);
  }finally{await app.close();}
 }finally{
  await db.$disconnect();await rm(dir,{recursive:true,force:true});
  for(const [key,value] of Object.entries(saved)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
 }
});
