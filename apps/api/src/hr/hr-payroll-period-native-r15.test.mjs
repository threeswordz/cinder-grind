import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {captureAllowanceSnapshot,assertAllowanceSnapshotUpgrade} from '../../../../deploy/uat/hr-allowance-upgrade-evidence.mjs';
import {verifyAllowanceCandidateSource} from '../../../../deploy/release-candidate/hr-allowance-release-contract.mjs';
import {glOperationalUpgradeLayer,verifyGlOperationalHistoricalIncrement} from '../../../../deploy/release-candidate/gl-operational-release-contract.mjs';
import {businessCatalog,businessUpgradeLayer,verifyBusinessHistoricalIncrement} from '../../../../deploy/release-candidate/business-functions-release-contract.mjs';
import {projectAccessUpgradeLayer,verifyProjectAccessHistoricalIncrement} from '../../../../deploy/release-candidate/project-access-release-contract.mjs';
import {siteChangeCatalog,siteChangeUpgradeLayer,verifySiteChangeHistoricalIncrement} from '../../../../deploy/release-candidate/site-change-release-contract.mjs';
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
const {
 createOwnedCompanyPeriodPayrollReadinessWorkflow:create,
 createOwnedCompanyPayrollAttendanceHoldReview,
 createOwnedCompanyPayrollLedgerReview,
 saveCurrentSyntheticPayrollJournalDraft,recoverCurrentSyntheticPayrollJournalDraft,
 createOwnedMonthlyAllowanceCalculation,createOwnedMonthlyAllowanceBatchCalculation,
 readSyntheticCompanyPayrollPeriodSources,
}=require('./dist/hr/hr-payroll-canonical-source.js');
const {HrPrivateCrypto}=require('./dist/hr/hr-private-crypto.js');
const {createOwnedMonthlyAllowanceAuthoring,createOwnedMonthlyAllowanceBatchAuthoring,createOwnedMonthlyAllowanceBatchChecker}=require('./dist/hr/hr-payroll-allowance-authoring.js');
const {ApprovalService}=require('./dist/approval/approval.service.js');
const {readSyntheticTcjCalendar}=require('./dist/hr/hr-payroll-tcj-calendar.js');
const {reconcileSyntheticPayrollCostAttributions,reconcileSyntheticPayrollLedgerReview,rehearseSyntheticPayrollCostSources}=require('./dist/hr/hr-payroll-cost-rehearsal.js');
const date=s=>new Date(s+'T00:00:00.000Z');
const start='2026-12-01',day=date(start);
const flags={sourceCompletenessConfirmed:false,calculationAuthorized:false,exportAuthorized:false,postingAuthorized:false};
const receipt=id=>({state:'SYNTHETIC_SOURCE_SNAPSHOT',requestId:id,...flags});
const db=new PrismaClient();
async function admit(tx,expectedIdentity=identity){
 const rows=await tx.$queryRaw`SELECT current_database() AS name,current_user AS role,current_setting('erp_ci.identity',true) AS identity,current_setting('server_version_num') AS version,host(inet_server_addr()) AS host,inet_server_port() AS port`;
 assert.deepEqual(rows,[{name:'erp_hr_payroll_r15_'+expectedIdentity,role:'erp_ci',identity:expectedIdentity,version:'170011',host:'127.0.0.1',port:55432}],'HR_PAYROLL_NATIVE_IDENTITY_HOLD');
}

test('owned PostgreSQL canonical HR period source journey, read-only custody and denial',async()=>{
 let workflow,writeProbe,calendarWorkflow,pairedWorkflow;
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
   const company=await tx.company.create({data:{companyCode:'TCJ',companyName:'Synthetic TCJ'}});
   const foreign=await tx.company.create({data:{companyCode:'MKE',companyName:'Synthetic MKE'}});
   const actor=await tx.user.create({data:{companyId:company.id,email:'hr-r15@example.invalid',displayName:'Synthetic actor',passwordHash:'not-used'}});
   const outsider=await tx.user.create({data:{companyId:foreign.id,email:'hr-r15@example.invalid',displayName:'Synthetic outsider',passwordHash:'not-used'}});
   const customer=await tx.customer.create({data:{companyId:company.id,customerCode:'HR-R15-C',customerName:'Synthetic customer'}});
   const project=await tx.project.create({data:{companyId:company.id,customerId:customer.id,projectCode:'HR-R15-P',projectName:'Synthetic site',contractValue:'1',plannedStartDate:date('2026-01-01'),plannedCompletionDate:date('2027-01-01')}});
   const approvalWorkflow=await tx.approvalWorkflow.create({data:{companyId:company.id,workflowCode:'HR-R15',entityType:'HR_WORK_REQUEST_REVISION',workflowName:'Synthetic source workflow'}});
   const checker=await tx.user.create({data:{companyId:company.id,email:'hr-r15-checker@example.invalid',displayName:'Synthetic independent checker',passwordHash:'not-used'}});
   const checkerRole=await tx.role.create({data:{companyId:company.id,roleCode:'HR_R15_SYNTHETIC_CHECKER',roleName:'Synthetic checker'}});
   await tx.userRole.create({data:{companyId:company.id,userId:checker.id,roleId:checkerRole.id}});
   const step=await tx.approvalStep.create({data:{approvalWorkflowId:approvalWorkflow.id,stepNo:1,stepName:'Synthetic source approval',requiredApprovals:1}});
   await tx.approvalStepRole.create({data:{approvalStepId:step.id,roleId:checkerRole.id}});
   const employee=async(code,projectId,withEmployment=true,isActive=true)=>{
    const e=await tx.employee.create({data:{companyId:company.id,employeeCode:code,employeeName:'Synthetic private '+code,isActive}});
    if(!withEmployment)return {id:e.id};
    const h=await tx.hrEmployment.create({data:{companyId:company.id,employeeId:e.id,currentVersion:0}});
    const r=await tx.hrEmploymentRevision.create({data:{companyId:company.id,employmentId:h.id,version:1,payBasis:'MONTHLY',employmentForm:'PERMANENT',siteKind:projectId===null?'OFFICE':'SITE',projectId,startDate:date('2026-01-01'),ciphertext:'synthetic opaque fixture only',actorUserId:actor.id}});
    await tx.hrEmployment.update({where:{id:h.id},data:{currentVersion:1}});
    return {id:e.id,employmentId:h.id,revisionId:r.id};
   };
   const ot=await employee('OT',project.id),leave=await employee('LEAVE',null),attendance=await employee('ATTENDANCE',null),missing=await employee('MISSING',null,false,false);
   const foreignEmployee=await tx.employee.create({data:{companyId:foreign.id,employeeCode:'FOREIGN',employeeName:'Synthetic foreign'}});
   // Existing historical pin remains observed even with a later recorded date window.
   await tx.hrEmploymentRevision.create({data:{companyId:company.id,employmentId:ot.employmentId,version:2,payBasis:'MONTHLY',employmentForm:'PERMANENT',siteKind:'SITE',projectId:project.id,startDate:date('2026-12-10'),ciphertext:'synthetic opaque successor',actorUserId:actor.id}});
   await tx.hrEmployment.update({where:{id:ot.employmentId},data:{currentVersion:2}});
   async function line(e,projectId){
    const batch=await tx.hrAttendanceBatch.create({data:{companyId:company.id,projectId,scopeKey:projectId??'OFFICE',periodStart:day,currentVersion:0}});
    const facts={companyId:company.id,employeeId:e.id,employmentRevisionId:e.revisionId,workDate:day,startMinute:900,endMinute:1080,workType:'synthetic'};
    if(projectId!==null){
     const draft=await tx.hrAttendanceRevision.create({data:{companyId:company.id,batchId:batch.id,version:1,state:'DRAFT',action:'CREATE',actorUserId:actor.id}});
     await tx.hrAttendanceLine.create({data:{...facts,revisionId:draft.id}});
     await tx.hrAttendanceBatch.update({where:{id:batch.id},data:{currentVersion:1}});
    }
    const version=projectId===null?1:2;
    const rev=await tx.hrAttendanceRevision.create({data:{companyId:company.id,batchId:batch.id,version,state:'SUBMITTED',action:projectId===null?'OFFICE_SAVE':'SUBMIT',actorUserId:actor.id,reason:projectId===null?'Synthetic office attendance source':null}});
    const l=await tx.hrAttendanceLine.create({data:{...facts,revisionId:rev.id}});
    await tx.hrAttendanceBatch.update({where:{id:batch.id},data:{currentVersion:version}});
    return {batchId:batch.id,revisionId:rev.id,version,lineId:l.id};
   }
   const pin=await line(ot,project.id),officePin=await line(attendance,null);
   async function request(e,kind,projectId){
    const q=await tx.hrWorkRequest.create({data:{companyId:company.id,employeeId:e.id,kind,currentVersion:0}}),id=randomUUID();
    const a=await tx.approvalInstance.create({data:{companyId:company.id,approvalWorkflowId:approvalWorkflow.id,entityType:'HR_WORK_REQUEST_REVISION',entityId:id,currentStepNo:1,approvalState:'SUBMITTED'}});
    await tx.hrWorkRequestRevision.create({data:{id,companyId:company.id,requestId:q.id,version:1,operation:'REQUEST',employmentRevisionId:e.revisionId,projectId,makerUserId:actor.id,approvalInstanceId:a.id,leaveType:kind==='LEAVE'?'synthetic':null,reason:'synthetic private reason'}});
    await tx.hrWorkRequestDay.create({data:{companyId:company.id,revisionId:id,workDate:day,leavePortion:kind==='LEAVE'?'HALF_PM':null,requestedOvertimeMinutes:kind==='OVERTIME'?90:null}});
    await tx.hrWorkRequest.update({where:{id:q.id},data:{currentVersion:1}});
    await tx.approvalAction.create({data:{approvalInstanceId:a.id,approvalStepId:step.id,action:'APPROVE',actionByUserId:checker.id}});
    await tx.approvalInstance.update({where:{id:a.id},data:{approvalState:'APPROVED',completedAt:new Date()}});
    return {requestId:q.id,revisionId:id};
   }
   const o=await request(ot,'OVERTIME',project.id),l=await request(leave,'LEAVE',null);
   const actual=await tx.hrActualOvertimeEvidence.create({data:{companyId:company.id,revisionId:o.revisionId,workDate:day,actorUserId:actor.id,requestedMinutes:90,actualMinutes:0,attendancePins:[pin],selectedIntervals:[]}});
   return {company,foreign,actor,outsider,project,approvalWorkflow,checker,step,ot,leave,attendance,missing,foreignEmployee,l,pin,officePin,actualId:actual.id};
  },{isolationLevel:'Serializable',timeout:30000});
  // The affected hosted lane actually seeded the exact integrated predecessor.
  // Migrate forward only after the committed historical graph is captured.
  const upgradeProof=process.env.HR_ALLOWANCE_UPGRADE_PROOF==='YES';
  if(upgradeProof){
   const checksum=verifyAllowanceCandidateSource();
   const before=await captureAllowanceSnapshot(db,admit);
   try{execFileSync('pnpm',['prisma:migrate:deploy'],{cwd:fileURLToPath(new URL('../../../../',import.meta.url)),stdio:'pipe'});}
   catch{throw Error('HR_ALLOWANCE_FORWARD_MIGRATION_HOLD');}
   const layer=glOperationalUpgradeLayer(),business=businessUpgradeLayer(),projectAccess=projectAccessUpgradeLayer(),siteChange=siteChangeUpgradeLayer();
   const after=await captureAllowanceSnapshot(db,admit,[...business.migrations.length?businessCatalog():[],...siteChange.length?siteChangeCatalog:[]].map(row=>row.permission_code));
   assertAllowanceSnapshotUpgrade(before,after,checksum,[...layer,...business.migrations,...projectAccess,...siteChange],business.tables);
   // The snapshot covers public and CHECK storage; prove the held private GL schema separately.
   await verifyGlOperationalHistoricalIncrement(db,{migrations:before.migrations.map(m=>({migration_name:m.name}))},layer.length>0);
   await verifyBusinessHistoricalIncrement(db,{migrations:before.migrations.map(m=>({migration_name:m.name}))},business.migrations.length>0);
   await verifyProjectAccessHistoricalIncrement(db,{migrations:before.migrations.map(m=>({migration_name:m.name}))},projectAccess.length>0);
   await verifySiteChangeHistoricalIncrement(db,{migrations:before.migrations.map(m=>({migration_name:m.name}))},siteChange.length>0);
   console.log('HR_DEC049_POPULATED_UPGRADE_NATIVE_PASS');
  }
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
  // Actual migrated encrypted DEC-049 source, linked to the immutable
  // employee employment revision and independent existing ApprovalService.
  const privateRoot=randomBytes(32).toString('base64');
  const allowanceCrypto=new HrPrivateCrypto(()=>({HR_PRIVATE_KEYS:JSON.stringify({fixture:privateRoot}),HR_PRIVATE_ACTIVE_KEY_ID:'fixture'}));
  const allowance=createOwnedMonthlyAllowanceCalculation(db,identity,allowanceCrypto,company,employee,member);
  const selected={companyId:f.company.id,employeeId:f.attendance.id};
  const payPeriod='2026-11-16';
  assert.equal((await allowance(f.actor.id,selected,payPeriod)).reason,'MONTHLY_ALLOWANCE_EXACT_RETAINED_SOURCE_REQUIRED');
  const seedSource=async(target,version,position,priorPayouts=[],approve=true,historyComplete=true,scheduledPayDate='2026-12-05',workflowCode='HR-R15-ALLOWANCE',earnedMonth='2026-11')=>db.$transaction(async tx=>{
    await admit(tx);
    const service=new ApprovalService(db);
    const workflow=await tx.approvalWorkflow.upsert({where:{companyId_workflowCode:{companyId:f.company.id,workflowCode}},
      create:{companyId:f.company.id,workflowCode,entityType:'HR_PAYROLL_ALLOWANCE_SOURCE',workflowName:'Disposable only',
        steps:{create:[{stepNo:1,stepName:'Independent fixture approval',requiredApprovals:1,stepRoles:{create:[{roleId:(await tx.userRole.findFirstOrThrow({where:{userId:f.checker.id}})).roleId}]}}]}},
      update:{}});
    const sourceId=randomUUID(),instance=await service.start({companyId:f.company.id,workflowCode:workflow.workflowCode,
      entityType:'HR_PAYROLL_ALLOWANCE_SOURCE',entityId:sourceId},tx);
    const plaintext=Buffer.from(JSON.stringify({position,historyCompleteForEarnedMonth:historyComplete,
      historyEvidenceReference:'Disposable reviewed opening/payout source',priorPayouts}));
    let ciphertext;
    try{ciphertext=allowanceCrypto.seal(plaintext,{companyId:f.company.id,employeeId:target.id,category:'payroll-allowance',recordId:sourceId,version});}
    finally{plaintext.fill(0);}
    await tx.$executeRaw`INSERT INTO public.hr_payroll_allowance_sources
      (id,company_id,employee_id,employment_revision_id,approval_instance_id,maker_user_id,version,earned_month,scheduled_pay_date,effective_from,ciphertext)
      VALUES(${sourceId}::uuid,${f.company.id}::uuid,${target.id}::uuid,${target.revisionId}::uuid,${instance.id}::uuid,
      ${f.actor.id}::uuid,${version},${earnedMonth+'-01'}::date,${scheduledPayDate}::date,${earnedMonth+'-01'}::date,${ciphertext})`;
    if(approve)await service.approve(instance.id,{companyId:f.company.id,userId:f.checker.id,roleCodes:['HR_R15_SYNTHETIC_CHECKER'],permissions:[]},f.actor.id,'Disposable allowance approval',undefined,tx);
    return {sourceId,approvalId:instance.id};
  },{isolationLevel:'Serializable'});
  // Authoring uses the actual bounded service, not raw fixture insertion.
  // Workflow configuration remains owned disposable setup only.
  await db.approvalWorkflow.create({data:{companyId:f.company.id,workflowCode:'HR-R15-ALLOWANCE',
   entityType:'HR_PAYROLL_ALLOWANCE_SOURCE',workflowName:'Disposable only',
   steps:{create:[{stepNo:1,stepName:'Independent fixture approval',requiredApprovals:1,
     stepRoles:{create:[{roleId:(await db.userRole.findFirstOrThrow({where:{userId:f.checker.id}})).roleId}]}}]}}});
  const allowanceService=new ApprovalService(db);
  const submitAllowance=createOwnedMonthlyAllowanceAuthoring(db,identity,allowanceCrypto,allowanceService,{company,employee,member});
  const authorCommand=(target,priorPayouts=[])=>({fixture:'DISPOSABLE_HR_ALLOWANCE_AUTHORING_ONLY',actorId:f.actor.id,
   companyId:f.company.id,employeeId:target.id,employmentRevisionId:target.revisionId,
   earnedMonth:'2026-11',scheduledPayDate:'2026-12-05',effectiveFrom:'2026-11-01',effectiveThrough:null,
   payload:{position:'PICKUP_DRIVER',historyEvidenceReference:'Disposable reviewed opening/payout source',
    historyCompleteForEarnedMonth:true,priorPayouts}});
  const allowanceState=()=>db.$transaction(async tx=>({
   source:(await tx.$queryRaw`SELECT count(*)::integer AS n FROM public.hr_payroll_allowance_sources WHERE company_id=${f.company.id}::uuid`)[0].n,
   approval:await tx.approvalInstance.count({where:{companyId:f.company.id,entityType:'HR_PAYROLL_ALLOWANCE_SOURCE'}}),
   action:await tx.approvalAction.count({where:{approvalInstance:{companyId:f.company.id,entityType:'HR_PAYROLL_ALLOWANCE_SOURCE'}}})
  }),{isolationLevel:'Serializable'});
  const pristine=await allowanceState(),inputAllowance=authorCommand(f.attendance);
  await assert.rejects(submitAllowance({...inputAllowance,actorId:f.outsider.id}),/HR_ALLOWANCE_AUTHORING_DENIED/);
  await assert.rejects(submitAllowance({...inputAllowance,employmentRevisionId:f.leave.revisionId}),/HR_ALLOWANCE_AUTHORING_EMPLOYMENT_HOLD/);
  await assert.rejects(submitAllowance(authorCommand(f.ot)),/HR_ALLOWANCE_AUTHORING_EMPLOYMENT_HOLD/);
  await assert.rejects(submitAllowance({...inputAllowance,scheduledPayDate:'2027-01-05'}),/HR_ALLOWANCE_AUTHORING_PERIOD_HOLD/);
  denied=f.attendance.id;
  await assert.rejects(submitAllowance(inputAllowance),/HR_ALLOWANCE_AUTHORING_DENIED/);
  denied=null;
  assert.deepEqual(await allowanceState(),pristine);
  const retained=await submitAllowance(inputAllowance);
  assert.equal(retained.state,'MONTHLY_ALLOWANCE_SUBMITTED');assert.equal(retained.postingAuthorized,false);
  assert.equal((await allowance(f.actor.id,selected,payPeriod)).reason,'MONTHLY_ALLOWANCE_SOURCE_APPROVAL_HOLD');
  const pending=await allowanceState();
  assert.deepEqual(pending,{source:pristine.source+1,approval:pristine.approval+1,action:pristine.action});
  await assert.rejects(submitAllowance(inputAllowance),/HR_ALLOWANCE_AUTHORING_DUPLICATE_HOLD/);
  assert.deepEqual(await allowanceState(),pending);
  const approveAllowance=(r,userId)=>db.$transaction(async tx=>{
   await admit(tx);
   const rows=await tx.$queryRaw`SELECT maker_user_id AS "makerId",approval_instance_id AS "approvalId",ciphertext
    FROM public.hr_payroll_allowance_sources WHERE id=${r.sourceId}::uuid AND company_id=${f.company.id}::uuid`;
   assert.equal(rows.length,1);assert.equal(rows[0].approvalId,r.approvalInstanceId);
   assert.doesNotMatch(rows[0].ciphertext,/PICKUP_DRIVER|reviewed opening/);
   return allowanceService.approve(rows[0].approvalId,{companyId:f.company.id,userId,roleCodes:['HR_R15_SYNTHETIC_CHECKER'],permissions:[]},
    rows[0].makerId,'Disposable allowance approval',undefined,tx);
  },{isolationLevel:'Serializable'});
  await assert.rejects(approveAllowance(retained,f.actor.id),e=>e?.getResponse?.()?.code==='MAKER_CHECKER_VIOLATION');
  assert.deepEqual(await allowanceState(),pending);
  assert.equal((await approveAllowance(retained,f.checker.id)).approvalState,'APPROVED');
  const decided=await allowanceState();assert.equal(decided.action,pending.action+1);
  await assert.rejects(approveAllowance(retained,f.checker.id));
  assert.deepEqual(await allowanceState(),decided);
  const computed=await allowance(f.actor.id,selected,payPeriod);
  assert.equal(computed.state,'CONFIRMED_FIXED_MONTHLY_ALLOWANCES_CALCULATED');
  assert.equal(computed.retainedSourceVerified,true);assert.equal(computed.operationalPayoutHistoryVerified,false);
  assert.deepEqual(computed.lines.map(line=>line.amountTHB),['300.00','600.00']);
  assert.equal(computed.totalTHB,'900.00');assert.equal(computed.calculationAdmission,false);
  assert.deepEqual(await allowance(f.actor.id,selected,payPeriod),computed);
  assert.equal((await allowance(f.actor.id,selected,'2026-11-01')).state,'MONTHLY_ALLOWANCE_NOT_DUE_THIS_PERIOD');
  assert.equal((await allowance(f.outsider.id,selected,payPeriod)).reason,'MONTHLY_ALLOWANCE_SOURCE_DENIED');
  denied=f.attendance.id;
  assert.equal((await allowance(f.actor.id,selected,payPeriod)).reason,'MONTHLY_ALLOWANCE_SOURCE_DENIED');
  denied=null;
  const wrongKey=new HrPrivateCrypto(()=>({HR_PRIVATE_KEYS:JSON.stringify({fixture:randomBytes(32).toString('base64')}),HR_PRIVATE_ACTIVE_KEY_ID:'fixture'}));
  const wrong=createOwnedMonthlyAllowanceCalculation(db,identity,wrongKey,company,employee,member);
  assert.equal((await wrong(f.actor.id,selected,payPeriod)).reason,'MONTHLY_ALLOWANCE_SOURCE_PAYLOAD_HOLD');
  // Multi-employee October authoring is a single transaction with individual
  // approvals. Rotate the active encryption key while retaining the former key.
  const rotatedRoot=randomBytes(32).toString('base64');
  const rotatedCrypto=new HrPrivateCrypto(()=>({HR_PRIVATE_KEYS:JSON.stringify({fixture:privateRoot,rotated:rotatedRoot}),HR_PRIVATE_ACTIVE_KEY_ID:'rotated'}));
  const batchAuthor=createOwnedMonthlyAllowanceBatchAuthoring(db,identity,rotatedCrypto,allowanceService,{company,employee,member});
  const october=target=>({...authorCommand(target),earnedMonth:'2026-10',scheduledPayDate:'2026-11-05',effectiveFrom:'2026-10-01'});
  const octoberCommands=[october(f.attendance),october(f.leave)].sort((a,b)=>a.employeeId.localeCompare(b.employeeId));
  const batch=commands=>({fixture:'DISPOSABLE_HR_ALLOWANCE_BATCH_AUTHORING_ONLY',commands});
  const preBatch=await allowanceState();
  await assert.rejects(batchAuthor(batch([octoberCommands[0],octoberCommands[0]])),/HR_ALLOWANCE_AUTHORING_BATCH_HOLD/);
  await assert.rejects(batchAuthor(batch([octoberCommands[0],{...octoberCommands[1],companyId:randomUUID()}])),/HR_ALLOWANCE_AUTHORING_BATCH_HOLD/);
  denied=octoberCommands[1].employeeId;
  await assert.rejects(batchAuthor(batch(octoberCommands)),/HR_ALLOWANCE_AUTHORING_DENIED/);
  denied=null;
  assert.deepEqual(await allowanceState(),preBatch,'Second employee denial rolled back first source and approval');
  const submittedBatch=await batchAuthor(batch([...octoberCommands].reverse()));
  assert.equal(submittedBatch.state,'MONTHLY_ALLOWANCE_BATCH_SUBMITTED');assert.equal(submittedBatch.postingAuthorized,false);
  assert.deepEqual(submittedBatch.sources.map(r=>r.employeeId),octoberCommands.map(c=>c.employeeId));
  assert.deepEqual(await allowanceState(),{source:preBatch.source+2,approval:preBatch.approval+2,action:preBatch.action});
  // Exact persisted selection; no caller-supplied maker or role. The second
  // failed scope must roll back the first ApprovalService decision and action.
  const checkerAuthority={
   company:async(tx,a,s)=>a===f.checker.id&&s.companyId===f.company.id&&!!await tx.user.findFirst({where:{id:a,companyId:s.companyId,isActive:true}}),
   employee:async(tx,a,s)=>a===f.checker.id&&s.companyId===f.company.id&&employees.has(s.employeeId)&&!!await tx.employee.findFirst({where:{id:s.employeeId,companyId:s.companyId}}),
   member:async(tx,a,s)=>a===f.checker.id&&s.employeeId!==denied&&allowed.has(s.employeeId)&&allowed.get(s.employeeId)===s.projectId,
  };
  const decideBatch=createOwnedMonthlyAllowanceBatchChecker(db,identity,allowanceService,checkerAuthority);
  const selectedSources=submittedBatch.sources.map(({employeeId,sourceId,approvalInstanceId,version})=>({employeeId,sourceId,approvalInstanceId,version}));
  const allowanceCheckerCommand={fixture:'DISPOSABLE_HR_ALLOWANCE_BATCH_CHECKER_ONLY',checkerId:f.checker.id,companyId:f.company.id,earnedMonth:'2026-10',selections:[...selectedSources].reverse()};
  const beforeChecker=await allowanceState();
  await assert.rejects(decideBatch({...allowanceCheckerCommand,checkerId:f.actor.id}),/HR_ALLOWANCE_CHECKER_DENIED/);
  await assert.rejects(decideBatch({...allowanceCheckerCommand,selections:[selectedSources[0],{...selectedSources[1],approvalInstanceId:randomUUID()}]}),/HR_ALLOWANCE_CHECKER_SOURCE_HOLD/);
  denied=selectedSources[1].employeeId;
  await assert.rejects(decideBatch(allowanceCheckerCommand),/HR_ALLOWANCE_CHECKER_DENIED/);
  denied=null;
  assert.deepEqual(await allowanceState(),beforeChecker,'Failed checker selection leaves no approval actions');
  for(const s of selectedSources)assert.equal((await db.approvalInstance.findUniqueOrThrow({where:{id:s.approvalInstanceId}})).approvalState,'SUBMITTED');
  const confirmedBatch=await decideBatch(allowanceCheckerCommand);
  assert.equal(confirmedBatch.state,'MONTHLY_ALLOWANCE_BATCH_APPROVED');
  assert.equal(confirmedBatch.postingAuthorized,false);
  assert.deepEqual(confirmedBatch.sources.map(({sourceId})=>sourceId),selectedSources.map(({sourceId})=>sourceId));
  assert.deepEqual(await allowanceState(),{...beforeChecker,action:beforeChecker.action+2});
  await assert.rejects(decideBatch(allowanceCheckerCommand),/HR_ALLOWANCE_CHECKER_SOURCE_HOLD/);
  assert.deepEqual(await allowanceState(),{...beforeChecker,action:beforeChecker.action+2});
  console.log('HR_DEC049_ATOMIC_BATCH_CHECKER_NATIVE_PASS');
  const rotatedAllowance=createOwnedMonthlyAllowanceCalculation(db,identity,rotatedCrypto,company,employee,member);
  assert.deepEqual(await rotatedAllowance(f.actor.id,selected,payPeriod),computed,'Retained old key remains readable after rotation');
  const octoberComputed=await rotatedAllowance(f.actor.id,selected,'2026-10-16');
  assert.equal(octoberComputed.totalTHB,'900.00');
  assert.equal((await allowance(f.actor.id,selected,'2026-10-16')).reason,'MONTHLY_ALLOWANCE_SOURCE_PAYLOAD_HOLD','Old keyring cannot decrypt newly rotated source');
  const reviewBatch=createOwnedMonthlyAllowanceBatchCalculation(db,identity,rotatedCrypto,company,employee,member);
  const selectedIds=octoberCommands.map(c=>c.employeeId);
  const OctoberBatch=await reviewBatch(f.actor.id,{companyId:f.company.id},'2026-10-16',selectedIds);
  assert.equal(OctoberBatch.state,'MONTHLY_ALLOWANCE_BATCH_REVIEWED');
  assert.equal(OctoberBatch.totalTHB,'1800.00');assert.equal(OctoberBatch.selectedEmployeeCount,2);
  assert.equal(OctoberBatch.postingAuthorized,false);assert.equal(OctoberBatch.rosterCompletenessProven,false);
  assert.doesNotMatch(JSON.stringify(OctoberBatch),/PICKUP_DRIVER|reviewed opening|sourceId|employeeId/);
  assert.deepEqual(await reviewBatch(f.actor.id,{companyId:f.company.id},'2026-10-16',[...selectedIds].reverse()),OctoberBatch);
  const recoverReviewed=(ids=selectedIds,pin=OctoberBatch.batchPin)=>reviewBatch(f.actor.id,{companyId:f.company.id},'2026-10-16',ids,pin);
  assert.deepEqual(await recoverReviewed([...selectedIds].reverse()),OctoberBatch);
  for(const held of [await recoverReviewed([selectedIds[0]]),await recoverReviewed(selectedIds,'0'.repeat(64)),await recoverReviewed(selectedIds,'invalid')]){
   assert.equal(held.state,'MONTHLY_ALLOWANCE_BATCH_HOLD');assert.equal(held.totalTHB,undefined);
  }
  denied=selectedIds[1];
  assert.equal((await recoverReviewed()).state,'MONTHLY_ALLOWANCE_BATCH_HOLD');
  assert.equal((await reviewBatch(f.actor.id,{companyId:f.company.id},'2026-10-16',selectedIds)).state,'MONTHLY_ALLOWANCE_BATCH_HOLD');
  denied=null;
  for(const ids of [[selectedIds[0],selectedIds[0]],[selectedIds[0],randomUUID()],[]]){
   const held=await reviewBatch(f.actor.id,{companyId:f.company.id},'2026-10-16',ids);
   assert.equal(held.state,'MONTHLY_ALLOWANCE_BATCH_HOLD');assert.equal(held.totalTHB,undefined);
  }
  assert.equal((await reviewBatch(f.outsider.id,{companyId:f.company.id},'2026-10-16',selectedIds)).state,'MONTHLY_ALLOWANCE_BATCH_HOLD');
  const postBatch=await allowanceState();
  await assert.rejects(batchAuthor(batch(octoberCommands)),/HR_ALLOWANCE_AUTHORING_DUPLICATE_HOLD/);
  assert.deepEqual(await allowanceState(),postBatch);
  console.log('HR_DEC049_ATOMIC_BATCH_AUTHORING_NATIVE_PASS');
  if(upgradeProof){
   const cid=process.env.HR_ALLOWANCE_CI_CONTAINER??'';
   assert.match(cid,/^[a-f0-9]{64}$/);
   assert.equal(execFileSync('docker',['inspect','--format','{{index .Config.Labels "erp.ci.owner"}}',cid],{encoding:'utf8'}).trim(),identity);
   const recoveredIdentity=randomBytes(16).toString('hex');
   const recoveredName='erp_hr_payroll_r15_'+recoveredIdentity;
   // The dump remains inside the owned ephemeral container. Neither private
   // key nor database row contents are printed or written to CI artifacts.
   const archive='/tmp/hr-allowance-'+identity+'.dump';
   const pg=(program,args)=>{
    try{execFileSync('docker',['exec','-e','PGPASSWORD',cid,program,...args],{env:{...process.env,PGPASSWORD:decodeURIComponent(url.password)},stdio:'pipe'});}
    catch{throw Error('HR_ALLOWANCE_OWNED_RECOVERY_HOLD');}
   };
   const connection=['-h','127.0.0.1','-p','55432','-U','erp_ci','-w'];
   const original=await captureAllowanceSnapshot(db,admit);
   pg('pg_dump',[...connection,'-Fc','-f',archive,'-d',name]);
   pg('psql',[...connection,'-X','-v','ON_ERROR_STOP=1','-d',name,'-c','CREATE DATABASE "'+recoveredName+'" TEMPLATE template0']);
   pg('psql',[...connection,'-X','-v','ON_ERROR_STOP=1','-d',name,'-c','ALTER DATABASE "'+recoveredName+'" SET erp_ci.identity TO \''+recoveredIdentity+'\'']);
   pg('pg_restore',[...connection,'--exit-on-error','-d',recoveredName,archive]);
   const recoveredUrl=new URL(url);recoveredUrl.pathname='/'+recoveredName;
   const recoveredDb=new PrismaClient({datasources:{db:{url:recoveredUrl.href}}});
   try{
    const recoveredAdmit=tx=>admit(tx,recoveredIdentity);
    assert.deepEqual(await captureAllowanceSnapshot(recoveredDb,recoveredAdmit),original,'Restored historical or encrypted source fingerprint drift');
    const recover=createOwnedMonthlyAllowanceCalculation(recoveredDb,recoveredIdentity,allowanceCrypto,company,employee,member);
    assert.deepEqual(await recover(f.actor.id,selected,payPeriod),computed);
    const recoverRotated=createOwnedMonthlyAllowanceCalculation(recoveredDb,recoveredIdentity,rotatedCrypto,company,employee,member);
    assert.deepEqual(await recoverRotated(f.actor.id,selected,payPeriod),computed);
    assert.deepEqual(await recoverRotated(f.actor.id,selected,'2026-10-16'),octoberComputed);
    const recoverBatch=createOwnedMonthlyAllowanceBatchCalculation(recoveredDb,recoveredIdentity,rotatedCrypto,company,employee,member);
    assert.deepEqual(await recoverBatch(f.actor.id,{companyId:f.company.id},'2026-10-16',selectedIds,OctoberBatch.batchPin),OctoberBatch);
    const recoverWrong=createOwnedMonthlyAllowanceCalculation(recoveredDb,recoveredIdentity,wrongKey,company,employee,member);
    assert.equal((await recoverWrong(f.actor.id,selected,payPeriod)).reason,'MONTHLY_ALLOWANCE_SOURCE_PAYLOAD_HOLD');
    assert.equal((await recover(f.outsider.id,selected,payPeriod)).reason,'MONTHLY_ALLOWANCE_SOURCE_DENIED');
    await assert.rejects(recoveredDb.$executeRaw`UPDATE public.hr_payroll_allowance_sources SET ciphertext='changed' WHERE id=${retained.sourceId}::uuid`,/HR_ALLOWANCE_SOURCE_IMMUTABLE/);
    console.log('HR_DEC049_ENCRYPTED_RECOVERY_NATIVE_PASS');
   }finally{await recoveredDb.$disconnect();}
  }
  await assert.rejects(db.$executeRaw`UPDATE public.hr_payroll_allowance_sources SET ciphertext='changed' WHERE id=${retained.sourceId}::uuid`,/HR_ALLOWANCE_SOURCE_IMMUTABLE/);
  await assert.rejects(db.$executeRaw`DELETE FROM public.hr_payroll_allowance_sources WHERE id=${retained.sourceId}::uuid`,/HR_ALLOWANCE_SOURCE_IMMUTABLE/);
  // Independent same-employee/month submissions race; only one source and
  // its reciprocal approval survive. The loser cannot leave an orphan.
  const beforeRace=await allowanceState();
  const competing=authorCommand(f.leave,[{earnedMonth:'2026-11',kind:'TELEPHONE',payoutId:randomUUID()}]);
  const outcomes=await Promise.allSettled([submitAllowance(competing),submitAllowance(competing)]);
  const winners=outcomes.filter(r=>r.status==='fulfilled');
  assert.equal(winners.length,1);assert.equal(outcomes.filter(r=>r.status==='rejected').length,1);
  assert.deepEqual(await allowanceState(),{source:beforeRace.source+1,approval:beforeRace.approval+1,action:beforeRace.action});
  await approveAllowance(winners[0].value,f.checker.id);
  assert.equal((await allowance(f.actor.id,{companyId:f.company.id,employeeId:f.leave.id},payPeriod)).reason,'MONTHLY_ALLOWANCE_ALREADY_PAID_HOLD');
  // Legacy inconsistent month/pay-date rows cannot evade the exact source
  // set by carrying a different scheduled 5th; strict readback holds.
  await seedSource(f.leave,2,'PICKUP_DRIVER',[],true,true,'2027-01-05');
  assert.equal((await allowance(f.actor.id,{companyId:f.company.id,employeeId:f.leave.id},payPeriod)).reason,'MONTHLY_ALLOWANCE_EXACT_RETAINED_SOURCE_REQUIRED');
  // A second effective instruction with unresolved approval is visible as an
  // ambiguity, not a silent override or second payout.
  await seedSource(f.attendance,2,'FOREMAN',[],false);
  assert.equal((await allowance(f.actor.id,selected,payPeriod)).reason,'MONTHLY_ALLOWANCE_EXACT_RETAINED_SOURCE_REQUIRED');
  // An approved instance of the same entity type is not interchangeable with
  // the designated allowance workflow, even with valid ciphertext and checker.
  await seedSource(f.attendance,1,'PICKUP_DRIVER',[],true,true,'2026-10-05','HR-R15-ALLOWANCE-OTHER','2026-09');
  assert.equal((await allowance(f.actor.id,selected,'2026-09-16')).reason,'MONTHLY_ALLOWANCE_EXACT_RETAINED_SOURCE_REQUIRED');
  console.log('HR_DEC049_OWNED_AUTHORING_NATIVE_PASS');
  console.log('HR_DEC049_RETAINED_ALLOWANCE_NATIVE_PASS');
  const readCostInputs=()=>db.$transaction(async tx=>{
   await tx.$executeRaw`SET TRANSACTION READ ONLY`;
   await admit(tx);
   assert.equal(await company(tx,f.actor.id,command.scope),true);
   return readSyntheticCompanyPayrollPeriodSources(tx,command.scope,start,
    scope=>employee(tx,f.actor.id,scope),scope=>member(tx,f.actor.id,scope));
  },{isolationLevel:'Serializable'});
  const costInputs=await readCostInputs();
  assert.equal(costInputs.state,'COMPANY_PERIOD_INPUTS_ONLY');
  const site={employeeId:f.ot.id,projectId:f.project.id,workDate:start};
  const choices=[
   {...site,kind:'ATTENDANCE',sourceId:f.pin.lineId,decision:'HOLD'},
   {...site,kind:'ACTUAL_OVERTIME',sourceId:f.actualId,decision:'HOLD'},
   {employeeId:f.attendance.id,projectId:null,workDate:start,kind:'ATTENDANCE',sourceId:f.officePin.lineId,decision:'OBSERVE'},
  ];
  const rehearse=choices=>rehearseSyntheticPayrollCostSources(costInputs.draftInputs,costInputs.projectSources,choices);
  assert.deepEqual(rehearse(choices),{
   state:'SYNTHETIC_COST_REHEARSAL_RECONCILED',
   counts:{observedAttendance:1,heldAttendance:1,observedOvertime:0,heldOvertime:1,observedZeroOvertime:0,heldZeroOvertime:1},
   ...flags,payableInputVerified:false,costAllocationAuthorized:false,
  });
  assert.equal(rehearse(choices.map((choice,index)=>index===0?{...choice,sourceId:randomUUID()}:choice)).reason,'SOURCE_DISPOSITION_HOLD');
  const costFixture={
   fixture:'DISPOSABLE_PAYROLL_COST_ATTRIBUTION_ONLY',period:costInputs.draftInputs.period,
   costs:costInputs.draftInputs.rows.map(({employeeId})=>({
    employeeId,
    suppliedTHB:employeeId===f.attendance.id?'120.01':'0.00',
    unassignedTHB:employeeId===f.attendance.id?'0.01':'0.00',
   })),
   attributions:[{
    employeeId:f.attendance.id,projectId:null,workDate:start,kind:'ATTENDANCE',
    sourceId:f.officePin.lineId,suppliedTHB:'120.00',
   }],
  };
  const attribute=fixture=>reconcileSyntheticPayrollCostAttributions(
   costInputs.draftInputs,costInputs.projectSources,choices,fixture,
  );
  assert.deepEqual(attribute(costFixture),{
   state:'SYNTHETIC_COST_ATTRIBUTION_REHEARSAL_RECONCILED',
   workerCount:costFixture.costs.length,attributionCount:1,attributedSatang:'12000',unassignedSatang:'1',
   ...flags,payableInputVerified:false,costAllocationAuthorized:false,
  });
  assert.equal(attribute({...costFixture,attributions:[{
   ...costFixture.attributions[0],...site,sourceId:f.pin.lineId,
  }]}),null);
  const debitAccount=await db.glAccount.create({
   data:{companyId:f.company.id,code:'SYN-PAYROLL-DEBIT',name:'Synthetic payroll debit',accountType:'EXPENSE'},
  });
  const creditAccount=await db.glAccount.create({
   data:{companyId:f.company.id,code:'SYN-PAYROLL-CREDIT',name:'Synthetic payroll credit',accountType:'LIABILITY'},
  });
  const ruleRow=await db.glRuleRevision.create({
   data:{
    companyId:f.company.id,ruleCode:'SYNTHETIC-PAYROLL',version:1,sourceType:'SYNTHETIC_GENERAL',
    evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY',
    syntheticMapping:{debitAccountIds:[debitAccount.id],creditAccountIds:[creditAccount.id]},
   },
  });
  const ruleEvidence=await db.glRuleRevision.findFirstOrThrow({
   where:{companyId:f.company.id,id:ruleRow.id,sourceType:'SYNTHETIC_GENERAL',evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY'},
   select:{id:true,syntheticMapping:true},
  });
  const rule={
   id:ruleEvidence.id,debitAccountIds:ruleEvidence.syntheticMapping.debitAccountIds,
   creditAccountId:ruleEvidence.syntheticMapping.creditAccountIds[0],
  };
  const ledger={
   fixture:'DISPOSABLE_PAYROLL_LEDGER_REVIEW_ONLY',period:costFixture.period,ruleRevisionId:rule.id,
   debitLines:[
    {kind:'OFFICE',projectId:null,accountId:debitAccount.id,amountTHB:'120.00'},
    {kind:'UNASSIGNED',projectId:null,accountId:debitAccount.id,amountTHB:'0.01'},
   ],
   balancingCredit:{accountId:creditAccount.id,amountTHB:'120.01'},
  };
  const review=proposed=>reconcileSyntheticPayrollLedgerReview(
   costInputs.draftInputs,costInputs.projectSources,choices,costFixture,proposed,rule,
  );
  const ledgerReceipt=review(ledger);
  assert.deepEqual(ledgerReceipt,{
   state:'SYNTHETIC_PAYROLL_LEDGER_REVIEW_RECONCILED',debitSatang:'12001',creditSatang:'12001',
   debitLineCount:2,journalPosted:false,...flags,payableInputVerified:false,costAllocationAuthorized:false,
  });
  for(const privateId of [f.attendance.id,f.officePin.lineId,rule.id,debitAccount.id,creditAccount.id]){
   assert.ok(!JSON.stringify(ledgerReceipt).includes(privateId));
  }
  assert.equal(review({...ledger,debitLines:[
   {...ledger.debitLines[0],kind:'PROJECT',projectId:f.project.id},ledger.debitLines[1],
  ]}),null);
  const glPeriod=await db.glPeriod.create({
   data:{companyId:f.company.id,startDate:date('2026-12-01'),endDate:date('2026-12-31')},
  });
  const reviewCurrentLedger=createOwnedCompanyPayrollLedgerReview(db,identity,company,employee,member);
  const currentLedgerCommand={
   fixture:'DISPOSABLE_PAYROLL_LEDGER_CUSTODY_ONLY',
   actorId:f.actor.id,scope:{companyId:f.company.id},periodStart:start,
   gl:{periodId:glPeriod.id,ruleId:rule.id,fixtureDate:'2026-12-20'},
   choices,costs:costFixture,ledger,
  };
  const currentLedger=await reviewCurrentLedger(currentLedgerCommand);
  assert.match(currentLedger?.reviewPin??'',/^[a-f0-9]{64}$/);
  assert.deepEqual(currentLedger,{...ledgerReceipt,reviewPin:currentLedger.reviewPin});
  // A Company permission decision can fail at receipt time even after the
  // initial decision and all canonical payroll/ledger reads succeeded.
  for(const expectedPin of [undefined,currentLedger.reviewPin]){
   const checks=[];
   const denyLate=createOwnedCompanyPayrollLedgerReview(db,identity,async(tx,actorId,s)=>{
    checks.push({frozen:Object.isFrozen(s),companyId:s.companyId});
    return await company(tx,actorId,s)&&checks.length===1;
   },employee,member);
   assert.equal(await denyLate(currentLedgerCommand,expectedPin),null);
   assert.deepEqual(checks,[
    {frozen:true,companyId:f.company.id},{frozen:true,companyId:f.company.id},
   ]);
  }
  assert.deepEqual(await reviewCurrentLedger(currentLedgerCommand,currentLedger.reviewPin),currentLedger);
  assert.deepEqual(await reviewCurrentLedger({
   ...currentLedgerCommand,choices:choices.toReversed(),
   ledger:{...ledger,debitLines:ledger.debitLines.toReversed()},
  },currentLedger.reviewPin),currentLedger);
  const residualAccount=await db.glAccount.create({
   data:{companyId:f.company.id,code:'SYN-PAYROLL-RESIDUAL',name:'Synthetic payroll residual debit',accountType:'EXPENSE'},
  });
  const mappedRule=await db.glRuleRevision.create({data:{
   companyId:f.company.id,ruleCode:'SYNTHETIC-PAYROLL',version:2,sourceType:'SYNTHETIC_GENERAL',
   evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY',
   syntheticMapping:{debitAccountIds:[debitAccount.id,residualAccount.id],creditAccountIds:[creditAccount.id]},
  }});
  const debitMappings=[
   {kind:'OFFICE',projectId:null,accountId:debitAccount.id},
   {kind:'UNASSIGNED',projectId:null,accountId:residualAccount.id},
  ];
  const mappedLines=[
   ledger.debitLines[0],
   {...ledger.debitLines[1],accountId:residualAccount.id},
  ];
  const mappedCommand={
   ...currentLedgerCommand,
   gl:{...currentLedgerCommand.gl,ruleId:mappedRule.id},
   ledger:{...ledger,ruleRevisionId:mappedRule.id,debitLines:mappedLines},
   debitMappings,
  };
  const mappedReview=await reviewCurrentLedger(mappedCommand);
  assert.match(mappedReview?.reviewPin??'',/^[a-f0-9]{64}$/);
  assert.deepEqual(mappedReview,{...ledgerReceipt,reviewPin:mappedReview.reviewPin});
  assert.deepEqual(await reviewCurrentLedger({
   ...mappedCommand,debitMappings:debitMappings.toReversed(),
  },mappedReview.reviewPin),mappedReview);
  assert.equal(await reviewCurrentLedger({...mappedCommand,debitMappings:undefined},mappedReview.reviewPin),null);
  assert.equal(await reviewCurrentLedger({...mappedCommand,ledger:{...mappedCommand.ledger,debitLines:[
   {...mappedLines[0],accountId:residualAccount.id},{...mappedLines[1],accountId:debitAccount.id},
  ]}}),null);
  assert.ok(!JSON.stringify(mappedReview).includes(residualAccount.id));
  // Use an already existing roster employee for the dedicated disposable
  // actor's live session; no extra payroll population or operational grant.
  await db.user.update({where:{id:f.actor.id},data:{employeeId:f.attendance.id}});
  const draftRole=await db.role.create({data:{companyId:f.company.id,roleCode:'SYNTHETIC_PAYROLL_DRAFT',roleName:'Synthetic payroll draft'}});
  for(const permissionCode of ['accounting.synthetic.view','accounting.synthetic.draft']){
   const p=await db.permission.upsert({where:{permissionCode},update:{},create:{permissionCode,moduleCode:'accounting'}});
   await db.rolePermission.create({data:{roleId:draftRole.id,permissionId:p.id}});
  }
  await db.userRole.create({data:{companyId:f.company.id,userId:f.actor.id,roleId:draftRole.id}});
  const session=await db.userSession.create({data:{userId:f.actor.id,tokenHash:randomUUID(),csrfTokenHash:'a'.repeat(64),expiresAt:new Date(Date.now()+3600000)}});
  const draftAuth={companyId:f.company.id,userId:f.actor.id,sessionId:session.id,email:f.actor.email,displayName:f.actor.displayName,
   roleCodes:[draftRole.roleCode],permissions:['accounting.synthetic.view','accounting.synthetic.draft'],csrfTokenHash:session.csrfTokenHash};
  const draftTarget={periodId:glPeriod.id,ruleId:mappedRule.id,draftId:randomUUID(),expectedVersion:0,fixturePostingDate:mappedCommand.gl.fixtureDate};
  const savePayroll=(input=mappedCommand,target=draftTarget,pin=mappedReview.reviewPin,auth=draftAuth)=>
   saveCurrentSyntheticPayrollJournalDraft(db,identity,auth,input,target,pin,company,employee,member);
  const draftAuditCount=()=>db.auditLog.count({where:{companyId:f.company.id,entityType:'GL_SYNTHETIC_DRAFT',action:'SAVE'}});
  const priorDraftAudits=await draftAuditCount();
  await assert.rejects(savePayroll(mappedCommand,draftTarget,'0'.repeat(64)),/ACC07_SYNTHETIC_PAYROLL_DRAFT_HOLD/);
  await assert.rejects(savePayroll(mappedCommand,{...draftTarget,expectedVersion:2}));
  await assert.rejects(savePayroll(mappedCommand,draftTarget,mappedReview.reviewPin,{...draftAuth,permissions:['accounting.synthetic.view']}));
  assert.equal(await db.glJournalDraft.count({where:{companyId:f.company.id}}),0);assert.equal(await draftAuditCount(),priorDraftAudits);
  const savedPayroll=await savePayroll();
  assert.equal(savedPayroll.receipts.length,1);assert.equal(savedPayroll.journalPosted,false);
  const recoverPayroll=(input=mappedCommand,target=draftTarget,pin=mappedReview.reviewPin,commandPin=savedPayroll.commandPin,auth=draftAuth)=>
   recoverCurrentSyntheticPayrollJournalDraft(db,identity,auth,input,target,pin,company,employee,member,commandPin);
  const recoveredPayroll=await recoverPayroll();
  assert.deepEqual(recoveredPayroll,{state:'SYNTHETIC_REVIEWED_JOURNAL_DRAFTS_RECOVERED',
   reviewPin:mappedReview.reviewPin,commandPin:savedPayroll.commandPin,receipts:savedPayroll.receipts,
   debitSatang:'12001',creditSatang:'12001',writeCount:0,postingAuthorized:false,journalPosted:false});
  await assert.rejects(recoverPayroll(mappedCommand,draftTarget,mappedReview.reviewPin,'0'.repeat(64)));
  await assert.rejects(recoverPayroll(mappedCommand,{...draftTarget,draftId:randomUUID()}));
  await assert.rejects(recoverPayroll(mappedCommand,draftTarget,'0'.repeat(64)));
  await assert.rejects(recoverPayroll(mappedCommand,draftTarget,mappedReview.reviewPin,savedPayroll.commandPin,{...draftAuth,companyId:f.foreign.id}));
  assert.equal(await draftAuditCount(),priorDraftAudits+1);
  assert.equal(await db.glJournalDraft.count({where:{companyId:f.company.id}}),1);
  assert.equal(await db.glJournal.count({where:{companyId:f.company.id}}),0);
  assert.deepEqual(await savePayroll({...mappedCommand,debitMappings:debitMappings.toReversed(),
   ledger:{...mappedCommand.ledger,debitLines:mappedCommand.ledger.debitLines.toReversed()}}),savedPayroll);
  await assert.rejects(savePayroll(mappedCommand,{...draftTarget,draftId:randomUUID()}));
  // An independently valid alternative mapping for this SAME company/payroll
  // period must not open a second version-1 source event. No duplicate cost.
  const alternateRule=await db.glRuleRevision.create({data:{companyId:f.company.id,ruleCode:'SYNTHETIC-PAYROLL',version:3,sourceType:'SYNTHETIC_GENERAL',evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY',
   syntheticMapping:{debitAccountIds:[debitAccount.id,residualAccount.id],creditAccountIds:[creditAccount.id]}}});
  const alternateCommand={...mappedCommand,gl:{...mappedCommand.gl,ruleId:alternateRule.id},ledger:{...mappedCommand.ledger,ruleRevisionId:alternateRule.id}};
  const alternateReview=await reviewCurrentLedger(alternateCommand);assert.match(alternateReview?.reviewPin??'',/^[a-f0-9]{64}$/);
  const alternateTarget={...draftTarget,ruleId:alternateRule.id,draftId:randomUUID()};
  await assert.rejects(savePayroll(alternateCommand,alternateTarget,alternateReview.reviewPin));
  assert.equal(await draftAuditCount(),priorDraftAudits+1);
  assert.equal(await db.glJournalDraft.count({where:{companyId:f.company.id}}),1);
  // Rehearse an explicitly supplied Project attendance attribution as an
  // unposted payrollReplacement. No D13 policy; the canonical source and amount
  // are reviewed independently, and live Project membership is required.
  const projectChoices=choices.map((c,i)=>i===0?{...c,decision:'OBSERVE'}:c);
  const projectCosts={...costFixture,costs:costFixture.costs.map(c=>c.employeeId===f.ot.id?{...c,suppliedTHB:'12.34'}:c),
   attributions:[...costFixture.attributions,{...site,kind:'ATTENDANCE',sourceId:f.pin.lineId,suppliedTHB:'12.34'}]};
  const projectCommand={...mappedCommand,choices:projectChoices,costs:projectCosts,
   debitMappings:[...debitMappings,{kind:'PROJECT',projectId:f.project.id,accountId:debitAccount.id}],
   ledger:{...mappedCommand.ledger,debitLines:[...mappedLines,{kind:'PROJECT',projectId:f.project.id,accountId:debitAccount.id,amountTHB:'12.34'}],
    balancingCredit:{accountId:creditAccount.id,amountTHB:'132.35'}}};
  const projectReview=await reviewCurrentLedger(projectCommand);
  assert.equal(projectReview?.debitSatang,'13235');assert.equal(projectReview.creditSatang,'13235');
  const payrollReplacement={...draftTarget,draftId:randomUUID(),expectedVersion:1,previous:{draftId:draftTarget.draftId,commandPin:savedPayroll.commandPin}};
  await assert.rejects(savePayroll(projectCommand,payrollReplacement,projectReview.reviewPin)); // actor has no Project membership
  const projectMember=await db.projectMember.create({data:{projectId:f.project.id,employeeId:f.attendance.id,projectRole:'Synthetic ledger fixture'}});
  await assert.rejects(savePayroll(projectCommand,{...payrollReplacement,previous:{...payrollReplacement.previous,commandPin:'0'.repeat(64)}},projectReview.reviewPin),/SYNTHETIC_REVIEWED_DRAFT_PREDECESSOR_HOLD/);
  assert.equal(await draftAuditCount(),priorDraftAudits+1);
  // Persisted correction cannot consume an unbound cost category mapping,
  // even with the valid pin for the complete source and live membership.
  const omittedMapping={...projectCommand,debitMappings:debitMappings};
  await assert.rejects(savePayroll(omittedMapping,payrollReplacement,projectReview.reviewPin),/ACC07_SYNTHETIC_PAYROLL_DRAFT_HOLD/);
  assert.equal(await db.glJournalDraft.count({where:{companyId:f.company.id}}),1);
  assert.equal(await draftAuditCount(),priorDraftAudits+1);
  assert.equal(await db.glJournal.count({where:{companyId:f.company.id}}),0);
  console.log('ACC07_PERSISTED_UNMAPPED_COST_NATIVE_DENIAL_PASS');
  const correctedPayroll=await savePayroll(projectCommand,payrollReplacement,projectReview.reviewPin);
  assert.equal(correctedPayroll.receipts[0].version,2);assert.equal(correctedPayroll.journalPosted,false);
  const recoveredCorrection=await recoverPayroll(projectCommand,payrollReplacement,projectReview.reviewPin,correctedPayroll.commandPin);
  assert.deepEqual(recoveredCorrection,{state:'SYNTHETIC_REVIEWED_JOURNAL_DRAFTS_RECOVERED',
   reviewPin:projectReview.reviewPin,commandPin:correctedPayroll.commandPin,receipts:correctedPayroll.receipts,
   debitSatang:'13235',creditSatang:'13235',correctionEvidence:correctedPayroll.correctionEvidence,writeCount:0,postingAuthorized:false,journalPosted:false});
  await assert.rejects(recoverPayroll()); // superseded draft cannot be recovered as latest
  await assert.rejects(recoverPayroll(projectCommand,{...payrollReplacement,previous:{...payrollReplacement.previous,commandPin:'0'.repeat(64)}},projectReview.reviewPin,correctedPayroll.commandPin));
  for(const privateId of [f.attendance.id,f.ot.id,f.pin.lineId,f.officePin.lineId])assert.ok(!JSON.stringify(recoveredCorrection).includes(privateId));
  assert.equal(await draftAuditCount(),priorDraftAudits+2);
  assert.deepEqual(await savePayroll(projectCommand,payrollReplacement,projectReview.reviewPin),correctedPayroll);
  const comparison=correctedPayroll.correctionEvidence;
  assert.equal(comparison?.state,'UNPOSTED_DRAFT_COMPARISON_ONLY');assert.equal(comparison.corrections.length,1);
  assert.equal(comparison.previousDebitSatang,'12001');assert.equal(comparison.replacementDebitSatang,'13235');
  assert.equal(comparison.basisDeltaSatang,'1234');assert.equal(comparison.postingAuthorized,false);
  const [c]=comparison.corrections;
  assert.equal(c.previousDraftId,draftTarget.draftId);assert.equal(c.replacementDraftId,payrollReplacement.draftId);
  assert.equal(c.previousCommandPin,savedPayroll.commandPin);assert.equal(c.replacementCommandPin,correctedPayroll.commandPin);
  assert.equal(c.offsetDebitSatang,'1234');assert.equal(c.offsetCreditSatang,'1234');
  assert.deepEqual(c.offsets,[
   {accountId:debitAccount.id,projectId:f.project.id,side:'DEBIT',amountSatang:'1234'},
   {accountId:creditAccount.id,projectId:null,side:'CREDIT',amountSatang:'1234'},
  ].sort((a,b)=>JSON.stringify([a.accountId,a.projectId]).localeCompare(JSON.stringify([b.accountId,b.projectId]))));
  assert.equal(c.journalPosted,false);assert.equal(c.postingAuthorized,false);
  for(const privateId of [f.attendance.id,f.ot.id,f.pin.lineId,f.officePin.lineId])assert.ok(!JSON.stringify(comparison).includes(privateId));
  assert.equal(await db.glJournal.count({where:{companyId:f.company.id}}),0);
  console.log('ACC07_UNPOSTED_CORRECTION_COMPARISON_NATIVE_PASS');
  const originalDraft=await db.glJournalDraft.findUniqueOrThrow({where:{id:draftTarget.draftId}});
  const newDraft=await db.glJournalDraft.findUniqueOrThrow({where:{id:payrollReplacement.draftId}});
  assert.equal(originalDraft.version,1);assert.equal(newDraft.version,2);assert.equal(originalDraft.sourceEventKey,newDraft.sourceEventKey);
  assert.ok(newDraft.lines.some(l=>l.projectId===f.project.id&&l.amount==='12.34'&&l.side==='DEBIT'));
  for(const privateId of [f.attendance.id,f.ot.id,f.pin.lineId,f.officePin.lineId])assert.ok(!JSON.stringify(newDraft.lines).includes(privateId));
  await assert.rejects(savePayroll()); // superseded original
  await db.projectMember.update({where:{id:projectMember.id},data:{isActive:false}});
  await assert.rejects(recoverPayroll(projectCommand,payrollReplacement,projectReview.reviewPin,correctedPayroll.commandPin));
  console.log('ACC07_EXACT_PAYROLL_DRAFT_READBACK_NATIVE_PASS');
  await assert.rejects(savePayroll(projectCommand,payrollReplacement,projectReview.reviewPin)); // revoked scope, even on replay
  // Dropping a former project's line must not bypass current authority over
  // that prior version or surface its offset through a fresh correction receipt.
  const noProjectReplacement={...draftTarget,draftId:randomUUID(),expectedVersion:2,
    previous:{draftId:payrollReplacement.draftId,commandPin:correctedPayroll.commandPin}};
  await assert.rejects(savePayroll(mappedCommand,noProjectReplacement,mappedReview.reviewPin));
  assert.equal(await db.glJournalDraft.count({where:{companyId:f.company.id}}),2);
  assert.equal(await draftAuditCount(),priorDraftAudits+2);
  const statement={
   fixture:'DISPOSABLE_PAYROLL_STATEMENT_TOTALS_ONLY',period:costFixture.period,
   rows:costFixture.costs.map(cost=>({
    employeeId:cost.employeeId,
    grossTHB:cost.employeeId===f.attendance.id?'110.01':'0.00',
    employeeDeductionsTHB:cost.employeeId===f.attendance.id?'10.01':'0.00',
    netTHB:cost.employeeId===f.attendance.id?'100.00':'0.00',
    employerChargesTHB:cost.employeeId===f.attendance.id?'10.00':'0.00',
   })),
  };
  const statementCommand={...mappedCommand,statement};
  const statementReview=await reviewCurrentLedger(statementCommand);
  assert.match(statementReview?.reviewPin??'',/^[a-f0-9]{64}$/);
  assert.equal(statementReview.statementTotals.state,'SYNTHETIC_PAYROLL_STATEMENT_TOTALS_RECONCILED');
  assert.equal(statementReview.statementTotals.employerCostSatang,'12001');
  assert.equal(statementReview.statementTotals.netSatang,'10000');
  assert.equal(statementReview.statementTotals.payslipIssued,false);
  assert.equal(statementReview.statementTotals.bankExportCreated,false);
  assert.deepEqual(await reviewCurrentLedger({...statementCommand,statement:{...statement,rows:statement.rows.toReversed()}},statementReview.reviewPin),statementReview);
  assert.equal(await reviewCurrentLedger(mappedCommand,statementReview.reviewPin),null);
  const differentStatement={...statement,rows:statement.rows.map(row=>row.employeeId===f.attendance.id?{...row,employeeDeductionsTHB:'10.02',netTHB:'99.99'}:row)};
  assert.equal((await reviewCurrentLedger({...statementCommand,statement:differentStatement}))?.statementTotals.netSatang,'9999');
  assert.equal(await reviewCurrentLedger({...statementCommand,statement:differentStatement},statementReview.reviewPin),null);
  assert.equal(await reviewCurrentLedger({...statementCommand,statement:{...statement,rows:statement.rows.map(row=>row.employeeId===f.attendance.id?{...row,employerChargesTHB:'10.01'}:row)}}),null);
  assert.equal(await reviewCurrentLedger({...statementCommand,actorId:f.outsider.id},statementReview.reviewPin),null);
  assert.ok(!JSON.stringify(statementReview).includes(f.attendance.id));
  const outputControls={
   fixture:'DISPOSABLE_PAYROLL_OUTPUT_CONTROL_ONLY',period:costFixture.period,
   componentRows:costFixture.costs.flatMap(cost=>[
    {employeeId:cost.employeeId,evidenceId:randomUUID(),kind:'GROSS',amountTHB:cost.employeeId===f.attendance.id?'100.00':'0.00'},
    {employeeId:cost.employeeId,evidenceId:randomUUID(),kind:'EMPLOYEE_DEDUCTION',amountTHB:cost.employeeId===f.attendance.id?'10.01':'0.00'},
    {employeeId:cost.employeeId,evidenceId:randomUUID(),kind:'EMPLOYER_CHARGE',amountTHB:cost.employeeId===f.attendance.id?'10.00':'0.00'},
    ...(cost.employeeId===f.attendance.id?[{employeeId:cost.employeeId,evidenceId:randomUUID(),kind:'GROSS',amountTHB:'10.01'}]:[]),
   ]),
   paymentRows:costFixture.costs.map(cost=>({
    employeeId:cost.employeeId,evidenceId:randomUUID(),amountTHB:cost.employeeId===f.attendance.id?'100.00':'0.00',
   })),
  };
  const outputCommand={...statementCommand,outputControls};
  const outputReview=await reviewCurrentLedger(outputCommand);
  assert.match(outputReview?.reviewPin??'',/^[a-f0-9]{64}$/);
  assert.equal(outputReview.outputTotals.state,'SYNTHETIC_PAYROLL_OUTPUT_CONTROLS_RECONCILED');
  assert.equal(outputReview.outputTotals.netSatang,'10000');
  assert.equal(outputReview.outputTotals.zeroNetCount,costFixture.costs.length-1);
  assert.equal(outputReview.outputTotals.paymentAuthorized,false);
  assert.equal(outputReview.outputTotals.payslipIssued,false);
  assert.equal(outputReview.outputTotals.bankExportCreated,false);
  assert.deepEqual(await reviewCurrentLedger({...outputCommand,outputControls:{...outputControls,
   componentRows:outputControls.componentRows.toReversed(),paymentRows:outputControls.paymentRows.toReversed()}},outputReview.reviewPin),outputReview);
  assert.equal(await reviewCurrentLedger(statementCommand,outputReview.reviewPin),null);
  assert.equal(await reviewCurrentLedger({...outputCommand,statement:undefined}),null);
  const replacedOutput={...outputControls,componentRows:outputControls.componentRows.map((row,index)=>index===0?{...row,evidenceId:randomUUID()}:row)};
  assert.equal((await reviewCurrentLedger({...outputCommand,outputControls:replacedOutput}))?.outputTotals.netSatang,'10000');
  assert.equal(await reviewCurrentLedger({...outputCommand,outputControls:replacedOutput},outputReview.reviewPin),null);
  assert.equal(await reviewCurrentLedger({...outputCommand,outputControls:{...outputControls,paymentRows:outputControls.paymentRows.slice(1)}}),null);
  const aliasedOutput={...outputControls,paymentRows:outputControls.paymentRows.map((row,index)=>index===0?{...row,evidenceId:outputControls.componentRows.find(line=>line.employeeId===row.employeeId).evidenceId}:row)};
  assert.equal(await reviewCurrentLedger({...outputCommand,outputControls:aliasedOutput}),null);
  assert.equal(await reviewCurrentLedger({...outputCommand,outputControls:aliasedOutput},outputReview.reviewPin),null);
  assert.equal(await reviewCurrentLedger({...outputCommand,actorId:f.outsider.id},outputReview.reviewPin),null);
  for(const privateId of [f.attendance.id,...outputControls.componentRows.map(row=>row.evidenceId),...outputControls.paymentRows.map(row=>row.evidenceId)])assert.ok(!JSON.stringify(outputReview).includes(privateId));
  for(const expectedPin of [undefined,outputReview.reviewPin]){
   const checks=[];
   const denyLateOutput=createOwnedCompanyPayrollLedgerReview(db,identity,async(tx,actorId,s)=>{
    checks.push(s.companyId);return await company(tx,actorId,s)&&checks.length===1;
   },employee,member);
   assert.equal(await denyLateOutput(outputCommand,expectedPin),null);
   assert.deepEqual(checks,[f.company.id,f.company.id]);
  }
  console.log('HR05_SYNTHETIC_OUTPUT_CONTROL_CUSTODY_NATIVE_PASS');
  console.log('ACC07_SYNTHETIC_STATEMENT_COST_CUSTODY_NATIVE_PASS');
  console.log('ACC07_SYNTHETIC_DEBIT_GROUP_CUSTODY_NATIVE_PASS');
  assert.equal(await reviewCurrentLedger({...currentLedgerCommand,actorId:f.outsider.id},currentLedger.reviewPin),null);
  assert.equal(await reviewCurrentLedger({
   ...currentLedgerCommand,gl:{...currentLedgerCommand.gl,fixtureDate:'2027-01-01'},
  },currentLedger.reviewPin),null);
  const shifted={
   ...currentLedgerCommand,
   costs:{...costFixture,
    costs:costFixture.costs.map(cost=>cost.employeeId===f.attendance.id?{...cost,unassignedTHB:'0.02'}:cost),
    attributions:[{...costFixture.attributions[0],suppliedTHB:'119.99'}],
   },
   ledger:{...ledger,debitLines:[
    {...ledger.debitLines[0],amountTHB:'119.99'},{...ledger.debitLines[1],amountTHB:'0.02'},
   ]},
  };
  assert.equal((await reviewCurrentLedger(shifted))?.debitSatang,'12001');
  assert.equal(await reviewCurrentLedger(shifted,currentLedger.reviewPin),null);
  denied=f.leave.id;
  assert.equal(await reviewCurrentLedger(currentLedgerCommand,currentLedger.reviewPin),null);
  denied=null;
  await db.glAccount.update({where:{id:debitAccount.id},data:{isActive:false}});
  assert.equal(await reviewCurrentLedger(currentLedgerCommand,currentLedger.reviewPin),null);
  await db.glAccount.update({where:{id:debitAccount.id},data:{isActive:true}});
  await db.glPeriod.update({where:{id:glPeriod.id},data:{closedAt:date('2027-01-01')}});
  assert.equal(await reviewCurrentLedger(currentLedgerCommand,currentLedger.reviewPin),null);
  assert.equal(await db.glJournal.count({where:{companyId:f.company.id}}),0);
  assert.equal(await db.glJournalDraft.count({where:{companyId:f.company.id}}),2);
  denied=f.leave.id;
  assert.equal((await readCostInputs()).reason,'PAYROLL_READINESS_DENIED');
  denied=null;
  console.log('HR_D13_COST_SOURCE_REHEARSAL_NATIVE_PASS');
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
   const a=await tx.approvalInstance.create({data:{companyId:f.company.id,approvalWorkflowId:f.approvalWorkflow.id,entityType:'HR_WORK_REQUEST_REVISION',entityId:id,currentStepNo:1,approvalState:'SUBMITTED'}});
   await tx.hrWorkRequestRevision.create({data:{id,companyId:f.company.id,requestId:f.l.requestId,version:2,operation:'CORRECTION',employmentRevisionId:f.leave.revisionId,projectId:null,makerUserId:f.actor.id,approvalInstanceId:a.id,leaveType:'synthetic',reason:'synthetic correction'}});
   await tx.hrWorkRequestDay.create({data:{companyId:f.company.id,revisionId:id,workDate:day,leavePortion:'HALF_AM'}});
   await tx.hrWorkRequest.update({where:{id:f.l.requestId},data:{currentVersion:2}});
   await tx.approvalAction.create({data:{approvalInstanceId:a.id,approvalStepId:f.step.id,action:'RETURN',actionByUserId:f.checker.id,comment:'Synthetic correction return'}});
   await tx.approvalInstance.update({where:{id:a.id},data:{approvalState:'RETURNED',completedAt:new Date()}});
  },{isolationLevel:'Serializable'});
  assert.equal((await workflow.verify(command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
  assert.equal((await workflow.capture(command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
  const replacement={...command,requestId:randomUUID()};assert.deepEqual(await workflow.capture(replacement),receipt(replacement.requestId));

  const calendarDays=Array.from({length:15},(_,i)=>{
   const date=start.slice(0,8)+String(i+1).padStart(2,'0');
   return [{projectId:null,date,kind:[5,12].includes(i)?'WEEKLY_REST':'WORK_DAY'},
    {projectId:f.project.id,date,kind:[1,9].includes(i)?'WEEKLY_REST':'WORK_DAY'}];
  });
  const revisions=[
   {companyId:f.company.id,revisionId:randomUUID(),effectiveFrom:start,effectiveUntil:'2026-12-08',days:calendarDays.slice(0,7).flat()},
   {companyId:f.company.id,revisionId:randomUUID(),effectiveFrom:'2026-12-08',effectiveUntil:null,days:calendarDays.slice(7).flat()},
  ];
  let supplied=[],calendarReads=0;
  calendarWorkflow=create(db,identity,company,employee,member,async(tx,scope)=>{
   assert.equal(scope.companyId,f.company.id);
   assert.deepEqual(await tx.$queryRaw`SELECT current_setting('transaction_read_only') AS "readOnly"`,[{readOnly:'on'}]);
   calendarReads++;
   return supplied;
  });
  const calendarCommand={...command,requestId:randomUUID()};
  assert.equal((await calendarWorkflow.capture(calendarCommand)).reason,'PAYROLL_CALENDAR_EFFECTIVE_DATE_PENDING');
  supplied=[{...revisions[0],companyId:f.foreign.id},revisions[1]];
  assert.equal((await calendarWorkflow.capture(calendarCommand)).reason,'PAYROLL_CALENDAR_REVISION_HOLD');
  supplied=[revisions[0],{...revisions[1],effectiveFrom:'2026-12-07'}];
  assert.equal((await calendarWorkflow.capture(calendarCommand)).reason,'PAYROLL_CALENDAR_OVERLAP_HOLD');
  supplied=[revisions[0],{...revisions[1],days:revisions[1].days.slice(1)}];
  assert.equal((await calendarWorkflow.capture(calendarCommand)).reason,'PAYROLL_CALENDAR_DAY_MISSING');
  supplied=[revisions[0],{...revisions[1],days:[...revisions[1].days,{projectId:randomUUID(),date:'2026-12-08',kind:'WORK_DAY'}]}];
  assert.equal((await calendarWorkflow.capture(calendarCommand)).reason,'PAYROLL_CALENDAR_SCOPE_HOLD');
  supplied=revisions;
  assert.deepEqual(await calendarWorkflow.capture(calendarCommand),receipt(calendarCommand.requestId));
  assert.deepEqual(await calendarWorkflow.verify(calendarCommand),{...receipt(calendarCommand.requestId),state:'SYNTHETIC_SOURCE_VERIFIED'});
  const beforeDenied=calendarReads;
  assert.equal((await calendarWorkflow.verify({...calendarCommand,scope:{companyId:f.foreign.id}})).reason,'PAYROLL_READINESS_DENIED');
  assert.equal(calendarReads,beforeDenied);
  supplied=[revisions[0],{...revisions[1],days:revisions[1].days.map((r,i)=>i===0?{...r,kind:'HOLIDAY'}:r)}];
  assert.equal((await calendarWorkflow.verify(calendarCommand)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
  const untouched=await readSyntheticTcjCalendar(db,f.foreign.id,undefined,async()=>assert.fail('MKE must not load TCJ evidence'));
  assert.deepEqual(untouched,{state:'EXISTING_COMPANY_CALENDAR'});
  console.log('HR_TCJ_EFFECTIVE_DATED_CALENDAR_SOURCE_PASS');

  let checkerEligible=true, revokeDuringRead=false, checkerSourceReads=0;
  const authorizeChecker=async(tx,actorId,scope)=>checkerEligible&&actorId===f.checker.id&&scope.companyId===f.company.id&&
   !!await tx.user.findFirst({where:{id:actorId,companyId:scope.companyId,isActive:true},select:{id:true}});
  const pair={makerId:f.actor.id,checkerId:f.checker.id,authorizeChecker};
  assert.throws(()=>create(db,identity,company,employee,member,undefined,{...pair,checkerId:f.actor.id}),/PAYROLL_READINESS_REVIEW_PAIR_INVALID/);
  async function pairEmployee(tx,actorId,s){
   if(actorId===f.actor.id)return employee(tx,actorId,s);
   if(actorId!==f.checker.id||s.companyId!==f.company.id||!employees.has(s.employeeId))return false;
   checkerSourceReads++;
   if(revokeDuringRead)checkerEligible=false;
   return !!await tx.employee.findFirst({where:{id:s.employeeId,companyId:s.companyId},select:{id:true}});
  }
  const pairMember=async(tx,actorId,s)=>await pairEmployee(tx,actorId,s)&&s.employeeId!==denied&&allowed.has(s.employeeId)&&allowed.get(s.employeeId)===s.projectId;
  pairedWorkflow=create(db,identity,company,pairEmployee,pairMember,async()=>supplied,pair);
  const preparation={...command,requestId:randomUUID()};
  const checkerCommand={...preparation,actorId:f.checker.id};
  supplied=revisions;
  assert.equal((await pairedWorkflow.verify(checkerCommand)).reason,'PAYROLL_READINESS_RECEIPT_UNAVAILABLE');
  const readCount=checkerSourceReads;
  assert.equal((await pairedWorkflow.capture(checkerCommand)).reason,'PAYROLL_READINESS_DENIED');
  assert.equal((await pairedWorkflow.verify(preparation)).reason,'PAYROLL_READINESS_DENIED');
  assert.equal((await pairedWorkflow.verify({...checkerCommand,actorId:f.outsider.id})).reason,'PAYROLL_READINESS_DENIED');
  assert.equal(checkerSourceReads,readCount);
  const captures=await Promise.all([pairedWorkflow.capture(preparation),pairedWorkflow.capture(preparation)]);
  for(const captured of captures)assert.deepEqual(captured,receipt(preparation.requestId));
  assert.deepEqual(await pairedWorkflow.verify(checkerCommand),{...receipt(preparation.requestId),state:'SYNTHETIC_SOURCE_VERIFIED'});
  checkerEligible=false;
  assert.equal((await pairedWorkflow.verify(checkerCommand)).reason,'PAYROLL_READINESS_DENIED');
  checkerEligible=true;revokeDuringRead=true;
  assert.equal((await pairedWorkflow.verify(checkerCommand)).reason,'PAYROLL_READINESS_DENIED');
  checkerEligible=true;revokeDuringRead=false;
  supplied=[revisions[0],{...revisions[1],days:revisions[1].days.map((r,i)=>i===0?{...r,kind:'HOLIDAY'}:r)}];
  assert.equal((await pairedWorkflow.verify(checkerCommand)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
  const corrections = [randomUUID(), randomUUID()].map(requestId => ({
   ...preparation, requestId, supersedesRequestId: preparation.requestId,
  }));
  const corrected = await Promise.all(corrections.map(correction => pairedWorkflow.capture(correction)));
  const admitted = corrected.findIndex(result => result.state === 'SYNTHETIC_SOURCE_SNAPSHOT');
  assert.notEqual(admitted, -1);
  const winningCorrection = corrections[admitted];
  const correctedReceipt = {...receipt(winningCorrection.requestId), supersedesRequestId: preparation.requestId};
  assert.deepEqual(corrected[admitted], correctedReceipt);
  assert.equal(corrected[1-admitted].reason, 'PAYROLL_READINESS_CORRECTION_CONFLICT');
  assert.deepEqual(await pairedWorkflow.capture(winningCorrection), correctedReceipt);
  assert.deepEqual(await pairedWorkflow.verify({...winningCorrection, actorId: f.checker.id}), {
   ...correctedReceipt, state: 'SYNTHETIC_SOURCE_VERIFIED',
  });
  supplied = revisions;
  assert.equal((await pairedWorkflow.verify(checkerCommand)).reason, 'PAYROLL_READINESS_SUPERSEDED');
  console.log('HR05_SYNTHETIC_INDEPENDENT_CHECKER_SOURCE_PASS');

  const correctionChecker = {...winningCorrection, actorId: f.checker.id};
  assert.equal((await pairedWorkflow.lock(correctionChecker)).reason, 'PAYROLL_READINESS_SOURCE_CHANGED');
  supplied = [revisions[0], {...revisions[1], days: revisions[1].days.map((r, i) => i === 0 ? {...r, kind: 'HOLIDAY'} : r)}];
  revokeDuringRead = true;
  assert.equal((await pairedWorkflow.lock(correctionChecker)).reason, 'PAYROLL_READINESS_DENIED');
  checkerEligible = true;
  revokeDuringRead = false;
  const competingPreparation = {...preparation, requestId: randomUUID()};
  assert.deepEqual(await pairedWorkflow.capture(competingPreparation), receipt(competingPreparation.requestId));
  const competingChecker = {...competingPreparation, actorId: f.checker.id};
  const locks = await Promise.all([pairedWorkflow.lock(correctionChecker), pairedWorkflow.lock(competingChecker)]);
  const locked = locks.findIndex(result => result.state === 'SYNTHETIC_SOURCE_LOCKED');
  assert.notEqual(locked, -1);
  assert.equal(locks[1 - locked].reason, 'PAYROLL_READINESS_PERIOD_LOCKED');
  const chosen = [correctionChecker, competingChecker][locked];
  const expectedLock = {
   ...receipt(chosen.requestId),
   ...(chosen.supersedesRequestId === undefined ? {} : {supersedesRequestId: chosen.supersedesRequestId}),
   state: 'SYNTHETIC_SOURCE_LOCKED',
  };
  assert.deepEqual(locks[locked], expectedLock);
  assert.deepEqual(await pairedWorkflow.lock(chosen), expectedLock);
  assert.equal((await pairedWorkflow.capture({
   ...preparation, requestId: randomUUID(), supersedesRequestId: chosen.requestId,
  })).reason, 'PAYROLL_READINESS_PERIOD_LOCKED');
  console.log('HR05_SYNTHETIC_REVIEWED_PERIOD_LOCK_NATIVE_PASS');

  // Append through the existing office lifecycle, including the migration's
  // immutable history and current-version checks. Earlier journeys use v1.
  const overlappingRevision = await db.$transaction(async tx => {
   await admit(tx);
   const prior = await tx.hrAttendanceBatch.findUniqueOrThrow({where:{id:f.officePin.batchId}});
   assert.equal(prior.currentVersion, f.officePin.version);
   const version = prior.currentVersion + 1;
   const revision = await tx.hrAttendanceRevision.create({data:{
    companyId:f.company.id, batchId:prior.id, version, state:'SUBMITTED',
    action:'OFFICE_SAVE', actorUserId:f.actor.id, reason:'Synthetic overlap review fixture',
   }});
   const lines = [];
   for(const [startMinute,endMinute] of [[900,1080],[1050,1110]]) {
    lines.push(await tx.hrAttendanceLine.create({data:{
     companyId:f.company.id, revisionId:revision.id, employeeId:f.attendance.id,
     employmentRevisionId:f.attendance.revisionId, workDate:day,
     startMinute, endMinute, workType:'synthetic',
    }}));
   }
   await tx.hrAttendanceBatch.update({where:{id:prior.id},data:{currentVersion:version}});
   return {revision,lines};
  },{isolationLevel:'Serializable'});
  assert.equal((await readCostInputs()).reason,'PAYROLL_PERIOD_INPUT_HOLD');
  assert.equal((await workflow.capture({...command,requestId:randomUUID()})).reason,'PAYROLL_READINESS_SOURCE_HOLD');

  const companyWhere = {companyId:f.company.id};
  const rowCounts = () => Promise.all([
   db.hrAttendanceRevision.count({where:companyWhere}),
   db.hrAttendanceLine.count({where:companyWhere}),
   db.hrActualOvertimeEvidence.count({where:companyWhere}),
   db.glJournalDraft.count({where:companyWhere}),
   db.glJournal.count({where:companyWhere}),
  ]);
  const beforeReview = await rowCounts();
  let revokeDuringHoldRead = false, holdCompanyAllowed = true;
  const reviewCurrentHolds = createOwnedCompanyPayrollAttendanceHoldReview(db, identity,
   async (tx, actorId, scope) => {
    assert.deepEqual(await tx.$queryRaw`SELECT current_setting('transaction_read_only') AS "readOnly", current_setting('transaction_isolation') AS isolation`,
     [{readOnly:'on',isolation:'serializable'}]);
    return holdCompanyAllowed && await company(tx,actorId,scope);
   }, employee, async (tx,actorId,scope) => {
    if(revokeDuringHoldRead)holdCompanyAllowed = false;
    return member(tx,actorId,scope);
   });
  const holds = overlappingRevision.lines.map(({id,revisionId}) => ({
   lineId:id, revisionId, reference:'synthetic overlap disposition',
  }));
  const holdCommand = {
   fixture:'DISPOSABLE_PAYROLL_ATTENDANCE_HOLD_REVIEW_ONLY',
   actorId:f.actor.id, scope:command.scope, periodStart:start, holds,
  };
  const holdReceipt = await reviewCurrentHolds(holdCommand);
  assert.match(holdReceipt?.reviewPin??'',/^[a-f0-9]{64}$/);
  assert.deepEqual(holdReceipt,{
   state:'SYNTHETIC_CANONICAL_ATTENDANCE_HOLD_REVIEW_ONLY',
   overlappingDays:1, heldSources:2, overlappingClockMinutes:30, duplicateObservedMinutes:30,
   reviewPin:holdReceipt.reviewPin, payableInputVerified:false, ...flags,
  });
  assert.deepEqual(await reviewCurrentHolds({...holdCommand,holds:holds.toReversed()},holdReceipt.reviewPin),holdReceipt);
  for(const invalidHolds of [
   holds.slice(1),
   [{...holds[0],revisionId:f.officePin.revisionId},holds[1]],
   [...holds,{lineId:f.pin.lineId,revisionId:f.pin.revisionId,reference:'unrelated attendance'}],
   [holds[0],holds[0],holds[1]],
  ])assert.equal(await reviewCurrentHolds({...holdCommand,holds:invalidHolds}),null);
  assert.equal(await reviewCurrentHolds(holdCommand,'0'.repeat(64)),null);
  assert.equal(await reviewCurrentHolds({...holdCommand,actorId:f.outsider.id},holdReceipt.reviewPin),null);
  assert.equal(await reviewCurrentHolds({...holdCommand,scope:{companyId:f.foreign.id}},holdReceipt.reviewPin),null);
  denied=f.attendance.id;
  assert.equal(await reviewCurrentHolds(holdCommand,holdReceipt.reviewPin),null);
  denied=null;
  revokeDuringHoldRead=true;
  assert.equal(await reviewCurrentHolds(holdCommand,holdReceipt.reviewPin),null);
  assert.equal(holdCompanyAllowed,false);
  assert.deepEqual(await rowCounts(),beforeReview);
  console.log('HR04_CANONICAL_ATTENDANCE_OVERLAP_NATIVE_PASS');

  assert.equal(await db.company.count(),2);assert.equal(await db.employee.count(),5);assert.equal(await db.hrActualOvertimeEvidence.count(),1);
  console.log('HR_PAYROLL_R15_OWNED_PERIOD_NATIVE_PASS');
 }finally{try{pairedWorkflow?.close();calendarWorkflow?.close();writeProbe?.close();workflow?.close();}finally{await db.$disconnect();}}
});
