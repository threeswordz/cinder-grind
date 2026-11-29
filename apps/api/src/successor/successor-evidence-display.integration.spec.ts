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

test('successor evidence display is authorized, current-source aware and never payable',async()=>{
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
   const requestId=randomUUID(),revisionId=randomUUID(),workDate='2026-11-20',zeroDate='2026-11-21',missingDate='2026-11-22';
   const request={requestId,revisionId,expectedVersion:0,employeeId:f.legacy.id,operation:'REQUEST',reason:'Synthetic overtime',days:[{workDate,requestedOvertimeMinutes:60},{workDate:zeroDate,requestedOvertimeMinutes:30},{workDate:missingDate,requestedOvertimeMinutes:15}]};
   const rev=root+'/revisions/'+revisionId,route=rev+'/actual-overtime-evidence';
   await call(a.pm,root+'/requests',201,request);
   const list=async(who:typeof a.hr,status=200)=>call(who,root+'/requests?requestId='+requestId,status);
   const projection=async(who:typeof a.hr)=>{
    const {data}=await list(who);
    const listing=data as {items:Array<{days:Array<{actualOvertimeMinutes:null}>;actualEvidence:Array<{workDate:string;capturedMinutes:number|null;status:string}>;version:number}>};
    assert.ok(listing.items.every(row=>row.days.every(d=>d.actualOvertimeMinutes===null)));
    return listing.items;
   };
   const expected=(date:string,status:string,minutes:number|null)=>({workDate:date,capturedMinutes:minutes,status});
   const pending=await projection(a.pm);assert.deepEqual(pending[0]!.actualEvidence,[workDate,zeroDate,missingDate].map(d=>expected(d,'NOT_AVAILABLE',null)));
   assert.equal((await projection(a.ben)).length,0);
   await call(a.hr,rev+'/decisions',201,{expectedVersion:1,expectedStep:1,action:'APPROVE'});
   await call(a.ben,rev+'/decisions',201,{expectedVersion:1,expectedStep:2,action:'APPROVE'});
   assert.deepEqual((await projection(a.pm))[0]!.actualEvidence,[workDate,zeroDate,missingDate].map(d=>expected(d,'NOT_CAPTURED',null)));
   const row={employeeId:f.legacy.id,workDate,startMinute:480,endMinute:1020,workType:'Synthetic site'};
   const attendanceRows=[row,{...row,workDate:zeroDate}];
   const storeAuth=await f.sessions.resolve(a.store.session.sessionToken);assert.ok(storeAuth);
   const hrAuth=await f.sessions.resolve(a.hr.session.sessionToken);assert.ok(hrAuth);
   await f.service.attendanceWrite(storeAuth,projectId,'2026-11-16',{requestId:randomUUID(),expectedVersion:0,action:'CREATE',lines:attendanceRows});
   await f.service.attendanceWrite(storeAuth,projectId,'2026-11-16',{requestId:randomUUID(),expectedVersion:1,action:'SUBMIT'});
   const source=(await db.$transaction(tx=>readCurrentAttendanceEvidence(tx,{companyId,employeeId:f.legacy.id,sourceProjectId:projectId,workDate}),{isolationLevel:'Serializable'}))[0];assert.ok(source);
   await call(a.pm,route,201,{evidenceId:randomUUID(),workDate,selections:[{lineId:source.lineId,startMinute:960,endMinute:1020}]});
   await call(a.pm,route,201,{evidenceId:randomUUID(),workDate:zeroDate,selections:[]});
   const current=[expected(workDate,'CURRENT_SOURCE',60),expected(zeroDate,'CURRENT_SOURCE',0),expected(missingDate,'NOT_CAPTURED',null)];
   for(const actor of [a.pm,a.hr,a.ben])assert.deepEqual((await projection(actor))[0]!.actualEvidence,current);
   await list(a.outsider,404);await list(a.otherAdmin,404);
   await f.service.attendanceWrite(hrAuth,projectId,'2026-11-16',{requestId:randomUUID(),expectedVersion:2,action:'HR_CORRECT',reason:'Synthetic display stale source',lines:attendanceRows},companyId);
   const stale=[expected(workDate,'STALE_SOURCE',60),expected(zeroDate,'STALE_SOURCE',0),expected(missingDate,'NOT_CAPTURED',null)];
   assert.deepEqual((await projection(a.pm))[0]!.actualEvidence,stale);
   const newer=randomUUID();
   await call(a.pm,root+'/requests',201,{...request,revisionId:newer,expectedVersion:1,operation:'CORRECTION'});
   const history=await projection(a.pm);
   assert.equal(history[0]!.version,2);
   assert.deepEqual(history[0]!.actualEvidence,[workDate,zeroDate,missingDate].map(d=>expected(d,'NOT_AVAILABLE',null)));
   assert.deepEqual(history[1]!.actualEvidence,[expected(workDate,'HISTORICAL_REQUEST',60),expected(zeroDate,'HISTORICAL_REQUEST',0),expected(missingDate,'NOT_AVAILABLE',null)]);
   const member=await db.projectMember.findFirstOrThrow({where:{projectId,employeeId:a.pm.employee!.id}});
   await db.projectMember.update({where:{id:member.id},data:{isActive:false}});
   await list(a.pm,404);
   assert.deepEqual(await financial(),before);
   console.log('SUCCESSOR_EVIDENCE_DISPLAY_HTTP_PASS');
  }finally{await app.close();}
 }finally{
  await db.$disconnect();await rm(dir,{recursive:true,force:true});
  for(const [key,value] of Object.entries(saved)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
 }
});
