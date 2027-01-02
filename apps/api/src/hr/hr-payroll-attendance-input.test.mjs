import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID as uuid} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readCompanyPayrollAttendance as read} from '../../dist/hr/hr-payroll-attendance-input.js';
import {readCompanyPayrollRoster} from '../../dist/hr/hr-payroll-roster.js';
import {readCurrentAttendanceEvidence} from '../../dist/hr/attendance-evidence.js';
import {createCompanyAttendancePayrollReadinessWorkflow as create} from '../../dist/hr/hr-payroll-readiness-workflow.js';
const old=process.env.NODE_ENV;process.env.NODE_ENV='test';
test.after(()=>{if(old===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=old;});
const period={start:'2026-12-01',end:'2026-12-15',scheduledPayDate:'2026-12-20'},flags={sourceCompletenessConfirmed:false,calculationAuthorized:false,exportAuthorized:false};
async function fixture(fn){
 const db=new DatabaseSync(':memory:'),companyId=uuid(),company={companyId},members=[];
 db.exec(`CREATE TABLE employees(id TEXT,company_id TEXT,is_active INTEGER,employee_name TEXT);
 CREATE TABLE hr_employments(id TEXT,company_id TEXT,employee_id TEXT,current_version INTEGER);
 CREATE TABLE hr_employment_revisions(id TEXT,company_id TEXT,employment_id TEXT,version INTEGER,start_date TEXT,end_date TEXT,ciphertext TEXT);
 CREATE TABLE hr_attendance_batches(id TEXT,company_id TEXT,project_id TEXT,scope_key TEXT,period_start TEXT,current_version INTEGER);
 CREATE TABLE hr_attendance_revisions(id TEXT,company_id TEXT,batch_id TEXT,version INTEGER,state TEXT,reason TEXT);
 CREATE TABLE hr_attendance_lines(id TEXT,company_id TEXT,revision_id TEXT,employee_id TEXT,employment_revision_id TEXT,work_date TEXT,start_minute INTEGER,end_minute INTEGER,allocation_id TEXT);
 CREATE TABLE hr_attendance_allocations(id TEXT,target_company_id TEXT,target_project_id TEXT);`);
 let queries=0,details=0,denyEmployee=null,denyScope=null,denyLate=false,omit=false,level='serializable',fail=false;
 function employee(c=companyId){const employeeId=uuid(),employmentId=uuid(),employmentRevisionId=uuid();db.prepare('INSERT INTO employees VALUES(?,?,1,?)').run(employeeId,c,'PRIVATE NAME');db.prepare('INSERT INTO hr_employments VALUES(?,?,?,1)').run(employmentId,c,employeeId);db.prepare('INSERT INTO hr_employment_revisions VALUES(?,?,?,1,?,NULL,?)').run(employmentRevisionId,c,employmentId,'2026-01-01','PRIVATE CIPHERTEXT');return {employeeId,employmentRevisionId,c};}
 function line(e,{projectId=uuid(),day=period.start,start=480,end=720,state='SUBMITTED',current=true,allocationId=null,batchPeriod=period.start}={}){
  let batch=db.prepare('SELECT * FROM hr_attendance_batches WHERE company_id=? AND scope_key=? AND period_start=?').get(e.c,projectId??'OFFICE',batchPeriod);
  if(!batch){batch={id:uuid(),current_version:current?1:2};db.prepare('INSERT INTO hr_attendance_batches VALUES(?,?,?,?,?,?)').run(batch.id,e.c,projectId,projectId??'OFFICE',batchPeriod,batch.current_version);}
  const version=current?batch.current_version:batch.current_version-1;let rev=db.prepare('SELECT * FROM hr_attendance_revisions WHERE batch_id=? AND version=?').get(batch.id,version);
  if(!rev){rev={id:uuid()};db.prepare('INSERT INTO hr_attendance_revisions VALUES(?,?,?,?,?,?)').run(rev.id,e.c,batch.id,version,state,'PRIVATE REASON');}
  const lineId=uuid();db.prepare('INSERT INTO hr_attendance_lines VALUES(?,?,?,?,?,?,?,?,?)').run(lineId,e.c,rev.id,e.employeeId,e.employmentRevisionId,day,start,end,allocationId);
  return {batchId:batch.id,revisionId:rev.id,version,lineId,projectId,workDate:day,employeeId:e.employeeId,employmentRevisionId:e.employmentRevisionId};
 }
 function ot(l){const {batchId,revisionId,version,lineId}=l;members.push({scope:{companyId,employeeId:l.employeeId,projectId:l.projectId},rows:[{requestRevisionId:uuid(),actualEvidenceId:uuid(),employmentRevisionId:l.employmentRevisionId,workDate:l.workDate,recordedActualMinutes:0,attendancePins:[{batchId,revisionId,version,lineId}]}]});}
 const tx={$queryRaw:async(parts,...values)=>{assert.equal(db.isTransaction,true);let sql=parts.join('?');if(sql.includes('current_setting'))return [{level}];assert.doesNotMatch(sql,/employee_name|ciphertext|reason|pay_basis/i);const detail=sql.includes('recordedMinutes');if(detail)details++;else if(sql.includes('hr_attendance_batches'))queries++;
  sql=sql.replace(/CAST\(\? AS (uuid|date)\)/g,'?').replace("to_char(l.work_date, 'YYYY-MM-DD')",'l.work_date');
  const result=db.prepare(sql).all(...values);if(sql.includes('FROM employees e'))return result.map(r=>({...r,isActive:r.isActive===1}));return detail&&omit?result.slice(1):result;
 }};
 const authorizeEmployee=async s=>{assert.equal(db.isTransaction,true);assert.ok(Object.isFrozen(s));return s.companyId===companyId&&s.employeeId!==denyEmployee;};
 const authorizeMember=async s=>{assert.equal(db.isTransaction,true);assert.ok(Object.isFrozen(s));return s.companyId===companyId&&s.employeeId!==denyScope&&!(denyLate&&details>0);};
 const readOt=async belongs=>{if(!members.length)return {state:'HOLD',reason:'PAYROLL_COMPANY_CENSUS_EMPTY',calculationAuthorized:false,exportAuthorized:false};assert.ok(members.every(m=>belongs(m.scope)));return {state:'COMPANY_OVERTIME_CENSUS_ONLY',period,members,...flags};};
 async function readInputs(t){assert.equal(t,tx);const roster=await readCompanyPayrollRoster(t,company,period.start,authorizeEmployee,readOt);return read(t,company,period.start,roster,authorizeEmployee,authorizeMember,s=>readCurrentAttendanceEvidence(t,s));}
 async function runWork(work){db.exec('BEGIN');try{const result=await work(tx);if(fail){fail=false;throw Error('PRIVATE FAILURE');}db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
 const run=()=>runWork(readInputs),actorId=uuid(),command={requestId:uuid(),actorId,scope:company,periodStart:period.start};
 const workflow=create(runWork,async(t,actor,s)=>t===tx&&actor===actorId&&s.companyId===companyId,readInputs);
 try{await fn({db,companyId,employee,line,ot,members,run,workflow,command,fail(){fail=true;},stats:()=>({queries,details}),denyEmployee(v){denyEmployee=v;},denyScope(v){denyScope=v;},denyLate(v){denyLate=v;},omit(v){omit=v;},isolation(v){level=v;}});}finally{workflow.close();db.close();}
}
test('actual roster and current attendance SQL include no-OT employees, distinguish draft/returned/no observed, and reconcile captured zero OT',()=>fixture(async f=>{
 const a=f.employee(),b=f.employee(),c=f.employee(),d=f.employee(),e=f.employee(),foreign=f.employee(uuid());const x=f.line(a);f.ot(x);f.line(b,{projectId:null});f.line(c,{state:'RETURNED'});f.line(e,{state:'DRAFT'});f.line(foreign);f.line(d,{day:'2026-12-16',batchPeriod:'2026-12-16'});
 const out=await f.run();assert.equal(out.state,'COMPANY_ATTENDANCE_INPUTS_ONLY');assert.equal(out.coverage.length,5);assert.equal(out.submitted.length,2);assert.equal(out.pending.length,2);const by=id=>out.coverage.find(r=>r.employeeId===id);assert.equal(by(a.employeeId).submittedObserved,true);assert.equal(by(b.employeeId).submittedObserved,true);assert.equal(by(c.employeeId).unsubmittedObserved,true);assert.equal(by(e.employeeId).unsubmittedObserved,true);assert.equal(by(d.employeeId).submittedObserved,false);assert.equal(by(d.employeeId).unsubmittedObserved,false);assert.equal(out.roster.members[0].rows[0].recordedActualMinutes,0);assert.equal(out.sourceCompletenessConfirmed,false);assert.ok(out.coverage.every(r=>r.payableInput==='NOT_VERIFIED'));assert.doesNotMatch(JSON.stringify(out),/PRIVATE/);assert.deepEqual(f.stats(),{queries:1,details:2});
}));
test('historical submitted revision is not substituted for current returned evidence',()=>fixture(async f=>{
 const e=f.employee(),projectId=uuid();f.line(e,{projectId,state:'SUBMITTED',current:false});f.line(e,{projectId,state:'RETURNED'});const out=await f.run();assert.equal(out.state,'COMPANY_ATTENDANCE_INPUTS_ONLY');assert.equal(out.submitted.length,0);assert.equal(out.pending.length,1);assert.equal(f.stats().details,0);
}));
test('denied attendance-only member prevents any detailed read; late denial blocks result',()=>fixture(async f=>{
 const a=f.employee(),b=f.employee();f.line(a);f.line(b);f.denyScope(b.employeeId);assert.equal((await f.run()).reason,'PAYROLL_READINESS_DENIED');assert.equal(f.stats().details,0);f.denyScope(null);f.denyLate(true);assert.equal((await f.run()).reason,'PAYROLL_READINESS_DENIED');assert.equal(f.stats().details,2);
}));
test('missing readback and wrong OT pin fail closed',()=>fixture(async f=>{
 const e=f.employee(),l=f.line(e);f.ot(l);f.omit(true);assert.equal((await f.run()).reason,'PAYROLL_ATTENDANCE_READBACK_MISMATCH');f.omit(false);f.members[0].rows[0].attendancePins[0].lineId=uuid();assert.equal((await f.run()).reason,'PAYROLL_ATTENDANCE_OT_PIN_MISMATCH');
}));
test('touching cross-Project intervals remain raw; overlapping intervals hold',()=>fixture(async f=>{
 const e=f.employee();f.line(e,{start:480,end:720});f.line(e,{start:720,end:1020});assert.equal((await f.run()).state,'COMPANY_ATTENDANCE_INPUTS_ONLY');f.line(e,{start:700,end:800});assert.equal((await f.run()).reason,'PAYROLL_ATTENDANCE_OVERLAP_HOLD');
}));
test('allocated attendance held without inferring attributed authority',()=>fixture(async f=>{
 const e=f.employee(),allocationId=uuid();f.db.prepare('INSERT INTO hr_attendance_allocations VALUES(?,?,?)').run(allocationId,uuid(),uuid());f.line(e,{allocationId});assert.equal((await f.run()).reason,'PAYROLL_ATTENDANCE_ALLOCATION_HOLD');
}));
test('foreign employment pin and out-of-period line are rejected, not silently filtered',()=>fixture(async f=>{
 const e=f.employee(),other=f.employee(),l=f.line(e);f.db.prepare('UPDATE hr_attendance_lines SET employment_revision_id=? WHERE id=?').run(other.employmentRevisionId,l.lineId);assert.equal((await f.run()).reason,'PAYROLL_ATTENDANCE_CENSUS_INVALID');f.db.prepare('UPDATE hr_attendance_lines SET employment_revision_id=?,work_date=? WHERE id=?').run(e.employmentRevisionId,'2026-12-16',l.lineId);assert.equal((await f.run()).reason,'PAYROLL_ATTENDANCE_CENSUS_INVALID');
}));
test('no observed attendance is not zero payable; isolation and activation fail closed',()=>fixture(async f=>{
 f.employee();const out=await f.run();assert.equal(out.state,'COMPANY_ATTENDANCE_INPUTS_ONLY');assert.deepEqual(out.coverage.map(r=>[r.submittedObserved,r.unsubmittedObserved,r.payableInput]),[[false,false,'NOT_VERIFIED']]);f.isolation('read committed');assert.equal((await f.run()).state,'HOLD');process.env.NODE_ENV='production';try{assert.equal((await f.run()).reason,'PAYROLL_ACTIVATION_HOLD');}finally{process.env.NODE_ENV='test';}
}));
test('combined custody detects attendance-only input changes and never exposes source rows or private fields',()=>fixture(async f=>{
 const a=f.employee(),b=f.employee();const l=f.line(a);f.ot(l);const pending=f.line(b,{state:'RETURNED'});
 const expected={state:'SYNTHETIC_SOURCE_SNAPSHOT',requestId:f.command.requestId,...flags,postingAuthorized:false};
 assert.deepEqual(await f.workflow.capture(f.command),expected);assert.deepEqual(await f.workflow.verify(f.command),{...expected,state:'SYNTHETIC_SOURCE_VERIFIED'});
 f.db.prepare('UPDATE hr_attendance_lines SET end_minute=721 WHERE id=?').run(l.lineId);assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
 f.db.prepare('UPDATE hr_attendance_lines SET end_minute=720 WHERE id=?').run(l.lineId);assert.equal((await f.workflow.verify(f.command)).state,'SYNTHETIC_SOURCE_VERIFIED');
 f.db.prepare("UPDATE hr_attendance_revisions SET state='DRAFT' WHERE id=?").run(pending.revisionId);assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
}));
test('attendance-only scope denial hides known and unknown receipts; rollback publishes nothing',()=>fixture(async f=>{
 const e=f.employee();f.line(e);f.fail();assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_TRANSACTION_HOLD');assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_RECEIPT_UNAVAILABLE');
 assert.equal((await f.workflow.capture(f.command)).state,'SYNTHETIC_SOURCE_SNAPSHOT');f.denyScope(e.employeeId);
 for(const requestId of [f.command.requestId,uuid()])for(const op of ['capture','verify'])assert.equal((await f.workflow[op]({...f.command,requestId})).reason,'PAYROLL_READINESS_DENIED');
 f.denyScope(null);f.denyEmployee(e.employeeId);const queries=f.stats().queries;assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_DENIED');assert.equal(f.stats().queries,queries);
}));
