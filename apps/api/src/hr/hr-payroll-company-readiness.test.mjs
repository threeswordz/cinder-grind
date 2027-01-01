import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createSyntheticCompanyPayrollReadinessWorkflow as create,createSyntheticPayrollReadinessWorkflow as createSingle,createSyntheticCompanyRosterPayrollReadinessWorkflow as createRoster,createSyntheticCompanyAttendancePayrollReadinessWorkflow as createAttendance,createSyntheticCompanyPeriodPayrollReadinessWorkflow as createPeriod} from '../../dist/hr/hr-payroll-canonical-source.js';
const previous=process.env.NODE_ENV;process.env.NODE_ENV='test';
test.after(()=>{if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous;});
const start='2026-12-01';
async function fixture(fn){
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE hr_work_requests(id TEXT PRIMARY KEY,company_id TEXT,employee_id TEXT,kind TEXT,current_version INTEGER);
 CREATE TABLE hr_work_request_revisions(id TEXT PRIMARY KEY,company_id TEXT,request_id TEXT,version INTEGER,operation TEXT,approval_instance_id TEXT,project_id TEXT);
 CREATE TABLE hr_work_request_days(company_id TEXT,revision_id TEXT,work_date TEXT,requested_overtime_minutes INTEGER);
 CREATE TABLE approval_instances(id TEXT PRIMARY KEY,approval_state TEXT,company_id TEXT,entity_type TEXT,entity_id TEXT);
 CREATE TABLE company_authority(actor TEXT,company TEXT,allowed INTEGER);
 CREATE TABLE member_authority(actor TEXT,company TEXT,employee TEXT,project TEXT,allowed INTEGER);`);
 const companyId=randomUUID(),actorId=randomUUID(),command={requestId:randomUUID(),actorId,scope:{companyId},periodStart:start},records=new Map();
 let populationReads=0,memberReads=0,sourceReads=0,companyChecks=0,memberChecks=0,commits=0,rollbacks=0,fail=false,denyAfter=false,omit=false,pause=null;
 db.prepare('INSERT INTO company_authority VALUES(?,?,1)').run(actorId,companyId);
 function add({employeeId=randomUUID(),projectId=randomUUID(),company=companyId,day=start,state='APPROVED',actual=60,kind='OVERTIME'}={}){
  const id=randomUUID(),requestId=randomUUID(),maker=randomUUID(),employmentRevisionId=randomUUID(),approvalId=randomUUID(),date=new Date(day+'T00:00:00Z');
  db.prepare('INSERT INTO hr_work_requests VALUES(?,?,?,?,?)').run(requestId,company,employeeId,kind,1);
  db.prepare('INSERT INTO hr_work_request_revisions VALUES(?,?,?,?,?,?,?)').run(id,company,requestId,1,'REQUEST',approvalId,projectId);
  db.prepare('INSERT INTO hr_work_request_days VALUES(?,?,?,?)').run(company,id,day,90);
  db.prepare('INSERT INTO approval_instances VALUES(?,?,?,?,?)').run(approvalId,state,company,'HR_WORK_REQUEST_REVISION',id);
  db.prepare('INSERT INTO member_authority VALUES(?,?,?,?,1)').run(actorId,company,employeeId,projectId);
  const pin={batchId:randomUUID(),revisionId:randomUUID(),version:1,lineId:randomUUID()};
  const row={id,companyId:company,projectId,makerUserId:maker,version:1,operation:'REQUEST',employmentRevisionId,request:{companyId:company,employeeId,kind,currentVersion:1},employmentRevision:{id:employmentRevisionId,companyId:company,employment:{companyId:company,employeeId}},approvalInstance:{companyId:company,entityType:'HR_WORK_REQUEST_REVISION',entityId:id,approvalState:state},days:[{companyId:company,revisionId:id,workDate:date,requestedOvertimeMinutes:90}]};
  const saved={id:randomUUID(),revisionId:id,companyId:company,workDate:date,actorUserId:maker,requestedMinutes:90,actualMinutes:actual,excessReason:'SYNTHETIC private reason',attendancePins:[pin],selectedIntervals:actual?[{...pin,startMinute:900,endMinute:900+actual}]:[]};
  const line={...pin,companyId:company,employeeId,employmentRevisionId,sourceProjectId:projectId,workCompanyId:company,workProjectId:projectId,allocationId:null,workDate:day,startMinute:900,endMinute:1080,recordedMinutes:180};
  const result={id,employeeId,projectId,row,saved,line};records.set(id,result);return result;
 }
 const tx={$queryRaw:async(parts,...values)=>{
  assert.equal(db.isTransaction,true);const sql=parts.join('?');
  if(sql.includes('current_setting'))return [{level:'serializable'}];
  if(sql.includes('FROM employees e'))return db.prepare(sql.replace(/CAST\(\? AS uuid\)/g,'?')).all(...values).map(r=>({...r,isActive:r.isActive===1?true:r.isActive===0?false:r.isActive}));
  if(sql.includes('FROM hr_attendance_batches b')&&sql.includes('employmentEmployeeId'))return db.prepare(sql.replace(/CAST\(\? AS (uuid|date)\)/g,'?')).all(...values);
  if(sql.includes('FROM hr_employments h JOIN hr_employment_revisions r'))return db.prepare(sql.replace(/CAST\(\? AS uuid\)/g,'?')).all(...values);
  if(sql.includes('FROM hr_work_request_days')){
   const result=db.prepare(sql.replace(/CAST\(\? AS (uuid|date)\)/g,'?')).all(...values);
   if(sql.includes('SELECT q.employee_id')){populationReads++;return result;}
   memberReads++;return omit?result.slice(1):result;
  }
  assert.match(sql,/r.version = b.current_version AND r.state = 'SUBMITTED'/);
  sourceReads++;const [company,project,,employee,day]=values;
  return [...records.values()].filter(r=>r.line.companyId===company&&(r.projectId??'OFFICE')===project&&r.employeeId===employee&&r.line.workDate===day).map(r=>r.line);
 },hrWorkRequestRevision:{findFirst:async({where})=>{assert.equal(db.isTransaction,true);const r=records.get(where.id);assert.equal(r.row.companyId,where.companyId);assert.equal(r.employeeId,where.request.employeeId);assert.equal(r.projectId,where.projectId);return r.row;}},hrActualOvertimeEvidence:{findUnique:async({where})=>records.get(where.revisionId_workDate.revisionId)?.saved??null}};
 const run=async work=>{db.exec('BEGIN');let result;try{result=await work(tx);if(fail){fail=false;throw Error('SYNTHETIC private reason');}db.exec('COMMIT');commits++;}catch(e){db.exec('ROLLBACK');rollbacks++;throw e;}const wait=pause;pause=null;if(wait)await wait();return result;};
 const companyAuth=async(t,actor,scope)=>{assert.equal(t,tx);assert.equal(db.isTransaction,true);companyChecks++;return db.prepare('SELECT allowed FROM company_authority WHERE actor=? AND company=?').get(actor,scope.companyId)?.allowed===1;};
 const memberAuth=async(t,actor,scope)=>{assert.equal(t,tx);assert.equal(db.isTransaction,true);memberChecks++;assert.ok(Object.isFrozen(scope));if(denyAfter&&sourceReads>0)return false;return db.prepare('SELECT allowed FROM member_authority WHERE actor=? AND company=? AND employee=? AND project IS ?').get(actor,scope.companyId,scope.employeeId,scope.projectId)?.allowed===1;};
 const workflow=create(run,companyAuth,memberAuth);
 try{await fn({db,companyId,actorId,command,records,add,workflow,run,companyAuth,memberAuth,stats:()=>({populationReads,memberReads,sourceReads,companyChecks,memberChecks,commits,rollbacks}),fail(){fail=true;},denyAfter(v){denyAfter=v;},omit(v){omit=v;},pause(fn){pause=fn;}});}finally{workflow.close();db.close();}
}
const expected=id=>({state:'SYNTHETIC_SOURCE_SNAPSHOT',requestId:id,sourceCompletenessConfirmed:false,calculationAuthorized:false,exportAuthorized:false,postingAuthorized:false});
test('company population discovers multiple employees and Projects plus office; exact scoped readback and confidential replay',()=>fixture(async f=>{
 const a=f.add({actual:0}),b=f.add({employeeId:a.employeeId,day:'2026-12-02'}),c=f.add({projectId:null});f.add({company:randomUUID()});f.add({day:'2026-12-16'});f.add({kind:'LEAVE'});
 const result=await f.workflow.capture(f.command);assert.deepEqual(result,expected(f.command.requestId));assert.ok(Object.isFrozen(result));assert.deepEqual(f.stats(),{populationReads:1,memberReads:3,sourceReads:3,companyChecks:2,memberChecks:6,commits:1,rollbacks:0});
 for(const secret of [a.employeeId,b.projectId,c.saved.id,c.saved.excessReason])assert.equal(JSON.stringify(result).includes(secret),false);
 assert.deepEqual(await f.workflow.verify(f.command),{...result,state:'SYNTHETIC_SOURCE_VERIFIED'});
}));
test('company-level denial occurs before population query, member denial before individual evidence reads',()=>fixture(async f=>{
 const a=f.add();f.add();assert.equal((await f.workflow.capture({...f.command,actorId:randomUUID()})).reason,'PAYROLL_READINESS_DENIED');assert.equal(f.stats().populationReads,0);
 f.db.prepare('UPDATE member_authority SET allowed=0 WHERE employee=?').run(a.employeeId);assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_DENIED');assert.equal(f.stats().memberReads,0);assert.equal(f.stats().sourceReads,0);
}));
test('member authorization loss after population read never commits a receipt',()=>fixture(async f=>{
 f.add();f.add();f.denyAfter(true);assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_DENIED');f.denyAfter(false);assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_RECEIPT_UNAVAILABLE');assert.deepEqual(await f.workflow.capture(f.command),expected(f.command.requestId));
}));
test('added persisted request scope invalidates replay, and removing it restores exact original snapshot',()=>fixture(async f=>{
 f.add();f.add();assert.deepEqual(await f.workflow.capture(f.command),expected(f.command.requestId));const b=f.add();assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');f.db.prepare('DELETE FROM hr_work_request_days WHERE revision_id=?').run(b.id);assert.equal((await f.workflow.verify(f.command)).state,'SYNTHETIC_SOURCE_VERIFIED');
}));
test('missing capture or unresolved approval holds entire Company population, never a partial snapshot',()=>fixture(async f=>{
 f.add();const b=f.add();const saved=b.saved;b.saved=null;assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_SOURCE_HOLD');b.saved=saved;const c=f.add({state:'SUBMITTED'});assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_SOURCE_HOLD');f.db.prepare('DELETE FROM hr_work_request_days WHERE revision_id=?').run(c.id);assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_RECEIPT_UNAVAILABLE');assert.deepEqual(await f.workflow.capture(f.command),expected(f.command.requestId));
}));
test('global duplicate capture identity or attendance pin across scopes is held',()=>fixture(async f=>{
 const a=f.add(),b=f.add();const id=b.saved.id;b.saved.id=a.saved.id;assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_SOURCE_HOLD');b.saved.id=id;
 b.line.lineId=a.line.lineId;b.saved.attendancePins[0].lineId=a.line.lineId;b.saved.selectedIntervals[0].lineId=a.line.lineId;assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_SOURCE_HOLD');
}));
test('missing exact scoped census membership and empty company census are holds, not zero payroll',()=>fixture(async f=>{
 assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_SOURCE_HOLD');f.add();f.add();f.omit(true);assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_SOURCE_HOLD');f.omit(false);assert.deepEqual(await f.workflow.capture(f.command),expected(f.command.requestId));
}));
test('actual rollback and concurrent changed population publication do not replace earlier commitment',()=>fixture(async f=>{
 f.add();f.fail();assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_TRANSACTION_HOLD');assert.equal(f.stats().rollbacks,1);
 let enter,release;const entered=new Promise(r=>enter=r),gate=new Promise(r=>release=r);f.pause(async()=>{enter();await gate;});const first=f.workflow.capture(f.command);await entered;f.add();const winner=await f.workflow.capture(f.command);assert.deepEqual(winner,expected(f.command.requestId));release();assert.equal((await first).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
}));
test('company population bound holds before member reads and non-test gate rejects construction',()=>fixture(async f=>{
 for(let i=0;i<129;i++)f.add();assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_SOURCE_HOLD');assert.equal(f.stats().memberReads,0);
 process.env.NODE_ENV='production';try{assert.throws(()=>create(f.run,f.companyAuth,f.memberAuth),/PAYROLL_ACTIVATION_HOLD/);}finally{process.env.NODE_ENV='test';}
}));
test('Company permission without full member authority reveals neither known nor unknown receipt existence',()=>fixture(async f=>{
 const a=f.add();f.add();assert.deepEqual(await f.workflow.capture(f.command),expected(f.command.requestId));const reads=f.stats().memberReads;
 f.db.prepare('UPDATE member_authority SET allowed=0 WHERE employee=?').run(a.employeeId);
 for(const requestId of [f.command.requestId,randomUUID()])for(const op of ['capture','verify'])assert.equal((await f.workflow[op]({...f.command,requestId})).reason,'PAYROLL_READINESS_DENIED');
 assert.equal(f.stats().memberReads,reads);
}));
test('refactored shared engine retains single-scope source and verification contract independently of Company population',()=>fixture(async f=>{
 const a=f.add();f.add();const workflow=createSingle(f.run,f.memberAuth),command={...f.command,scope:{companyId:f.companyId,employeeId:a.employeeId,projectId:a.projectId}};
 try{assert.equal((await workflow.verify(command)).reason,'PAYROLL_READINESS_RECEIPT_UNAVAILABLE');assert.deepEqual(await workflow.capture(command),expected(command.requestId));assert.deepEqual(await workflow.verify(command),{...expected(command.requestId),state:'SYNTHETIC_SOURCE_VERIFIED'});assert.equal(f.stats().populationReads,0);assert.equal(f.stats().memberReads,2);}finally{workflow.close();}
}));

test('R12 canonical roster wrapper binds actual Company OT census to all master employees, including no-OT and absent employment',()=>fixture(async f=>{
 f.db.exec(`CREATE TABLE employees(id TEXT,company_id TEXT,is_active INTEGER);
 CREATE TABLE hr_employments(id TEXT,company_id TEXT,employee_id TEXT,current_version INTEGER);
 CREATE TABLE hr_employment_revisions(id TEXT,company_id TEXT,employment_id TEXT,version INTEGER,start_date TEXT,end_date TEXT);
 CREATE TABLE roster_authority(employee TEXT,allowed INTEGER);`);
 const a=f.add({actual:0}),b=f.add({projectId:null}),noOt=randomUUID();
 function addRoster(employee){f.db.prepare('INSERT INTO employees VALUES(?,?,1)').run(employee,f.companyId);f.db.prepare('INSERT INTO roster_authority VALUES(?,1)').run(employee);}
 for(const id of [a.employeeId,b.employeeId,noOt])addRoster(id);
 let checks=0;
 const authorizeEmployee=async(t,actor,scope)=>{assert.equal(f.db.isTransaction,true);assert.equal(actor,f.actorId);assert.equal(scope.companyId,f.companyId);checks++;return f.db.prepare('SELECT allowed FROM roster_authority WHERE employee=?').get(scope.employeeId)?.allowed===1;};
 const workflow=createRoster(f.run,f.companyAuth,authorizeEmployee,f.memberAuth);
 try{
  assert.deepEqual(await workflow.capture(f.command),expected(f.command.requestId));
  assert.equal(checks,6);assert.equal(f.stats().memberReads,2);assert.equal(f.stats().sourceReads,2);
  const added=randomUUID();addRoster(added);
  assert.equal((await workflow.verify(f.command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
  f.db.prepare('UPDATE roster_authority SET allowed=0 WHERE employee=?').run(noOt);
  const reads=f.stats().sourceReads;
  for(const requestId of [f.command.requestId,randomUUID()])assert.equal((await workflow.verify({...f.command,requestId})).reason,'PAYROLL_READINESS_DENIED');
  assert.equal(f.stats().sourceReads,reads);
 }finally{workflow.close();}
}));

test('R13 canonical attendance wrapper binds roster, actual OT census and attendance-only scope to one receipt',()=>fixture(async f=>{
 f.db.exec(`CREATE TABLE employees(id TEXT,company_id TEXT,is_active INTEGER);
 CREATE TABLE hr_employments(id TEXT,company_id TEXT,employee_id TEXT,current_version INTEGER);
 CREATE TABLE hr_employment_revisions(id TEXT,company_id TEXT,employment_id TEXT,version INTEGER,start_date TEXT,end_date TEXT);
 CREATE TABLE hr_attendance_batches(id TEXT,company_id TEXT,project_id TEXT,scope_key TEXT,period_start TEXT,current_version INTEGER);
 CREATE TABLE hr_attendance_revisions(id TEXT,company_id TEXT,batch_id TEXT,version INTEGER,state TEXT);
 CREATE TABLE hr_attendance_lines(id TEXT,company_id TEXT,revision_id TEXT,employee_id TEXT,employment_revision_id TEXT,work_date TEXT);
 CREATE TABLE roster_authority(employee TEXT,allowed INTEGER);`);
 const a=f.add({actual:0}),b=f.add({projectId:null,kind:'LEAVE'});
 for(const record of [a,b]){
  const l=record.line,employmentId=randomUUID();
  f.db.prepare('INSERT INTO employees VALUES(?,?,1)').run(l.employeeId,f.companyId);
  f.db.prepare('INSERT INTO roster_authority VALUES(?,1)').run(l.employeeId);
  f.db.prepare('INSERT INTO hr_employments VALUES(?,?,?,1)').run(employmentId,f.companyId,l.employeeId);
  f.db.prepare('INSERT INTO hr_employment_revisions VALUES(?,?,?,1,?,NULL)').run(l.employmentRevisionId,f.companyId,employmentId,'2026-01-01');
  f.db.prepare('INSERT INTO hr_attendance_batches VALUES(?,?,?,?,?,1)').run(l.batchId,f.companyId,l.sourceProjectId,l.sourceProjectId??'OFFICE',start);
  f.db.prepare('INSERT INTO hr_attendance_revisions VALUES(?,?,?,1,?)').run(l.revisionId,f.companyId,l.batchId,'SUBMITTED');
  f.db.prepare('INSERT INTO hr_attendance_lines VALUES(?,?,?,?,?,?)').run(l.lineId,f.companyId,l.revisionId,l.employeeId,l.employmentRevisionId,l.workDate);
 }
 const authorizeEmployee=async(t,actor,s)=>{assert.equal(f.db.isTransaction,true);return actor===f.actorId&&s.companyId===f.companyId&&f.db.prepare('SELECT allowed FROM roster_authority WHERE employee=?').get(s.employeeId)?.allowed===1;};
 const workflow=createAttendance(f.run,f.companyAuth,authorizeEmployee,f.memberAuth);
 try{
  assert.deepEqual(await workflow.capture(f.command),expected(f.command.requestId));
  assert.equal(f.stats().memberReads,1);assert.equal(f.stats().sourceReads,3);
  b.line.endMinute=1081;b.line.recordedMinutes=181;
  assert.equal((await workflow.verify(f.command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
  f.db.prepare('UPDATE member_authority SET allowed=0 WHERE employee=?').run(b.employeeId);
  for(const requestId of [f.command.requestId,randomUUID()])assert.equal((await workflow.verify({...f.command,requestId})).reason,'PAYROLL_READINESS_DENIED');
 }finally{workflow.close();}
}));

test('R14 canonical period wrapper reconciles recorded employment windows, actual OT and leave-only scope',()=>fixture(async f=>{
 f.db.exec(`CREATE TABLE employees(id TEXT,company_id TEXT,is_active INTEGER);
 CREATE TABLE hr_employments(id TEXT,company_id TEXT,employee_id TEXT,current_version INTEGER);
 CREATE TABLE hr_employment_revisions(id TEXT,company_id TEXT,employment_id TEXT,version INTEGER,start_date TEXT,end_date TEXT);
 CREATE TABLE hr_attendance_batches(id TEXT,company_id TEXT,project_id TEXT,scope_key TEXT,period_start TEXT,current_version INTEGER);
 CREATE TABLE hr_attendance_revisions(id TEXT,company_id TEXT,batch_id TEXT,version INTEGER,state TEXT);
 CREATE TABLE hr_attendance_lines(id TEXT,company_id TEXT,revision_id TEXT,employee_id TEXT,employment_revision_id TEXT,work_date TEXT);
 CREATE TABLE roster_authority(employee TEXT,allowed INTEGER);`);
 const a=f.add({actual:0}),b=f.add({projectId:null,kind:'LEAVE'});
 f.db.exec('ALTER TABLE hr_work_request_revisions ADD COLUMN employment_revision_id TEXT; ALTER TABLE hr_work_request_days ADD COLUMN leave_portion TEXT;');
 f.db.prepare('UPDATE hr_work_request_revisions SET employment_revision_id=? WHERE id=?').run(b.line.employmentRevisionId,b.id);
 f.db.prepare('UPDATE hr_work_request_days SET requested_overtime_minutes=NULL,leave_portion=? WHERE revision_id=?').run('HALF_PM',b.id);
 for(const record of [a,b]){
  const l=record.line,employmentId=randomUUID();
  f.db.prepare('INSERT INTO employees VALUES(?,?,1)').run(l.employeeId,f.companyId);
  f.db.prepare('INSERT INTO roster_authority VALUES(?,1)').run(l.employeeId);
  f.db.prepare('INSERT INTO hr_employments VALUES(?,?,?,1)').run(employmentId,f.companyId,l.employeeId);
  f.db.prepare('INSERT INTO hr_employment_revisions VALUES(?,?,?,1,?,NULL)').run(l.employmentRevisionId,f.companyId,employmentId,'2026-01-01');
 }
 const l=a.line;
 f.db.prepare('INSERT INTO hr_attendance_batches VALUES(?,?,?,?,?,1)').run(l.batchId,f.companyId,l.sourceProjectId,l.sourceProjectId??'OFFICE',start);
 f.db.prepare('INSERT INTO hr_attendance_revisions VALUES(?,?,?,1,?)').run(l.revisionId,f.companyId,l.batchId,'SUBMITTED');
 f.db.prepare('INSERT INTO hr_attendance_lines VALUES(?,?,?,?,?,?)').run(l.lineId,f.companyId,l.revisionId,l.employeeId,l.employmentRevisionId,l.workDate);
 const authorizeEmployee=async(t,actor,s)=>{assert.equal(f.db.isTransaction,true);return actor===f.actorId&&s.companyId===f.companyId&&f.db.prepare('SELECT allowed FROM roster_authority WHERE employee=?').get(s.employeeId)?.allowed===1;};
 const workflow=createPeriod(f.run,f.companyAuth,authorizeEmployee,f.memberAuth);
 try{
  assert.deepEqual(await workflow.capture(f.command),expected(f.command.requestId));
  assert.equal(f.stats().sourceReads,2);
  f.db.prepare('UPDATE approval_instances SET approval_state=? WHERE entity_id=?').run('RETURNED',b.id);
  assert.equal((await workflow.verify(f.command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
  f.db.prepare('UPDATE member_authority SET allowed=0 WHERE employee=?').run(b.employeeId);
  for(const requestId of [f.command.requestId,randomUUID()])assert.equal((await workflow.verify({...f.command,requestId})).reason,'PAYROLL_READINESS_DENIED');
 }finally{workflow.close();}
}));
