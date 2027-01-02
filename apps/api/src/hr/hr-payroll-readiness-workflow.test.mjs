import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createSyntheticPayrollReadinessWorkflow as create} from '../../dist/hr/hr-payroll-canonical-source.js';
const previous=process.env.NODE_ENV;process.env.NODE_ENV='test';
test.after(()=>{if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous;});
const workDate='2026-12-01',date=new Date(workDate+'T00:00:00Z');
async function fixture(fn){
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE hr_work_requests(id TEXT PRIMARY KEY,company_id TEXT,employee_id TEXT,kind TEXT,current_version INTEGER);
 CREATE TABLE hr_work_request_revisions(id TEXT PRIMARY KEY,company_id TEXT,request_id TEXT,version INTEGER,operation TEXT,approval_instance_id TEXT,project_id TEXT);
 CREATE TABLE hr_work_request_days(company_id TEXT,revision_id TEXT,work_date TEXT,requested_overtime_minutes INTEGER);
 CREATE TABLE approval_instances(id TEXT PRIMARY KEY,approval_state TEXT,company_id TEXT,entity_type TEXT,entity_id TEXT);
 CREATE TABLE synthetic_authority(actor TEXT,company TEXT,employee TEXT,project TEXT,allowed INTEGER);`);
 const scope={companyId:randomUUID(),employeeId:randomUUID(),projectId:randomUUID()},original={...scope},actorId=randomUUID(),command={requestId:randomUUID(),actorId,scope,periodStart:workDate},id=randomUUID(),requestId=randomUUID(),maker=randomUUID(),employmentRevisionId=randomUUID(),approvalId=randomUUID();
 db.prepare('INSERT INTO hr_work_requests VALUES (?,?,?,?,?)').run(requestId,scope.companyId,scope.employeeId,'OVERTIME',1);
 db.prepare('INSERT INTO hr_work_request_revisions VALUES (?,?,?,?,?,?,?)').run(id,scope.companyId,requestId,1,'REQUEST',approvalId,scope.projectId);
 db.prepare('INSERT INTO hr_work_request_days VALUES (?,?,?,?)').run(scope.companyId,id,workDate,90);
 db.prepare('INSERT INTO approval_instances VALUES (?,?,?,?,?)').run(approvalId,'APPROVED',scope.companyId,'HR_WORK_REQUEST_REVISION',id);
 db.prepare('INSERT INTO synthetic_authority VALUES (?,?,?,?,?)').run(actorId,scope.companyId,scope.employeeId,scope.projectId,1);
 const row={id,companyId:scope.companyId,projectId:scope.projectId,makerUserId:maker,version:1,operation:'REQUEST',employmentRevisionId,request:{companyId:scope.companyId,employeeId:scope.employeeId,kind:'OVERTIME',currentVersion:1},employmentRevision:{id:employmentRevisionId,companyId:scope.companyId,employment:{companyId:scope.companyId,employeeId:scope.employeeId}},approvalInstance:{companyId:scope.companyId,entityType:'HR_WORK_REQUEST_REVISION',entityId:id,approvalState:'APPROVED'},days:[{companyId:scope.companyId,revisionId:id,workDate:date,requestedOvertimeMinutes:90}]};
 const pin={batchId:randomUUID(),revisionId:randomUUID(),version:1,lineId:randomUUID()};
 const saved={id:randomUUID(),revisionId:id,companyId:scope.companyId,workDate:date,actorUserId:maker,requestedMinutes:90,actualMinutes:60,excessReason:'SYNTHETIC confidential reason',attendancePins:[pin],selectedIntervals:[{...pin,startMinute:900,endMinute:960}]};
 const line={...pin,companyId:scope.companyId,employeeId:scope.employeeId,employmentRevisionId,sourceProjectId:scope.projectId,workCompanyId:scope.companyId,workProjectId:scope.projectId,allocationId:null,workDate,startMinute:900,endMinute:1080,recordedMinutes:180};
 let reads=0,checks=0,commits=0,rollbacks=0,failCommit=false,denyAfterRead=false,attemptChecks=0,missing=false,pauseCommit=null;
 const tx={$queryRaw:async(parts,...values)=>{
  assert.equal(db.isTransaction,true);
  const sql=parts.join('?');if(sql.includes('current_setting'))return [{level:'serializable'}];
  if(sql.includes('FROM hr_work_request_days')){reads++;return db.prepare(sql.replace(/CAST\(\? AS (uuid|date)\)/g,'?')).all(...values);}
  assert.match(sql,/r.version = b.current_version AND r.state = 'SUBMITTED'/);assert.deepEqual(values,[original.companyId,original.projectId,workDate,original.employeeId,workDate]);return [line];
 },hrWorkRequestRevision:{findFirst:async query=>{assert.equal(db.isTransaction,true);assert.equal(query.where.companyId,original.companyId);assert.equal(query.where.request.employeeId,original.employeeId);return row;}},hrActualOvertimeEvidence:{findUnique:async()=>missing?null:saved}};
 const run=async work=>{attemptChecks=0;db.exec('BEGIN');let result;try{result=await work(tx);if(failCommit){failCommit=false;throw Error('synthetic private failure '+saved.excessReason);}db.exec('COMMIT');commits++;}catch(e){db.exec('ROLLBACK');rollbacks++;throw e;}const pause=pauseCommit;pauseCommit=null;if(pause)await pause();return result;};
 const authorize=async(t,actor,s)=>{assert.equal(t,tx);assert.equal(db.isTransaction,true);checks++;attemptChecks++;if(denyAfterRead&&attemptChecks===2)return false;return db.prepare('SELECT allowed FROM synthetic_authority WHERE actor=? AND company=? AND employee=? AND project=?').get(actor,s.companyId,s.employeeId,s.projectId)?.allowed===1;};
 const workflow=create(run,authorize);
 try{await fn({db,scope,original,actorId,command,row,saved,line,workflow,run,authorize,stats:()=>({reads,checks,commits,rollbacks}),fail(){failCommit=true;},denyAfter(){denyAfterRead=true;},allowAfter(){denyAfterRead=false;},missing(v){missing=v;},pause(fn){pauseCommit=fn;}});}finally{workflow.close();db.close();}
}
const expected=id=>({state:'SYNTHETIC_SOURCE_SNAPSHOT',requestId:id,sourceCompletenessConfirmed:false,calculationAuthorized:false,exportAuthorized:false,postingAuthorized:false});
test('actual workflow uses canonical census SQL and source adapter inside transaction; exact replay and minimal receipt',()=>fixture(async f=>{
 const a=await f.workflow.capture(f.command),b=await f.workflow.capture(f.command);assert.deepEqual(a,expected(f.command.requestId));assert.deepEqual(b,a);assert.ok(Object.isFrozen(a));assert.deepEqual(f.stats(),{reads:2,checks:4,commits:2,rollbacks:0});assert.equal(JSON.stringify(a).includes(f.scope.employeeId),false);assert.equal(JSON.stringify(a).includes(f.saved.excessReason),false);
}));
test('changed source commitment cannot overwrite earlier exact receipt, including recorded zero versus positive minutes',()=>fixture(async f=>{
 assert.deepEqual(await f.workflow.capture(f.command),expected(f.command.requestId));f.saved.actualMinutes=0;const old=f.saved.selectedIntervals;f.saved.selectedIntervals=[];
 assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');f.saved.actualMinutes=60;f.saved.selectedIntervals=old;assert.deepEqual(await f.workflow.capture(f.command),expected(f.command.requestId));
}));
test('unauthorized actor or scope receives no prior existence hint or source reads',()=>fixture(async f=>{
 await f.workflow.capture(f.command);const reads=f.stats().reads;
 for(const requestId of [f.command.requestId,randomUUID()])assert.equal((await f.workflow.capture({...f.command,requestId,actorId:randomUUID()})).reason,'PAYROLL_READINESS_DENIED');
 assert.equal((await f.workflow.capture({...f.command,scope:{...f.scope,employeeId:randomUUID()}})).reason,'PAYROLL_READINESS_DENIED');assert.equal(f.stats().reads,reads);
 f.db.exec('UPDATE synthetic_authority SET allowed=0');assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_DENIED');assert.equal(f.stats().reads,reads);
}));
test('authorized changed period for same request cannot recover receipt or read source',()=>fixture(async f=>{
 await f.workflow.capture(f.command);const reads=f.stats().reads;assert.equal((await f.workflow.capture({...f.command,periodStart:'2026-12-16'})).reason,'PAYROLL_READINESS_REPLAY_MISMATCH');assert.equal(f.stats().reads,reads);
}));
test('missing capture and second authority denial never publish partial receipt; subsequent valid snapshot may bind',()=>fixture(async f=>{
 f.missing(true);assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_SOURCE_HOLD');f.missing(false);f.denyAfter();assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_DENIED');f.allowAfter();f.saved.id=randomUUID();assert.deepEqual(await f.workflow.capture(f.command),expected(f.command.requestId));
}));
test('actual SQLite rollback after source read publishes no commitment and sanitizes exception; changed subsequent source can bind',()=>fixture(async f=>{
 f.fail();const result=await f.workflow.capture(f.command);assert.equal(result.reason,'PAYROLL_READINESS_TRANSACTION_HOLD');assert.equal(JSON.stringify(result).includes(f.saved.excessReason),false);assert.equal(f.stats().rollbacks,1);f.saved.id=randomUUID();assert.deepEqual(await f.workflow.capture(f.command),expected(f.command.requestId));
}));
test('concurrent completed read transactions compare source at publication; late different source cannot replace winner',()=>fixture(async f=>{
 let release,entered;const waiting=new Promise(r=>entered=r),gate=new Promise(r=>release=r);f.pause(async()=>{entered();await gate;});
 const first=f.workflow.capture(f.command);await waiting;f.saved.id=randomUUID();const winner=await f.workflow.capture(f.command);assert.deepEqual(winner,expected(f.command.requestId));release();assert.equal((await first).reason,'PAYROLL_READINESS_SOURCE_CHANGED');assert.deepEqual(await f.workflow.capture(f.command),winner);
}));
test('closing custody while a completed transaction is pending denies publication; runtime gate denies new work',()=>fixture(async f=>{
 let release,entered;const waiting=new Promise(r=>entered=r),gate=new Promise(r=>release=r);f.pause(async()=>{entered();await gate;});const pending=f.workflow.capture(f.command);await waiting;f.workflow.close();release();assert.equal((await pending).reason,'PAYROLL_ACTIVATION_HOLD');const stats=f.stats();assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_ACTIVATION_HOLD');assert.deepEqual(f.stats(),stats);
 process.env.NODE_ENV='production';try{assert.throws(()=>create(f.run,f.authorize),/PAYROLL_ACTIVATION_HOLD/);}finally{process.env.NODE_ENV='test';}
}));
test('verification-only handoff never creates a missing snapshot; existing snapshot rechecks source and authority',()=>fixture(async f=>{
 const missing=await f.workflow.verify(f.command);assert.equal(missing.reason,'PAYROLL_READINESS_RECEIPT_UNAVAILABLE');assert.equal(f.stats().reads,0);
 assert.deepEqual(await f.workflow.capture(f.command),expected(f.command.requestId));assert.deepEqual(await f.workflow.verify(f.command),{...expected(f.command.requestId),state:'SYNTHETIC_SOURCE_VERIFIED'});
 f.saved.id=randomUUID();assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');f.db.exec('UPDATE synthetic_authority SET allowed=0');assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_DENIED');
}));
test('concurrent identical completed source transactions recover the same minimal receipt',()=>fixture(async f=>{
 let release,entered;const waiting=new Promise(r=>entered=r),gate=new Promise(r=>release=r);f.pause(async()=>{entered();await gate;});const first=f.workflow.capture(f.command);await waiting;const second=await f.workflow.capture(f.command);release();assert.deepEqual(await first,second);assert.deepEqual(second,expected(f.command.requestId));
}));
test('bounded synthetic custody rejects a new ID without reading sources and never evicts an existing receipt',()=>fixture(async f=>{
 await f.workflow.capture(f.command);for(let i=1;i<128;i++){const requestId=randomUUID();assert.deepEqual(await f.workflow.capture({...f.command,requestId}),expected(requestId));}
 const reads=f.stats().reads;assert.equal((await f.workflow.capture({...f.command,requestId:randomUUID()})).reason,'PAYROLL_READINESS_CAPACITY_HOLD');assert.equal(f.stats().reads,reads);assert.deepEqual(await f.workflow.capture(f.command),expected(f.command.requestId));
}));
