import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readCompanyPayrollRoster as read} from '../../dist/hr/hr-payroll-roster.js';
import {createCompanyRosterPayrollReadinessWorkflow as create} from '../../dist/hr/hr-payroll-readiness-workflow.js';
const old=process.env.NODE_ENV;process.env.NODE_ENV='test';
test.after(()=>{if(old===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=old;});
const period={start:'2026-12-01',end:'2026-12-15',scheduledPayDate:'2026-12-20'},flags={sourceCompletenessConfirmed:false,calculationAuthorized:false,exportAuthorized:false};
async function fixture(fn){
 const db=new DatabaseSync(':memory:'),companyId=randomUUID(),actorId=randomUUID(),scope={companyId},command={scope,actorId,requestId:randomUUID(),periodStart:period.start};
 db.exec(`CREATE TABLE employees(id TEXT,company_id TEXT,is_active INTEGER,employee_name TEXT);
 CREATE TABLE hr_employments(id TEXT,company_id TEXT,employee_id TEXT,current_version INTEGER);
 CREATE TABLE hr_employment_revisions(id TEXT,company_id TEXT,employment_id TEXT,version INTEGER,start_date TEXT,end_date TEXT,ciphertext TEXT);
 CREATE TABLE employee_authority(id TEXT,allowed INTEGER);`);
 let queries=0,checks=0,otReads=0,denyCompany=false,denyAfter=false,fail=false,level='serializable',otHold=null;
 const members=[];
 function add({company=companyId,active=true,employment=true,revision=true,start='2026-01-01',end=null}={}){
  const employeeId=randomUUID(),employmentId=randomUUID(),revisionId=randomUUID();
  db.prepare('INSERT INTO employees VALUES(?,?,?,?)').run(employeeId,company,Number(active),'PRIVATE NAME');
  db.prepare('INSERT INTO employee_authority VALUES(?,1)').run(employeeId);
  if(employment)db.prepare('INSERT INTO hr_employments VALUES(?,?,?,1)').run(employmentId,company,employeeId);
  if(employment&&revision)db.prepare('INSERT INTO hr_employment_revisions VALUES(?,?,?,1,?,?,?)').run(revisionId,company,employmentId,start,end,'PRIVATE CIPHERTEXT');
  return {employeeId,employmentId,revisionId};
 }
 function overtime(employee,company=companyId){members.push({scope:{companyId:company,employeeId:employee.employeeId,projectId:randomUUID()},rows:[{requestRevisionId:randomUUID(),employmentRevisionId:employee.revisionId,actualEvidenceId:randomUUID(),workDate:period.start,recordedActualMinutes:0,attendancePins:[]}]});}
 const tx={$queryRaw:async(parts,...values)=>{
  assert.equal(db.isTransaction,true);const sql=parts.join('?');if(sql.includes('current_setting'))return [{level}];queries++;
  assert.doesNotMatch(sql,/employee_name|ciphertext|pay_basis/i);
  return db.prepare(sql.replace(/CAST\(\? AS uuid\)/g,'?')).all(...values).map(r=>({...r,isActive:r.isActive===1?true:r.isActive===0?false:r.isActive}));
 }};
 const run=async work=>{db.exec('BEGIN');try{const result=await work(tx);if(fail){fail=false;throw Error('PRIVATE FAILURE');}db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
 const authorize=async(t,actor,s)=>{assert.equal(t,tx);return !denyCompany&&actor===actorId&&s.companyId===companyId;};
 const authorizeEmployee=async s=>{assert.ok(Object.isFrozen(s));assert.equal(db.isTransaction,true);checks++;return s.companyId===companyId&&!(denyAfter&&otReads>0)&&db.prepare('SELECT allowed FROM employee_authority WHERE id=?').get(s.employeeId)?.allowed===1;};
 // Explicit overtime seam: the accepted R11 canonical Company reader is not
 // re-executed by this suite. The production PostgreSQL boolean/cast and
 // isolation behavior likewise remain for consolidated validation.
 const readOt=async belongs=>{otReads++;if(otHold)return {state:'HOLD',reason:otHold,calculationAuthorized:false,exportAuthorized:false};if(!members.length)return {state:'HOLD',reason:'PAYROLL_COMPANY_CENSUS_EMPTY',calculationAuthorized:false,exportAuthorized:false};if(members.some(m=>!belongs(m.scope)))return {state:'HOLD',reason:'PAYROLL_READINESS_DENIED',calculationAuthorized:false,exportAuthorized:false};return {state:'COMPANY_OVERTIME_CENSUS_ONLY',period,members,observedRequestDays:members.length,...flags};};
 const reader=(t,_actor,s,start)=>read(t,s,start,authorizeEmployee,readOt);
 const workflow=create(run,authorize,reader);
 try{await fn({db,companyId,scope,command,add,overtime,members,workflow,inspect:()=>run(t=>reader(t,actorId,scope,period.start)),stats:()=>({queries,checks,otReads}),denyCompany(v){denyCompany=v;},denyAfter(v){denyAfter=v;},fail(){fail=true;},isolation(v){level=v;},otHold(v){otHold=v;}});}finally{workflow.close();db.close();}
}
const receipt=(f,state='SYNTHETIC_SOURCE_SNAPSHOT')=>({state,requestId:f.command.requestId,...flags,postingAuthorized:false});
test('exact Company master includes inactive and missing employment; no observed OT differs from missing input and captured zero',()=>fixture(async f=>{
 const a=f.add(),b=f.add({active:false,end:'2026-11-01'}),c=f.add({employment:false}),d=f.add({revision:false});f.add({company:randomUUID()});f.overtime(a);
 const out=await f.inspect();assert.equal(out.state,'COMPANY_ROSTER_SOURCE_ONLY');assert.equal(out.roster.length,4);
 const by=id=>out.roster.find(r=>r.employeeId===id);
 assert.equal(by(a.employeeId).overtimeInput,'OVERTIME_REQUEST_DAYS_OBSERVED');assert.equal(out.members[0].rows[0].recordedActualMinutes,0);
 assert.equal(by(b.employeeId).isActive,false);assert.equal(by(b.employeeId).employmentInput,'CURRENT_EMPLOYMENT_REVISION_OBSERVED');assert.equal(by(b.employeeId).overtimeInput,'NO_OVERTIME_REQUEST_DAYS_OBSERVED');
 for(const e of [c,d])assert.equal(by(e.employeeId).employmentInput,'MISSING_CURRENT_EMPLOYMENT_REVISION');
 for(const r of out.roster){assert.equal(r.attendanceInput,'NOT_VERIFIED');assert.equal(r.payableInput,'NOT_VERIFIED');}
 assert.equal(out.sourceCompletenessConfirmed,false);assert.deepEqual(await f.workflow.capture(f.command),receipt(f));
}));
test('entire Company with no OT can commit a confidential source-only roster, not complete payroll',()=>fixture(async f=>{
 const e=f.add();const out=await f.inspect();assert.equal(out.members.length,0);assert.equal(out.roster[0].overtimeInput,'NO_OVERTIME_REQUEST_DAYS_OBSERVED');
 const result=await f.workflow.capture(f.command);assert.deepEqual(result,receipt(f));assert.ok(!JSON.stringify(result).includes(e.employeeId));assert.deepEqual(await f.workflow.verify(f.command),receipt(f,'SYNTHETIC_SOURCE_VERIFIED'));
}));
test('adding or removing no-OT employee, changing current employment, or adding observed OT invalidates receipt',()=>fixture(async f=>{
 const a=f.add(),b=f.add();assert.deepEqual(await f.workflow.capture(f.command),receipt(f));
 const c=f.add({employment:false});assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
 f.db.prepare('DELETE FROM employees WHERE id=?').run(c.employeeId);assert.equal((await f.workflow.verify(f.command)).state,'SYNTHETIC_SOURCE_VERIFIED');
 f.db.prepare('UPDATE employees SET is_active=0 WHERE id=?').run(a.employeeId);assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
 f.db.prepare('UPDATE employees SET is_active=1 WHERE id=?').run(a.employeeId);f.db.prepare('UPDATE hr_employments SET current_version=2 WHERE id=?').run(b.employmentId);assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
 f.db.prepare('UPDATE hr_employments SET current_version=1 WHERE id=?').run(b.employmentId);f.overtime(b);assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
}));
test('Company denial precedes roster query; no-OT member denial precedes OT read and hides receipt existence',()=>fixture(async f=>{
 const e=f.add();f.denyCompany(true);assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_DENIED');assert.equal(f.stats().queries,0);f.denyCompany(false);assert.deepEqual(await f.workflow.capture(f.command),receipt(f));const reads=f.stats().otReads;
 f.db.prepare('UPDATE employee_authority SET allowed=0 WHERE id=?').run(e.employeeId);
 for(const id of [f.command.requestId,randomUUID()])for(const op of ['capture','verify'])assert.equal((await f.workflow[op]({...f.command,requestId:id})).reason,'PAYROLL_READINESS_DENIED');assert.equal(f.stats().otReads,reads);
}));
test('post-source employee authorization loss and failed transaction never publish receipt',()=>fixture(async f=>{
 f.add();f.denyAfter(true);assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_DENIED');f.denyAfter(false);f.fail();assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_TRANSACTION_HOLD');assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_RECEIPT_UNAVAILABLE');assert.deepEqual(await f.workflow.capture(f.command),receipt(f));
}));
test('unresolved OT source does not become no observed OT, and foreign or absent employee OT scope is denied',()=>fixture(async f=>{
 const a=f.add();f.otHold('PAYROLL_COMPANY_CENSUS_MEMBER_HOLD');assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_SOURCE_HOLD');f.otHold(null);f.overtime(a,randomUUID());assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_DENIED');f.members.length=0;f.overtime({employeeId:randomUUID(),revisionId:randomUUID()});assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_DENIED');
}));
test('empty roster, duplicate master and non-serializable transaction fail closed before OT source',()=>fixture(async f=>{
 assert.equal((await f.inspect()).reason,'PAYROLL_ROSTER_BOUND_HOLD');const a=f.add();f.isolation('read committed');assert.equal((await f.inspect()).reason,'PAYROLL_SOURCE_TRANSACTION_HOLD');f.isolation('serializable');f.db.prepare('INSERT INTO employees VALUES(?,?,1,?)').run(a.employeeId,f.companyId,'duplicate');assert.equal((await f.inspect()).reason,'PAYROLL_ROSTER_ROW_INVALID');assert.equal(f.stats().otReads,0);
}));
test('roster bound and non-test activation hold',()=>fixture(async f=>{
 for(let i=0;i<1001;i++)f.add({employment:false});assert.equal((await f.inspect()).reason,'PAYROLL_ROSTER_BOUND_HOLD');assert.equal(f.stats().otReads,0);process.env.NODE_ENV='production';try{assert.equal((await f.inspect()).reason,'PAYROLL_ACTIVATION_HOLD');assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_ACTIVATION_HOLD');}finally{process.env.NODE_ENV='test';}
}));
