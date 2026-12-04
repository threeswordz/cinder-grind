import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import test from 'node:test';

// Owned hosted loopback stage only; never a retained database or actual HR grant.
const identity=process.env.HR_PAYROLL_FIXTURE_IDENTITY??'';
assert.ok(process.env.NODE_ENV==='test'&&process.env.HR_PAYROLL_NATIVE_TEST==='YES'&&/^[a-f0-9]{32}$/.test(identity),'HR_PAYROLL_NATIVE_NOT_ADMITTED');
const name='erp_hr_payroll_r15_'+identity;
let url;
try{url=new URL(process.env.DATABASE_URL??'');}catch{throw Error('HR_PAYROLL_NATIVE_URL_HOLD');}
assert.ok(url.protocol==='postgresql:'&&url.hostname==='127.0.0.1'&&url.port==='55432'&&url.username==='erp_ci'&&url.password&&url.pathname==='/'+name&&url.search==='?schema=public'&&!url.hash&&process.env.DATABASE_URL===process.env.HR_PAYROLL_FIXTURE_DATABASE_URL,'HR_PAYROLL_NATIVE_URL_HOLD');
assert.ok(!process.env.DIRECT_URL&&!process.env.XP_MIGRATION_DATABASE_URL,'HR_PAYROLL_NATIVE_EXTRA_URL_HOLD');
assert.ok(process.env.ERP_PG_EXPECTED_DB===name&&process.env.ERP_PG_EXPECTED_ID===identity,'HR_PAYROLL_NATIVE_RUNNER_HOLD');
const require=createRequire(new URL('../../package.json',import.meta.url));
const {PrismaClient}=require('@prisma/client');
const {createOwnedCompanyPeriodPayrollReadinessWorkflow:create}=require('../../dist/hr/hr-payroll-canonical-source.js');
const date=s=>new Date(s+'T00:00:00.000Z');
const start='2026-12-01',day=date(start);
const flags={sourceCompletenessConfirmed:false,calculationAuthorized:false,exportAuthorized:false,postingAuthorized:false};
const receipt=id=>({state:'SYNTHETIC_SOURCE_SNAPSHOT',requestId:id,...flags});
const db=new PrismaClient();
async function admit(tx){
 const rows=await tx.$queryRaw`SELECT current_database() AS name,current_user AS role,current_setting('erp_ci.identity',true) AS identity,current_setting('server_version_num') AS version,host(inet_server_addr()) AS host,inet_server_port() AS port`;
 assert.deepEqual(rows,[{name,role:'erp_ci',identity,version:'170011',host:'127.0.0.1',port:55432}],'HR_PAYROLL_NATIVE_IDENTITY_HOLD');
}

test('owned PostgreSQL canonical HR period source journey, read-only custody and denial',async()=>{
 let workflow,writeProbe;
 try{
  await admit(db);
  assert.equal(await db.company.count(),0,'HR_PAYROLL_NATIVE_NOT_EMPTY');
  assert.equal(await db.user.count(),0,'HR_PAYROLL_NATIVE_NOT_EMPTY');
  assert.equal(await db.employee.count(),0,'HR_PAYROLL_NATIVE_NOT_EMPTY');
  const f=await db.$transaction(async tx=>{
   await admit(tx);
   assert.equal(await tx.company.count(),0,'HR_PAYROLL_NATIVE_NOT_EMPTY');
   assert.equal(await tx.user.count(),0,'HR_PAYROLL_NATIVE_NOT_EMPTY');
   assert.equal(await tx.employee.count(),0,'HR_PAYROLL_NATIVE_NOT_EMPTY');
   const company=await tx.company.create({data:{companyCode:'HR-R15-A',companyName:'Synthetic A'}});
   const foreign=await tx.company.create({data:{companyCode:'HR-R15-B',companyName:'Synthetic B'}});
   const actor=await tx.user.create({data:{companyId:company.id,email:'hr-r15@example.invalid',displayName:'Synthetic actor',passwordHash:'not-used'}});
   const outsider=await tx.user.create({data:{companyId:foreign.id,email:'hr-r15@example.invalid',displayName:'Synthetic outsider',passwordHash:'not-used'}});
   const customer=await tx.customer.create({data:{companyId:company.id,customerCode:'HR-R15-C',customerName:'Synthetic customer'}});
   const project=await tx.project.create({data:{companyId:company.id,customerId:customer.id,projectCode:'HR-R15-P',projectName:'Synthetic site',contractValue:'1',plannedStartDate:date('2026-01-01'),plannedCompletionDate:date('2027-01-01')}});
   const approvalWorkflow=await tx.approvalWorkflow.create({data:{companyId:company.id,workflowCode:'HR-R15',entityType:'HR_WORK_REQUEST_REVISION',workflowName:'Synthetic source workflow'}});
   const employee=async(code,projectId,withEmployment=true,isActive=true)=>{
    const e=await tx.employee.create({data:{companyId:company.id,employeeCode:code,employeeName:'Synthetic private '+code,isActive}});
    if(!withEmployment)return {id:e.id};
    const h=await tx.hrEmployment.create({data:{companyId:company.id,employeeId:e.id,currentVersion:1}});
    const r=await tx.hrEmploymentRevision.create({data:{companyId:company.id,employmentId:h.id,version:1,payBasis:'MONTHLY',employmentForm:'PERMANENT',siteKind:projectId===null?'OFFICE':'SITE',projectId,startDate:date('2026-01-01'),ciphertext:'synthetic opaque fixture only',actorUserId:actor.id}});
    return {id:e.id,employmentId:h.id,revisionId:r.id};
   };
   const ot=await employee('OT',project.id),leave=await employee('LEAVE',null),attendance=await employee('ATTENDANCE',null),missing=await employee('MISSING',null,false,false);
   const foreignEmployee=await tx.employee.create({data:{companyId:foreign.id,employeeCode:'FOREIGN',employeeName:'Synthetic foreign'}});
   // Existing historical pin remains observed even with a later recorded date window.
   await tx.hrEmploymentRevision.create({data:{companyId:company.id,employmentId:ot.employmentId,version:2,payBasis:'MONTHLY',employmentForm:'PERMANENT',siteKind:'SITE',projectId:project.id,startDate:date('2026-12-10'),ciphertext:'synthetic opaque successor',actorUserId:actor.id}});
   await tx.hrEmployment.update({where:{id:ot.employmentId},data:{currentVersion:2}});
   async function line(e,projectId){
    const batch=await tx.hrAttendanceBatch.create({data:{companyId:company.id,projectId,scopeKey:projectId??'OFFICE',periodStart:day,currentVersion:2}});
    await tx.hrAttendanceRevision.create({data:{companyId:company.id,batchId:batch.id,version:1,state:'DRAFT',action:'EDIT',actorUserId:actor.id}});
    const rev=await tx.hrAttendanceRevision.create({data:{companyId:company.id,batchId:batch.id,version:2,state:'SUBMITTED',action:'SUBMIT',actorUserId:actor.id}});
    const l=await tx.hrAttendanceLine.create({data:{companyId:company.id,revisionId:rev.id,employeeId:e.id,employmentRevisionId:e.revisionId,workDate:day,startMinute:900,endMinute:1080,workType:'synthetic'}});
    return {batchId:batch.id,revisionId:rev.id,version:2,lineId:l.id};
   }
   const pin=await line(ot,project.id);await line(attendance,null);
   async function request(e,kind,projectId){
    const q=await tx.hrWorkRequest.create({data:{companyId:company.id,employeeId:e.id,kind,currentVersion:1}}),id=randomUUID();
    const a=await tx.approvalInstance.create({data:{companyId:company.id,approvalWorkflowId:approvalWorkflow.id,entityType:'HR_WORK_REQUEST_REVISION',entityId:id,currentStepNo:1,approvalState:'APPROVED'}});
    await tx.hrWorkRequestRevision.create({data:{id,companyId:company.id,requestId:q.id,version:1,operation:'REQUEST',employmentRevisionId:e.revisionId,projectId,makerUserId:actor.id,approvalInstanceId:a.id,leaveType:kind==='LEAVE'?'synthetic':null,reason:'synthetic private reason'}});
    await tx.hrWorkRequestDay.create({data:{companyId:company.id,revisionId:id,workDate:day,leavePortion:kind==='LEAVE'?'HALF_PM':null,requestedOvertimeMinutes:kind==='OVERTIME'?90:null}});
    return {requestId:q.id,revisionId:id};
   }
   const o=await request(ot,'OVERTIME',project.id),l=await request(leave,'LEAVE',null);
   await tx.hrActualOvertimeEvidence.create({data:{companyId:company.id,revisionId:o.revisionId,workDate:day,actorUserId:actor.id,requestedMinutes:90,actualMinutes:0,attendancePins:[pin],selectedIntervals:[]}});
   return {company,foreign,actor,outsider,project,approvalWorkflow,ot,leave,attendance,missing,foreignEmployee,l};
  },{isolationLevel:'Serializable',timeout:30000});
  // Explicit synthetic fixture authority, backed by same-transaction actor and employee readback.
  // Not an approved payroll role/category matrix or session/grant proof.
  const employees=new Set([f.ot.id,f.leave.id,f.attendance.id,f.missing.id]);
  const allowed=new Map([[f.ot.id,f.project.id],[f.leave.id,null],[f.attendance.id,null]]);
  let denied=null,companyChecks=0,employeeChecks=0,memberChecks=0;
  async function company(tx,actorId,s){companyChecks++;return actorId===f.actor.id&&s.companyId===f.company.id&&!!await tx.user.findFirst({where:{id:actorId,companyId:s.companyId,isActive:true},select:{id:true}});}
  async function employee(tx,actorId,s){employeeChecks++;return actorId===f.actor.id&&s.companyId===f.company.id&&employees.has(s.employeeId)&&!!await tx.employee.findFirst({where:{id:s.employeeId,companyId:s.companyId},select:{id:true}});}
  async function member(tx,actorId,s){memberChecks++;return await employee(tx,actorId,s)&&s.employeeId!==denied&&allowed.has(s.employeeId)&&allowed.get(s.employeeId)===s.projectId;}
  const command={requestId:randomUUID(),actorId:f.actor.id,scope:{companyId:f.company.id},periodStart:start};
  workflow=create(db,identity,company,employee,member);
  assert.deepEqual(await workflow.capture(command),receipt(command.requestId));
  assert.deepEqual(await workflow.verify(command),{...receipt(command.requestId),state:'SYNTHETIC_SOURCE_VERIFIED'});
  assert.ok(companyChecks>=4&&employeeChecks>0&&memberChecks>0);
  const detailChecks=employeeChecks;
  assert.equal((await workflow.verify({...command,actorId:f.outsider.id})).reason,'PAYROLL_READINESS_DENIED');
  assert.equal((await workflow.verify({...command,scope:{companyId:f.foreign.id}})).reason,'PAYROLL_READINESS_DENIED');
  assert.equal(employeeChecks,detailChecks);
  denied=f.leave.id;
  for(const requestId of [command.requestId,randomUUID()])for(const op of ['capture','verify'])assert.equal((await workflow[op]({...command,requestId})).reason,'PAYROLL_READINESS_DENIED');
  denied=null;
  // Database-enforced read-only, not a mock transaction failure.
  let writeError;
  writeProbe=create(db,identity,async(tx,actorId,s)=>{
   try{await tx.employee.updateMany({where:{id:f.missing.id},data:{employeeName:'MUST NOT WRITE'}});}catch(e){writeError=e;throw e;}
   return company(tx,actorId,s);
  },employee,member);
  const probe={...command,requestId:randomUUID()};
  assert.equal((await writeProbe.capture(probe)).reason,'PAYROLL_READINESS_TRANSACTION_HOLD');
  assert.ok(writeError,'expected database write rejection');
  assert.equal((await db.employee.findUnique({where:{id:f.missing.id}})).employeeName,'Synthetic private MISSING');
  // Reuse the same custody instance after a failing transaction: no receipt may escape.
  writeProbe.close();
  let fail=true;
  writeProbe=create(db,identity,async(tx,actorId,s)=>{
   if(fail){fail=false;await tx.$queryRaw`SELECT 1/0`;}
   return company(tx,actorId,s);
  },employee,member);
  assert.equal((await writeProbe.capture(probe)).reason,'PAYROLL_READINESS_TRANSACTION_HOLD');
  assert.equal((await writeProbe.verify(probe)).reason,'PAYROLL_READINESS_RECEIPT_UNAVAILABLE');
  // Real successor leave revision; do not mutate immutable existing evidence.
  await db.$transaction(async tx=>{
   await admit(tx);const id=randomUUID();
   const a=await tx.approvalInstance.create({data:{companyId:f.company.id,approvalWorkflowId:f.approvalWorkflow.id,entityType:'HR_WORK_REQUEST_REVISION',entityId:id,currentStepNo:1,approvalState:'RETURNED'}});
   await tx.hrWorkRequestRevision.create({data:{id,companyId:f.company.id,requestId:f.l.requestId,version:2,operation:'CORRECTION',employmentRevisionId:f.leave.revisionId,projectId:null,makerUserId:f.actor.id,approvalInstanceId:a.id,leaveType:'synthetic',reason:'synthetic correction'}});
   await tx.hrWorkRequestDay.create({data:{companyId:f.company.id,revisionId:id,workDate:day,leavePortion:'HALF_AM'}});
   await tx.hrWorkRequest.update({where:{id:f.l.requestId},data:{currentVersion:2}});
  },{isolationLevel:'Serializable'});
  assert.equal((await workflow.verify(command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
  assert.equal((await workflow.capture(command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
  const replacement={...command,requestId:randomUUID()};assert.deepEqual(await workflow.capture(replacement),receipt(replacement.requestId));
  assert.equal(await db.company.count(),2);assert.equal(await db.employee.count(),5);assert.equal(await db.hrActualOvertimeEvidence.count(),1);
  console.log('HR_PAYROLL_R15_OWNED_PERIOD_NATIVE_PASS');
 }finally{try{writeProbe?.close();workflow?.close();}finally{await db.$disconnect();}}
});
