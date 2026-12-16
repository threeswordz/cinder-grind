import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID as uuid} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readCompanyPayrollAttendance as read,readCompanyPayrollAttendanceHoldReview as reviewHolds} from '../../dist/hr/hr-payroll-attendance-input.js';
import {readCompanyPayrollRoster} from '../../dist/hr/hr-payroll-roster.js';
import {readCurrentAttendanceEvidence} from '../../dist/hr/attendance-evidence.js';
import {readCompanyPayrollPeriodInputs as readPeriod} from '../../dist/hr/hr-payroll-period-input.js';
import {createCompanyPeriodPayrollReadinessWorkflow as create} from '../../dist/hr/hr-payroll-readiness-workflow.js';
import {readSyntheticTcjCalendar} from '../../dist/hr/hr-payroll-tcj-calendar.js';
import {prepareSyntheticPayrollDraftInputs,reconcileSyntheticDraftCalendar,reconcileSyntheticPayrollAttendanceHolds} from '../../dist/hr/hr-payroll-draft-inputs.js';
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
 CREATE TABLE hr_attendance_allocations(id TEXT,target_company_id TEXT,target_project_id TEXT);
 CREATE TABLE hr_work_requests(id TEXT,company_id TEXT,employee_id TEXT,kind TEXT,current_version INTEGER);
 CREATE TABLE hr_work_request_revisions(id TEXT,company_id TEXT,request_id TEXT,version INTEGER,operation TEXT,approval_instance_id TEXT,project_id TEXT,employment_revision_id TEXT,reason TEXT);
 CREATE TABLE hr_work_request_days(company_id TEXT,revision_id TEXT,work_date TEXT,leave_portion TEXT,requested_overtime_minutes INTEGER);
 CREATE TABLE approval_instances(id TEXT,company_id TEXT,entity_type TEXT,entity_id TEXT,approval_state TEXT);`);
 let queries=0,details=0,leaveDetails=0,omitLeave=false,denyEmployee=null,denyScope=null,denyLate=false,omit=false,level='serializable',readOnly='on',fail=false;
 function employee(c=companyId,start='2026-01-01',end=null){const employeeId=uuid(),employmentId=uuid(),employmentRevisionId=uuid();db.prepare('INSERT INTO employees VALUES(?,?,1,?)').run(employeeId,c,'PRIVATE NAME');db.prepare('INSERT INTO hr_employments VALUES(?,?,?,1)').run(employmentId,c,employeeId);db.prepare('INSERT INTO hr_employment_revisions VALUES(?,?,?,1,?,?,?)').run(employmentRevisionId,c,employmentId,start,end,'PRIVATE CIPHERTEXT');return {employeeId,employmentRevisionId,employmentId,c};}
 function line(e,{projectId=uuid(),day=period.start,start=480,end=720,state='SUBMITTED',current=true,allocationId=null,batchPeriod=period.start}={}){
  let batch=db.prepare('SELECT * FROM hr_attendance_batches WHERE company_id=? AND scope_key=? AND period_start=?').get(e.c,projectId??'OFFICE',batchPeriod);
  if(!batch){batch={id:uuid(),current_version:current?1:2};db.prepare('INSERT INTO hr_attendance_batches VALUES(?,?,?,?,?,?)').run(batch.id,e.c,projectId,projectId??'OFFICE',batchPeriod,batch.current_version);}
  const version=current?batch.current_version:batch.current_version-1;let rev=db.prepare('SELECT * FROM hr_attendance_revisions WHERE batch_id=? AND version=?').get(batch.id,version);
  if(!rev){rev={id:uuid()};db.prepare('INSERT INTO hr_attendance_revisions VALUES(?,?,?,?,?,?)').run(rev.id,e.c,batch.id,version,state,'PRIVATE REASON');}
  const lineId=uuid();db.prepare('INSERT INTO hr_attendance_lines VALUES(?,?,?,?,?,?,?,?,?)').run(lineId,e.c,rev.id,e.employeeId,e.employmentRevisionId,day,start,end,allocationId);
  return {batchId:batch.id,revisionId:rev.id,version,lineId,projectId,workDate:day,employeeId:e.employeeId,employmentRevisionId:e.employmentRevisionId};
 }
 function revision(e,start,end=null){const old=db.prepare('SELECT current_version FROM hr_employments WHERE id=?').get(e.employmentId).current_version,version=old+1,employmentRevisionId=uuid();db.prepare('UPDATE hr_employments SET current_version=? WHERE id=?').run(version,e.employmentId);db.prepare('INSERT INTO hr_employment_revisions VALUES(?,?,?,?,?,?,?)').run(employmentRevisionId,e.c,e.employmentId,version,start,end,'PRIVATE CIPHERTEXT');return {...e,employmentRevisionId};}
 function leave(e,{projectId=uuid(),day=period.start,state='APPROVED',operation='REQUEST',requestId=uuid(),version=1,kind='LEAVE',portion='FULL_DAY'}={}){const requestRevisionId=uuid(),approvalId=uuid();if(version===1)db.prepare('INSERT INTO hr_work_requests VALUES(?,?,?,?,?)').run(requestId,e.c,e.employeeId,kind,version);else db.prepare('UPDATE hr_work_requests SET current_version=? WHERE id=?').run(version,requestId);db.prepare('INSERT INTO hr_work_request_revisions VALUES(?,?,?,?,?,?,?,?,?)').run(requestRevisionId,e.c,requestId,version,operation,approvalId,projectId,e.employmentRevisionId,'PRIVATE LEAVE REASON');db.prepare('INSERT INTO hr_work_request_days VALUES(?,?,?,?,NULL)').run(e.c,requestRevisionId,day,portion);db.prepare('INSERT INTO approval_instances VALUES(?,?,?,?,?)').run(approvalId,e.c,'HR_WORK_REQUEST_REVISION',requestRevisionId,state);return {requestId,requestRevisionId,approvalId,projectId};}
 function ot(l){const {batchId,revisionId,version,lineId}=l;members.push({scope:{companyId,employeeId:l.employeeId,projectId:l.projectId},rows:[{requestRevisionId:uuid(),actualEvidenceId:uuid(),employmentRevisionId:l.employmentRevisionId,workDate:l.workDate,recordedActualMinutes:0,attendancePins:[{batchId,revisionId,version,lineId}]}]});}
 const tx={$queryRaw:async(parts,...values)=>{assert.equal(db.isTransaction,true);let sql=parts.join('?');if(sql.includes('current_setting'))return [{level,...(sql.includes('transaction_read_only')?{readOnly}:{})}];assert.doesNotMatch(sql,/employee_name|ciphertext|reason|pay_basis/i);const leaveDetail=sql.includes('leavePortion');if(leaveDetail)leaveDetails++;const detail=sql.includes('recordedMinutes');if(detail)details++;else if(sql.includes('hr_attendance_batches'))queries++;
  sql=sql.replace(/CAST\(\? AS (uuid|date)\)/g,'?').replace("to_char(l.work_date, 'YYYY-MM-DD')",'l.work_date');
  const result=db.prepare(sql).all(...values);if(sql.includes('FROM employees e'))return result.map(r=>({...r,isActive:r.isActive===1}));return (detail&&omit)||(leaveDetail&&omitLeave)?result.slice(1):result;
 }};
 const authorizeEmployee=async s=>{assert.equal(db.isTransaction,true);assert.ok(Object.isFrozen(s));return s.companyId===companyId&&s.employeeId!==denyEmployee;};
 const authorizeMember=async s=>{assert.equal(db.isTransaction,true);assert.ok(Object.isFrozen(s));return s.companyId===companyId&&s.employeeId!==denyScope&&!(denyLate&&leaveDetails>0);};
 const readOt=async belongs=>{if(!members.length)return {state:'HOLD',reason:'PAYROLL_COMPANY_CENSUS_EMPTY',calculationAuthorized:false,exportAuthorized:false};assert.ok(members.every(m=>belongs(m.scope)));return {state:'COMPANY_OVERTIME_CENSUS_ONLY',period,members,...flags};};
 async function readInputs(t){assert.equal(t,tx);const roster=await readCompanyPayrollRoster(t,company,period.start,authorizeEmployee,readOt);const attendance=await read(t,company,period.start,roster,authorizeEmployee,authorizeMember,s=>readCurrentAttendanceEvidence(t,s));return readPeriod(t,company,period.start,attendance,authorizeEmployee,authorizeMember);}
 async function runWork(work){db.exec('BEGIN');try{const result=await work(tx);if(fail){fail=false;throw Error('PRIVATE FAILURE');}db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
 const run=()=>runWork(readInputs),actorId=uuid(),command={requestId:uuid(),actorId,scope:company,periodStart:period.start};
 const review=(holds,pin,reviewActor=actorId)=>runWork(async t=>{
  const roster=await readCompanyPayrollRoster(t,company,period.start,authorizeEmployee,readOt);
  return reviewHolds(t,company,period.start,roster,authorizeEmployee,authorizeMember,s=>readCurrentAttendanceEvidence(t,s),reviewActor,holds,pin);
 });
 const workflow=create(runWork,async(t,actor,s)=>t===tx&&actor===actorId&&s.companyId===companyId,readInputs);
 try{await fn({db,companyId,employee,revision,leave,line,ot,members,run,runWork,readInputs,workflow,command,review,readOnly(v){readOnly=v;},fail(){fail=true;},stats:()=>({queries,details,leaveDetails}),omitLeave(v){omitLeave=v;},denyEmployee(v){denyEmployee=v;},denyScope(v){denyScope=v;},denyLate(v){denyLate=v;},omit(v){omit=v;},isolation(v){level=v;}});}finally{workflow.close();db.close();}
}
test('period date windows include historical, partial, ended and future employment without choosing eligibility; exact leave population and raw state',()=>fixture(async f=>{
 const a=f.employee(f.companyId,'2026-11-01','2026-12-07'),b=f.revision(a,'2026-12-08'),c=f.employee(f.companyId,'2026-12-16'),d=f.employee(f.companyId,'2026-01-01','2026-11-30'),e=f.employee(),foreign=f.employee(uuid());
 const l=f.line(a,{day:'2026-12-06'});f.ot(l);const first=f.leave(a,{day:'2026-12-06'});f.leave(b,{day:'2026-12-09',requestId:first.requestId,projectId:first.projectId,version:2,operation:'CORRECTION',state:'SUBMITTED',portion:'HALF_AM'});f.leave(e,{projectId:null,state:'APPROVED'});f.leave(foreign);f.leave(e,{day:'2026-12-16',kind:'OVERTIME'});
 const out=await f.run();assert.equal(out.state,'COMPANY_PERIOD_INPUTS_ONLY');assert.equal(out.windows.length,5);assert.equal(out.coverage.length,4);assert.equal(out.leave.length,3);assert.equal(out.leave.find(x=>x.requestRevisionId===first.requestRevisionId).currentRevisionObserved,false);assert.ok(out.leave.some(x=>x.approvalState==='SUBMITTED'&&x.leavePortion==='HALF_AM'&&x.currentRevisionObserved));assert.equal(out.coverage.find(x=>x.employeeId===c.employeeId).recordedEmploymentWindowOverlaps,false);assert.equal(out.coverage.find(x=>x.employeeId===d.employeeId).recordedEmploymentWindowOverlaps,false);assert.ok(out.coverage.every(x=>x.effectiveEligibility==='NOT_VERIFIED'&&x.payableInput==='NOT_VERIFIED'));assert.equal(out.sourceCompletenessConfirmed,false);assert.doesNotMatch(JSON.stringify(out),/PRIVATE/);
}));
test('no current employment or leave is not payable completeness',()=>fixture(async f=>{
 const a=f.employee();f.db.prepare('DELETE FROM hr_employment_revisions WHERE employment_id=?').run(a.employmentId);f.db.prepare('DELETE FROM hr_employments WHERE id=?').run(a.employmentId);const out=await f.run();assert.equal(out.state,'COMPANY_PERIOD_INPUTS_ONLY');assert.equal(out.windows.length,0);assert.deepEqual(out.coverage.map(x=>[x.recordedEmploymentWindowOverlaps,x.leaveRequestDayObserved,x.payableInput]),[[false,false,'NOT_VERIFIED']]);
}));
test('missing history and attendance outside pinned date window fail closed',()=>fixture(async f=>{
 const a=f.employee(),b=f.revision(a,'2026-12-08');f.db.prepare('DELETE FROM hr_employment_revisions WHERE id=?').run(a.employmentRevisionId);assert.equal((await f.run()).reason,'PAYROLL_EMPLOYMENT_HISTORY_HOLD');f.db.prepare('INSERT INTO hr_employment_revisions VALUES(?,?,?,1,?,NULL,?)').run(a.employmentRevisionId,a.c,a.employmentId,'2026-01-01','PRIVATE CIPHERTEXT');f.line(b,{day:'2026-12-06'});assert.equal((await f.run()).reason,'PAYROLL_EMPLOYMENT_SOURCE_PIN_HOLD');
}));
test('foreign/missing leave approval or wrong employment pin fails closed, no silent exclusion',()=>fixture(async f=>{
 const a=f.employee(),b=f.employee(),l=f.leave(a);f.db.prepare('UPDATE approval_instances SET company_id=? WHERE id=?').run(uuid(),l.approvalId);assert.equal((await f.run()).reason,'PAYROLL_LEAVE_SOURCE_HOLD');f.db.prepare('UPDATE approval_instances SET company_id=? WHERE id=?').run(f.companyId,l.approvalId);f.db.prepare('UPDATE hr_work_request_revisions SET employment_revision_id=? WHERE id=?').run(b.employmentRevisionId,l.requestRevisionId);assert.equal((await f.run()).reason,'PAYROLL_LEAVE_SOURCE_HOLD');f.db.prepare('UPDATE hr_work_request_revisions SET employment_revision_id=? WHERE id=?').run(a.employmentRevisionId,l.requestRevisionId);f.db.prepare('DELETE FROM approval_instances WHERE id=?').run(l.approvalId);assert.equal((await f.run()).reason,'PAYROLL_LEAVE_SOURCE_HOLD');
}));
test('leave-only member denial precedes leave details and late denial suppresses receipt',()=>fixture(async f=>{
 const a=f.employee();f.leave(a);f.denyScope(a.employeeId);assert.equal((await f.run()).reason,'PAYROLL_READINESS_DENIED');assert.equal(f.stats().leaveDetails,0);f.denyScope(null);f.denyLate(true);assert.equal((await f.run()).reason,'PAYROLL_READINESS_DENIED');assert.equal(f.stats().leaveDetails,1);
}));
test('exact leave readback mismatch held; current cancellation is observed not entitlement',()=>fixture(async f=>{
 const a=f.employee(),l=f.leave(a);f.leave(a,{requestId:l.requestId,projectId:l.projectId,version:2,operation:'CANCELLATION'});f.omitLeave(true);assert.equal((await f.run()).reason,'PAYROLL_LEAVE_READBACK_HOLD');f.omitLeave(false);const out=await f.run();assert.equal(out.state,'COMPANY_PERIOD_INPUTS_ONLY');assert.equal(out.leave.length,2);assert.ok(out.leave.some(x=>x.operation==='CANCELLATION'&&x.currentRevisionObserved));assert.equal(out.sourceCompletenessConfirmed,false);
}));
test('receipt binds historical window, leave approval and leave-only population; no identities leaked',()=>fixture(async f=>{
 const a=f.employee(),b=f.revision(a,'2026-12-08'),l=f.leave(b,{day:'2026-12-09'});const expected={state:'SYNTHETIC_SOURCE_SNAPSHOT',requestId:f.command.requestId,...flags,postingAuthorized:false};assert.deepEqual(await f.workflow.capture(f.command),expected);assert.deepEqual(await f.workflow.verify(f.command),{...expected,state:'SYNTHETIC_SOURCE_VERIFIED'});f.db.prepare('UPDATE hr_employment_revisions SET start_date=? WHERE id=?').run('2026-01-02',a.employmentRevisionId);assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');f.db.prepare('UPDATE hr_employment_revisions SET start_date=? WHERE id=?').run('2026-01-01',a.employmentRevisionId);f.db.prepare('UPDATE approval_instances SET approval_state=? WHERE id=?').run('REJECTED',l.approvalId);assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_SOURCE_CHANGED');
}));
test('rollback and denied leave receipt are private; no activation outside test',()=>fixture(async f=>{
 const a=f.employee();f.leave(a);f.fail();assert.equal((await f.workflow.capture(f.command)).reason,'PAYROLL_READINESS_TRANSACTION_HOLD');assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_READINESS_RECEIPT_UNAVAILABLE');assert.equal((await f.workflow.capture(f.command)).state,'SYNTHETIC_SOURCE_SNAPSHOT');f.denyScope(a.employeeId);for(const requestId of [f.command.requestId,uuid()])for(const op of ['capture','verify'])assert.equal((await f.workflow[op]({...f.command,requestId})).reason,'PAYROLL_READINESS_DENIED');f.denyScope(null);process.env.NODE_ENV='production';try{assert.equal((await f.workflow.verify(f.command)).reason,'PAYROLL_ACTIVATION_HOLD');}finally{process.env.NODE_ENV='test';}
}));
test('unknown leave portion or approval state is a source hold, not a payroll rule',()=>fixture(async f=>{
 const a=f.employee(),l=f.leave(a,{state:'RETURNED',portion:'HALF_PM'});assert.equal((await f.run()).state,'COMPANY_PERIOD_INPUTS_ONLY');f.db.prepare('UPDATE hr_work_request_days SET leave_portion=? WHERE revision_id=?').run('UNKNOWN',l.requestRevisionId);assert.equal((await f.run()).reason,'PAYROLL_LEAVE_SOURCE_HOLD');f.db.prepare('UPDATE hr_work_request_days SET leave_portion=? WHERE revision_id=?').run('HALF_PM',l.requestRevisionId);f.db.prepare('UPDATE approval_instances SET approval_state=? WHERE id=?').run('UNKNOWN',l.approvalId);assert.equal((await f.run()).reason,'PAYROLL_LEAVE_SOURCE_HOLD');
}));

import './hr-payroll-day-sources.test.mjs';
test('current period source read observes employee-day coexistence without payable eligibility or leaking it into the receipt',()=>fixture(async f=>{
 const a=f.employee(),l=f.line(a,{day:period.start});f.ot(l);
 f.members[0].rows[0].recordedActualMinutes=30;
 f.leave(a,{projectId:l.projectId,day:period.start});
 const out=await f.run();assert.equal(out.state,'COMPANY_PERIOD_INPUTS_ONLY');
 assert.equal(out.daySources.length,1);
 assert.deepEqual(out.daySources[0],{employeeId:a.employeeId,workDate:period.start,submittedIntervals:1,recordedSubmittedMinutes:240,pendingIntervals:0,actualOvertimeSources:1,positiveActualOvertimeSources:1,currentApprovedFullDayLeave:1,currentApprovedHalfDayLeave:0,currentCancellationDays:0,otherCurrentLeaveDays:0,historicalLeaveDays:0,fullDayLeaveAndSubmittedAttendanceObserved:true,approvedLeaveAndPositiveActualOvertimeObserved:true,payableInput:'NOT_VERIFIED'});
 assert.deepEqual(await f.workflow.capture(f.command),{state:'SYNTHETIC_SOURCE_SNAPSHOT',requestId:f.command.requestId,...flags,postingAuthorized:false});
}));

import './hr-payroll-project-sources.test.mjs';
test('period source groups office and Project raw attendance, without monetary or posting authority',()=>fixture(async f=>{
 const a=f.employee(),site=f.line(a,{day:period.start,start:480,end:720});
 f.line(a,{projectId:null,day:period.start,start:780,end:900});f.ot(site);
 const out=await f.run();assert.equal(out.state,'COMPANY_PERIOD_INPUTS_ONLY');
 assert.deepEqual(out.projectSources,[
  {projectId:null,observedWorkerCount:1,submittedIntervals:1,rawSubmittedMinutes:120,pendingIntervals:0,actualOvertimeSources:0,positiveActualOvertimeSources:0,costAllocationAuthorized:false},
  {projectId:site.projectId,observedWorkerCount:1,submittedIntervals:1,rawSubmittedMinutes:240,pendingIntervals:0,actualOvertimeSources:1,positiveActualOvertimeSources:0,costAllocationAuthorized:false}]);
 assert.deepEqual(await f.workflow.capture(f.command),{state:'SYNTHETIC_SOURCE_SNAPSHOT',requestId:f.command.requestId,...flags,postingAuthorized:false});
}));

import './hr-payroll-calendar-sources.test.mjs';
test('calendar adapter reconciles canonical office and Project sources with explicit location-day roster',()=>fixture(async f=>{
 const a=f.employee(),site=f.line(a,{day:period.start,start:480,end:720});
 f.line(a,{projectId:null,day:period.start,start:780,end:900});f.ot(site);f.leave(a,{projectId:site.projectId,day:period.start});
 const out=await f.run();assert.equal(out.state,'COMPANY_PERIOD_INPUTS_ONLY');
 const revisionId=uuid(),days=Array.from({length:15},(_,i)=>{const date=period.start.slice(0,8)+String(i+1).padStart(2,'0');return [{projectId:null,date,kind:i===0?'WEEKLY_REST':'WORK_DAY'},{projectId:site.projectId,date,kind:i===0?'HOLIDAY':'WORK_DAY'}];}).flat();
 const tx={company:{findUnique:async()=>({id:f.companyId,companyCode:'TCJ',isActive:true})}};
 const result=await readSyntheticTcjCalendar(tx,f.companyId,out,async()=>[{companyId:f.companyId,revisionId,effectiveFrom:period.start,effectiveUntil:null,days}]);
 assert.equal(result.state,'TCJ_DATED_CALENDAR_SOURCE_ONLY');assert.equal(result.observed.length,30);assert.equal(result.sourceDays.length,2);
 const office=result.sourceDays.find(r=>r.projectId===null),project=result.sourceDays.find(r=>r.projectId===site.projectId);
 assert.equal(office.calendarKind,'WEEKLY_REST');assert.equal(office.rawSubmittedMinutes,120);assert.equal(project.calendarKind,'HOLIDAY');assert.equal(project.rawSubmittedMinutes,240);assert.equal(project.actualOvertimeSources,1);assert.equal(project.approvedLeaveSources,1);
 const joined=reconcileSyntheticDraftCalendar(out.draftInputs,result.observed);
 assert.equal(joined.state,'SYNTHETIC_DRAFT_CALENDAR_OBSERVATIONS_ONLY');const day=joined.rows[0].days[0];assert.equal(day.locations.length,2);
 assert.equal(day.locations.find(x=>x.projectId===null).calendarKind,'WEEKLY_REST');const projectSource=day.locations.find(x=>x.projectId===site.projectId);assert.equal(projectSource.calendarKind,'HOLIDAY');assert.deepEqual(projectSource.submittedLineIds,[site.lineId]);assert.equal(projectSource.actualEvidenceIds.length,1);assert.equal(projectSource.leaveRevisionIds.length,1);
 assert.equal(joined.rows[0].days[1].calendarObservation,'NO_SOURCE_LOCATION_OBSERVED');assert.deepEqual(joined.rows[0].days[1].locations,[]);assert.equal(joined.calculationAuthorized,false);
 assert.equal(reconcileSyntheticDraftCalendar(out.draftInputs,result.observed.filter(x=>x.projectId!==site.projectId)),null);assert.equal(reconcileSyntheticDraftCalendar(out.draftInputs,[...result.observed,result.observed[0]]),null);
 assert.ok(result.sourceDays.every(r=>r.payableInput==='NOT_VERIFIED'&&r.calendarRevisionId===revisionId));assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
}));

 test('leave revision identity is stable across dates and duplicate request versions are withheld',()=>fixture(async f=>{
 const a=f.employee(),first=f.leave(a,{day:'2026-12-01'});
 f.db.prepare('INSERT INTO hr_work_request_days VALUES(?,?,?,?,NULL)').run(f.companyId,first.requestRevisionId,'2026-12-02','HALF_AM');
 const valid=await f.run();assert.equal(valid.state,'COMPANY_PERIOD_INPUTS_ONLY');assert.equal(valid.leave.length,2);
 const second=f.leave(a,{requestId:first.requestId,projectId:first.projectId,version:2,operation:'CORRECTION',day:'2026-12-03'});
 assert.equal((await f.run()).state,'COMPANY_PERIOD_INPUTS_ONLY');
 f.db.prepare('UPDATE hr_work_request_revisions SET version=1 WHERE id=?').run(second.requestRevisionId);
 assert.equal((await f.run()).reason,'PAYROLL_LEAVE_IDENTITY_HOLD');
 }));

test('employee-level draft input preserves exact sources and exposes unresolved observations without calculating payroll',()=>fixture(async f=>{
 const a=f.employee(),b=f.employee(f.companyId,'2026-12-16');const projectId=uuid();
 const l=f.line(a,{projectId,day:period.start,start:480,end:720});f.ot(l);f.line(a,{projectId:uuid(),day:'2026-12-02',state:'DRAFT'});
 const approved=f.leave(a,{projectId,day:period.start,portion:'FULL_DAY'});const extra=f.leave(a,{projectId,day:period.start,portion:'HALF_AM'});f.leave(a,{projectId,day:'2026-12-02',state:'SUBMITTED',portion:'HALF_PM'});
 const out=await f.run();assert.equal(out.state,'COMPANY_PERIOD_INPUTS_ONLY');const draft=out.draftInputs;
 assert.equal(draft.state,'SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY');assert.equal(draft.calculationAuthorized,false);assert.equal(draft.exportAuthorized,false);assert.equal(draft.postingAuthorized,false);assert.equal(draft.rows.length,2);
 const worker=draft.rows.find(r=>r.employeeId===a.employeeId);assert.equal(worker.days.length,15);
 const d=worker.days[0];assert.deepEqual(d.submittedLineIds,[l.lineId]);assert.equal(d.recordedSubmittedMinutes,240);assert.deepEqual(d.currentApprovedLeaveRevisionIds,[approved.requestRevisionId,extra.requestRevisionId].sort());assert.equal(d.actualOvertime.length,1);assert.equal(d.actualOvertime[0].recordedActualMinutes,0);assert.ok(d.reviewReasons.includes('OVERLAPPING_APPROVED_LEAVE_PORTIONS_OBSERVED'));assert.ok(d.reviewReasons.includes('FULL_DAY_LEAVE_AND_ATTENDANCE_OBSERVED'));assert.equal(d.payableInput,'NOT_VERIFIED');
 assert.ok(worker.days[1].reviewReasons.includes('UNSUBMITTED_ATTENDANCE_OBSERVED'));assert.ok(worker.days[1].reviewReasons.includes('UNRESOLVED_CURRENT_LEAVE_OBSERVED'));assert.ok(worker.days[2].reviewReasons.includes('NO_SOURCE_OBSERVED'));
 assert.ok(draft.rows.find(r=>r.employeeId===b.employeeId).days.every(d=>d.reviewReasons.includes('NO_RECORDED_EMPLOYMENT_WINDOW')&&d.payableInput==='NOT_VERIFIED'));assert.doesNotMatch(JSON.stringify(draft),/PRIVATE/);
}));

test('dated draft preserves the exact leave approval lineage across revisions', () => fixture(async f => {
 const worker = f.employee();
 const previous = f.leave(worker, {projectId: null, portion: 'FULL_DAY'});
 const current = f.leave(worker, {
  projectId: null, requestId: previous.requestId, version: 2, operation: 'CORRECTION', portion: 'HALF_PM',
 });
 const out = await f.run();
 assert.equal(out.state, 'COMPANY_PERIOD_INPUTS_ONLY');
 const date = period.start;
 const [joined] = reconcileSyntheticDraftCalendar(out.draftInputs, [
  {projectId: null, date, kind: 'WORK_DAY', revisionId: uuid()},
 ]).rows;
 const observations = joined.days[0].locations[0].leaveObservations;
 for (const [source, version, approved] of [[previous, 1, false], [current, 2, true]]) {
  const row = observations.find(item => item.requestRevisionId === source.requestRevisionId);
  assert.equal(row.requestId, source.requestId);
  assert.equal(row.approvalId, source.approvalId);
  assert.equal(row.version, version);
  assert.equal(row.currentVersion, 2);
  assert.equal(row.currentApprovedNonCancellation, approved);
 }
 assert.equal((await f.workflow.capture(f.command)).state, 'SYNTHETIC_SOURCE_SNAPSHOT');
 const replacement = uuid();
 f.db.prepare('UPDATE approval_instances SET id = ? WHERE id = ?').run(replacement, current.approvalId);
 f.db.prepare('UPDATE hr_work_request_revisions SET approval_instance_id = ? WHERE id = ?').run(replacement, current.requestRevisionId);
 assert.equal((await f.workflow.verify(f.command)).reason, 'PAYROLL_READINESS_SOURCE_CHANGED');
 const refreshed = await f.run();
 assert.equal(refreshed.draftInputs.rows[0].days[0].locationSources[0].leaveObservations
  .find(row => row.requestRevisionId === current.requestRevisionId).approvalId, replacement);
}));

test('paired payroll review binds a correction to one exact predecessor and retains the original receipt', () => fixture(async f => {
 const employee = f.employee();
 const originalLeave = f.leave(employee, {projectId: null});
 const makerId = f.command.actorId;
 const checkerId = uuid();
 let checkerAllowed = true;
 const workflow = create(f.runWork, async (_tx, actor, scope) => actor === makerId && scope.companyId === f.companyId,
  f.readInputs, undefined, {
   makerId, checkerId,
   authorizeChecker: async (_tx, actor, scope) => checkerAllowed && actor === checkerId && scope.companyId === f.companyId,
  });
 const correction = {...f.command, requestId: uuid(), supersedesRequestId: f.command.requestId};
 const candidate = {...correction, requestId: uuid()};
 const checkerCommand = {...correction, actorId: checkerId};
 try {
  assert.equal((await f.workflow.capture(correction)).reason, 'PAYROLL_READINESS_CORRECTION_INVALID');
  assert.equal((await workflow.capture({...correction, supersedesRequestId: correction.requestId})).reason, 'PAYROLL_READINESS_CORRECTION_INVALID');
  assert.equal((await workflow.capture(correction)).reason, 'PAYROLL_READINESS_PREDECESSOR_UNAVAILABLE');
  assert.equal((await workflow.capture(f.command)).state, 'SYNTHETIC_SOURCE_SNAPSHOT');
  assert.equal((await workflow.capture(correction)).reason, 'PAYROLL_READINESS_CORRECTION_UNCHANGED');
  assert.equal((await workflow.capture({...correction, scope: {companyId: uuid()}})).reason, 'PAYROLL_READINESS_DENIED');
  f.leave(employee, {projectId: null, requestId: originalLeave.requestId, version: 2, operation: 'CORRECTION', portion: 'HALF_PM'});
  const captured = {state: 'SYNTHETIC_SOURCE_SNAPSHOT', requestId: correction.requestId,
   supersedesRequestId: f.command.requestId, ...flags, postingAuthorized: false};
  assert.deepEqual(await workflow.capture(correction), captured);
  assert.deepEqual(await workflow.capture(correction), captured);
  assert.equal((await workflow.capture(candidate)).reason, 'PAYROLL_READINESS_CORRECTION_CONFLICT');
  assert.equal((await workflow.capture(f.command)).reason, 'PAYROLL_READINESS_SUPERSEDED');
  assert.equal((await workflow.verify(correction)).reason, 'PAYROLL_READINESS_DENIED');
  assert.equal((await workflow.verify({...checkerCommand, supersedesRequestId: uuid()})).reason, 'PAYROLL_READINESS_REPLAY_MISMATCH');
  assert.deepEqual(await workflow.verify(checkerCommand), {...captured, state: 'SYNTHETIC_SOURCE_VERIFIED'});
  checkerAllowed = false;
  assert.equal((await workflow.verify(checkerCommand)).reason, 'PAYROLL_READINESS_DENIED');
 } finally { workflow.close(); }
}));

test('only a successful checker read can lock the exact Company-period source receipt', () => fixture(async f => {
 const employee = f.employee();
 const leave = f.leave(employee, {projectId: null});
 const checkerId = uuid();
 const checker = {...f.command, actorId: checkerId};
 const competing = {...f.command, requestId: uuid()};
 const workflow = create(f.runWork, async (_tx, actor, scope) =>
  actor === f.command.actorId && scope.companyId === f.companyId, f.readInputs, undefined, {
   makerId: f.command.actorId, checkerId,
   authorizeChecker: async (_tx, actor, scope) => actor === checkerId && scope.companyId === f.companyId,
  });
 try {
  assert.equal((await f.workflow.lock(f.command)).reason, 'PAYROLL_READINESS_DENIED');
  assert.equal((await workflow.lock(checker)).reason, 'PAYROLL_READINESS_RECEIPT_UNAVAILABLE');
  assert.equal((await workflow.capture(f.command)).state, 'SYNTHETIC_SOURCE_SNAPSHOT');
  assert.equal((await workflow.lock(f.command)).reason, 'PAYROLL_READINESS_DENIED');
  f.fail();
  assert.equal((await workflow.lock(checker)).reason, 'PAYROLL_READINESS_TRANSACTION_HOLD');
  assert.equal((await workflow.capture(competing)).state, 'SYNTHETIC_SOURCE_SNAPSHOT');
  const expected = {state: 'SYNTHETIC_SOURCE_LOCKED', requestId: f.command.requestId, ...flags, postingAuthorized: false};
  assert.deepEqual(await workflow.lock(checker), expected);
  assert.deepEqual(await workflow.lock(checker), expected);
  assert.equal((await workflow.lock({...competing, actorId: checkerId})).reason, 'PAYROLL_READINESS_PERIOD_LOCKED');
  assert.equal((await workflow.capture({...f.command, requestId: uuid()})).reason, 'PAYROLL_READINESS_PERIOD_LOCKED');
  f.leave(employee, {projectId: null, requestId: leave.requestId, version: 2, operation: 'CORRECTION', portion: 'HALF_PM'});
  assert.equal((await workflow.lock(checker)).reason, 'PAYROLL_READINESS_SOURCE_CHANGED');
  assert.equal((await workflow.capture({...competing, requestId: uuid(), supersedesRequestId: f.command.requestId})).reason, 'PAYROLL_READINESS_PERIOD_LOCKED');
 } finally { workflow.close(); }
}));

test('synthetic employee-day draft preserves distinct location minutes and flags impossible recorded actual totals without authorizing pay',()=>{
 const employeeId=uuid(),revisionId=uuid(),site=uuid(),date=period.start;
 const roster=[{employeeId}],windows=[{employeeId,revisionId,startDate:date,endDate:null}];
 const submitted=[{employeeId,workDate:date,employmentRevisionId:revisionId,batchId:uuid(),revisionId:uuid(),version:1,lineId:uuid(),sourceProjectId:null,startMinute:0,endMinute:120,recordedMinutes:120},{employeeId,workDate:date,employmentRevisionId:revisionId,batchId:uuid(),revisionId:uuid(),version:1,lineId:uuid(),sourceProjectId:site,startMinute:120,endMinute:360,recordedMinutes:240}];
 const pin=({batchId,revisionId,version,lineId})=>({batchId,revisionId,version,lineId});
 const overtime=[{scope:{employeeId,projectId:null},rows:[{actualEvidenceId:uuid(),requestRevisionId:uuid(),employmentRevisionId:revisionId,workDate:date,recordedActualMinutes:800,attendancePins:[pin(submitted[0])]}]},{scope:{employeeId,projectId:site},rows:[{actualEvidenceId:uuid(),requestRevisionId:uuid(),employmentRevisionId:revisionId,workDate:date,recordedActualMinutes:700,attendancePins:[pin(submitted[1])]}]}];
 const draft=prepareSyntheticPayrollDraftInputs(period,roster,windows,submitted,[],overtime,[]);
 assert.equal(draft.state,'SYNTHETIC_PAYROLL_DRAFT_INPUTS_ONLY');
 const day=draft.rows[0].days[0];assert.equal(day.recordedSubmittedMinutes,360);assert.equal(day.recordedActualOvertimeMinutes,1500);
 assert.deepEqual(day.locationSources.map(x=>[x.projectId,x.recordedSubmittedMinutes,x.recordedActualOvertimeMinutes]),[[null,120,800],[site,240,700]]);
 assert.ok(day.reviewReasons.includes('ACTUAL_OVERTIME_MINUTES_RECONCILIATION_REQUIRED'));
 const office=day.locationSources.find(x=>x.projectId===null);
 assert.deepEqual(office.submittedObservations,[{...pin(submitted[0]),employmentRevisionId:revisionId,startMinute:0,endMinute:120,recordedMinutes:120}]);
 assert.deepEqual(office.actualOvertimeObservations,[{...overtime[0].rows[0],projectId:null}]);
 const changed=structuredClone(overtime);changed[0].rows[0].attendancePins[0].revisionId=uuid();
 assert.equal(prepareSyntheticPayrollDraftInputs(period,roster,windows,submitted,[],changed,[]),null);
 const foreign=structuredClone(overtime);foreign[0].rows[0].attendancePins=[pin(submitted[1])];
 assert.equal(prepareSyntheticPayrollDraftInputs(period,roster,windows,submitted,[],foreign,[]),null);
 const returned={employeeId,workDate:date,employmentRevisionId:revisionId,batchId:uuid(),revisionId:uuid(),version:2,lineId:uuid(),projectId:null,state:'RETURNED'};
 const pendingDraft=prepareSyntheticPayrollDraftInputs(period,roster,windows,submitted,[returned],overtime,[]);
 assert.deepEqual(pendingDraft.rows[0].days[0].locationSources.find(x=>x.projectId===null).pendingObservations,[{...pin(returned),employmentRevisionId:revisionId,state:'RETURNED'}]);
 assert.equal(day.payableInput,'NOT_VERIFIED');assert.equal(draft.calculationAuthorized,false);assert.equal(draft.postingAuthorized,false);
 const next=draft.rows[0].days[1];assert.equal(next.recordedActualOvertimeMinutes,0);assert.deepEqual(next.locationSources,[]);
 const joined=reconcileSyntheticDraftCalendar(draft,[{projectId:null,date,kind:'WORK_DAY',revisionId:uuid()},{projectId:site,date,kind:'HOLIDAY',revisionId:uuid()}]);
 assert.deepEqual(joined.rows[0].days[0].locations.map(x=>[x.projectId,x.recordedSubmittedMinutes,x.recordedActualOvertimeMinutes]),[[null,120,800],[site,240,700]]);
 const summary=joined.rows[0].periodReview;
 assert.equal(summary.calendarDays,15);assert.equal(summary.unobservedDays,14);assert.equal(summary.observedDays,1);
 assert.equal(summary.recordedSubmittedMinutes,360);assert.equal(summary.recordedActualOvertimeMinutes,1500);
 assert.deepEqual(summary.calendarTotals,[{calendarKind:'HOLIDAY',locationDays:1,recordedSubmittedMinutes:240,recordedActualOvertimeMinutes:700,submittedLines:1,pendingLines:0,currentApprovedLeaveObservations:0},{calendarKind:'WORK_DAY',locationDays:1,recordedSubmittedMinutes:120,recordedActualOvertimeMinutes:800,submittedLines:1,pendingLines:0,currentApprovedLeaveObservations:0}]);
 assert.ok(summary.reviewDays[0].reasons.includes('MULTIPLE_CALENDAR_KINDS_OBSERVED'));assert.ok(summary.reviewDays[0].reasons.includes('ACTUAL_OVERTIME_MINUTES_RECONCILIATION_REQUIRED'));
 assert.equal(summary.payableInput,'NOT_VERIFIED');assert.equal(joined.calculationAuthorized,false);
 const corrupt=structuredClone(draft);corrupt.rows[0].days[0].recordedSubmittedMinutes++;
 assert.equal(reconcileSyntheticDraftCalendar(corrupt,[{projectId:null,date,kind:'WORK_DAY',revisionId:uuid()},{projectId:site,date,kind:'HOLIDAY',revisionId:uuid()}]),null);
});

test('dated draft location preserves observed leave portions and exact revision state without assigning pay',()=>{
 const employeeId=uuid(),revisionId=uuid(),site=uuid(),date=period.start;
 const make=(projectId,leavePortion,operation,approvalState,currentRevisionObserved)=>({
  employeeId,workDate:date,projectId,requestId:uuid(),requestRevisionId:uuid(),version:currentRevisionObserved?2:1,currentVersion:2,
  employmentRevisionId:revisionId,approvalId:uuid(),leavePortion,operation,approvalState,currentRevisionObserved,
 });
 const approved=make(site,'HALF_AM','REQUEST','APPROVED',true);
 const historical=make(site,'FULL_DAY','REQUEST','APPROVED',false);
 const cancellation=make(null,'HALF_PM','CANCELLATION','APPROVED',true);
 const pending=make(null,'HALF_AM','CORRECTION','SUBMITTED',true);
 const draft=prepareSyntheticPayrollDraftInputs(period,[{employeeId}],[{employeeId,revisionId,startDate:date,endDate:null}],[],[],[],[pending,cancellation,historical,approved]);
 const day=draft.rows[0].days[0],siteRows=day.locationSources.find(x=>x.projectId===site).leaveObservations,officeRows=day.locationSources.find(x=>x.projectId===null).leaveObservations;
 const find=(rows,l)=>rows.find(x=>x.requestRevisionId===l.requestRevisionId);
 assert.deepEqual(find(siteRows,approved),{requestId:approved.requestId,requestRevisionId:approved.requestRevisionId,version:2,currentVersion:2,employmentRevisionId:revisionId,approvalId:approved.approvalId,leavePortion:'HALF_AM',currentRevisionObserved:true,operation:'REQUEST',approvalState:'APPROVED',currentApprovedNonCancellation:true});
 assert.equal(find(siteRows,historical).currentApprovedNonCancellation,false);assert.equal(find(siteRows,historical).leavePortion,'FULL_DAY');
 assert.equal(find(officeRows,cancellation).currentApprovedNonCancellation,false);assert.equal(find(officeRows,pending).approvalState,'SUBMITTED');
 assert.deepEqual(day.currentApprovedLeaveRevisionIds,[approved.requestRevisionId]);assert.ok(day.reviewReasons.includes('UNRESOLVED_CURRENT_LEAVE_OBSERVED'));
 const joined=reconcileSyntheticDraftCalendar(draft,[{projectId:null,date,kind:'WORK_DAY',revisionId:uuid()},{projectId:site,date,kind:'HOLIDAY',revisionId:uuid()}]);
 assert.deepEqual(joined.rows[0].days[0].locations.find(x=>x.projectId===site).leaveObservations,siteRows);
 assert.equal(prepareSyntheticPayrollDraftInputs(period,[{employeeId}],[{employeeId,revisionId,startDate:date,endDate:null}],[],[],[],[{...approved,approvalId:'invalid'}]),null);
 assert.equal(prepareSyntheticPayrollDraftInputs(period,[{employeeId}],[{employeeId,revisionId,startDate:date,endDate:null}],[],[],[],[{...approved,version:1}]),null);
 assert.equal(day.payableInput,'NOT_VERIFIED');assert.equal(draft.calculationAuthorized,false);assert.equal(joined.postingAuthorized,false);
});

import './hr-payroll-cost-source.test.mjs';
import {prepareSyntheticPayrollCostSources} from '../../dist/hr/hr-payroll-cost-source.js';

test('canonical period readback reconciles private employee and Project cost sources before readiness custody',()=>fixture(async f=>{
 const a=f.employee(),b=f.employee(),p=uuid(),leaveOnly=uuid();
 const office=f.line(a,{projectId:null,start:480,end:600});
 f.ot(office);
 f.line(a,{projectId:p,start:600,end:840});
 f.line(b,{projectId:p,start:480,end:780});
 f.leave(a,{projectId:leaveOnly,day:'2026-12-02',portion:'HALF_AM'});
 const observed=await f.run();
 assert.equal(observed.state,'COMPANY_PERIOD_INPUTS_ONLY');
 const cost=prepareSyntheticPayrollCostSources(observed.draftInputs,observed.projectSources);
 assert.equal(cost.state,'SYNTHETIC_PAYROLL_COST_SOURCE_ONLY');
 assert.equal(cost.locations.find(x=>x.projectId===p).recordedSubmittedMinutes,540);
 assert.equal(cost.locations.find(x=>x.projectId===p).observedWorkerCount,2);
 assert.equal(cost.locations.find(x=>x.projectId===null).actualOvertimeSources,1);
 assert.equal(cost.locations.find(x=>x.projectId===leaveOnly).approvedLeaveObservations,1);
 assert.equal(cost.costAllocationAuthorized,false);
 assert.equal(cost.postingAuthorized,false);
 const receipt=await f.workflow.capture(f.command);
 assert.equal(receipt.state,'SYNTHETIC_SOURCE_SNAPSHOT');
 assert.doesNotMatch(JSON.stringify(receipt),new RegExp([a.employeeId,b.employeeId,p,leaveOnly,'PRIVATE'].join('|')));
 const drifted=create(f.runWork,async(_tx,actor,s)=>actor===f.command.actorId&&s.companyId===f.companyId,async tx=>{
  const read=await f.readInputs(tx);
  assert.equal(read.state,'COMPANY_PERIOD_INPUTS_ONLY');
  return {...read,projectSources:read.projectSources.map(x=>x.projectId===p?{...x,rawSubmittedMinutes:x.rawSubmittedMinutes+1}:x)};
 });
 try{assert.equal((await drifted.capture(f.command)).reason,'PAYROLL_COST_SOURCE_RECONCILIATION_HOLD');}finally{drifted.close();}
}));


import './hr-payroll-cost-selection.test.mjs';
import './hr-payroll-cost-conservation.test.mjs';
import './hr-payroll-cost-lineage.test.mjs';
import {
 reconcileSyntheticPayrollCostAttributions,
 reconcileSyntheticPayrollStatementTotals,
 reconcileSyntheticPayrollOutputControls,
 reconcileSyntheticPayrollLedgerReview,
 rehearseSyntheticPayrollCostSources,
} from '../../dist/hr/hr-payroll-cost-rehearsal.js';
import {verifySyntheticPayrollCostLineage} from '../../dist/hr/hr-payroll-cost-lineage.js';
import {reconcileSyntheticPayrollCostSelection} from '../../dist/hr/hr-payroll-cost-conservation.js';
import {reviewSyntheticPayrollCostSelection} from '../../dist/hr/hr-payroll-cost-selection.js';
test('disposable D13 rehearsal uses canonical period observations and never authorizes payable time',()=>fixture(async f=>{
 const e=f.employee(),p=uuid();
 const a=f.line(e,{projectId:null,start:480,end:600});
 f.ot(a);
 const b=f.line(e,{projectId:p,start:600,end:840});
 const input=await f.run();assert.equal(input.state,'COMPANY_PERIOD_INPUTS_ONLY');
 const choices=[];
 for(const employee of input.draftInputs.rows)for(const day of employee.days)for(const loc of day.locationSources){
  const scope={employeeId:employee.employeeId,workDate:day.workDate,projectId:loc.projectId};
  for(const line of loc.submittedObservations)choices.push({...scope,kind:'ATTENDANCE',sourceId:line.lineId,decision:'OBSERVE'});
  for(const ot of loc.actualOvertimeObservations)choices.push({...scope,kind:'ACTUAL_OVERTIME',sourceId:ot.actualEvidenceId,decision:'OBSERVE'});
 }
 assert.equal(choices.length,3);
 const out=reviewSyntheticPayrollCostSelection(input.draftInputs,choices);
 assert.equal(out.state,'SYNTHETIC_COST_SOURCE_SELECTION_ONLY');
 assert.equal(out.rows.find(x=>x.projectId===null).observedAttendance[0].lineId,a.lineId);
 assert.equal(out.rows.find(x=>x.projectId===p).observedAttendance[0].lineId,b.lineId);
 assert.equal(out.rows.find(x=>x.projectId===null).observedOvertime[0].recordedActualMinutes,0);
 assert.equal(out.costAllocationAuthorized,false);
 assert.equal(out.postingAuthorized,false);
 const census=prepareSyntheticPayrollCostSources(input.draftInputs,input.projectSources);
 assert.ok(census);
 assert.equal(reconcileSyntheticPayrollCostSelection(out,census),true);
 assert.equal(verifySyntheticPayrollCostLineage(input.draftInputs,out),true);
 const substituted=structuredClone(out);
 substituted.rows.find(x=>x.projectId===p).observedAttendance[0].lineId=uuid();
 assert.equal(reconcileSyntheticPayrollCostSelection(substituted,census),true);
 assert.equal(verifySyntheticPayrollCostLineage(input.draftInputs,substituted),false);
 const tampered=structuredClone(out);
 tampered.rows.find(x=>x.projectId===null).observedOvertime.pop();
 assert.equal(reconcileSyntheticPayrollCostSelection(tampered,census),false);
 assert.equal(reviewSyntheticPayrollCostSelection(input.draftInputs,choices.slice(1)),null);
 const reconciled=rehearseSyntheticPayrollCostSources(input.draftInputs,input.projectSources,choices);
 assert.equal(reconciled.state,'SYNTHETIC_COST_REHEARSAL_RECONCILED');
 assert.deepEqual(reconciled.counts,{observedAttendance:2,heldAttendance:0,observedOvertime:1,heldOvertime:0,observedZeroOvertime:1,heldZeroOvertime:0});
 for(const flag of ['sourceCompletenessConfirmed','payableInputVerified','costAllocationAuthorized','calculationAuthorized','exportAuthorized','postingAuthorized'])assert.equal(reconciled[flag],false);
 for(const id of [e.employeeId,p,a.lineId,b.lineId])assert.ok(!JSON.stringify(reconciled).includes(id));
 const held=choices.map(choice=>({...choice,decision:'HOLD'}));
 const heldResult=rehearseSyntheticPayrollCostSources(input.draftInputs,input.projectSources,held);
 assert.equal(heldResult.state,'SYNTHETIC_COST_REHEARSAL_RECONCILED');
 assert.deepEqual(heldResult.counts,{observedAttendance:0,heldAttendance:2,observedOvertime:0,heldOvertime:1,observedZeroOvertime:0,heldZeroOvertime:1});
 const costFixture={
  fixture:'DISPOSABLE_PAYROLL_COST_ATTRIBUTION_ONLY',period:input.draftInputs.period,
  costs:[{employeeId:e.employeeId,suppliedTHB:'9999999999999999.99',unassignedTHB:'0.01'}],
  attributions:[
   {employeeId:e.employeeId,workDate:period.start,projectId:null,kind:'ATTENDANCE',sourceId:a.lineId,suppliedTHB:'9000000000000000.01'},
   {employeeId:e.employeeId,workDate:period.start,projectId:p,kind:'ATTENDANCE',sourceId:b.lineId,suppliedTHB:'999999999999999.97'},
  ],
 };
 const attribute=(cost=costFixture,selection=choices)=>reconcileSyntheticPayrollCostAttributions(
  input.draftInputs,input.projectSources,selection,cost,
 );
 const costReview=attribute();
 assert.deepEqual(costReview,{
  state:'SYNTHETIC_COST_ATTRIBUTION_REHEARSAL_RECONCILED',workerCount:1,attributionCount:2,
  attributedSatang:'999999999999999998',unassignedSatang:'1',
  sourceCompletenessConfirmed:false,payableInputVerified:false,costAllocationAuthorized:false,
  calculationAuthorized:false,exportAuthorized:false,postingAuthorized:false,
 });
 for(const member of [e.employeeId,p,a.lineId,b.lineId])assert.ok(!JSON.stringify(costReview).includes(member));
 assert.equal(attribute(costFixture,held),null);
 assert.equal(attribute({...costFixture,attributions:[...costFixture.attributions,costFixture.attributions[0]]}),null);
 assert.equal(attribute({...costFixture,attributions:[
  {...costFixture.attributions[0],projectId:p},costFixture.attributions[1],
 ]}),null);
 assert.equal(attribute({...costFixture,costs:[{...costFixture.costs[0],unassignedTHB:'0.00'}]}),null);
 assert.equal(attribute({...costFixture,period:{...costFixture.period,end:'2026-12-31'}}),null);
 const statement={
  fixture:'DISPOSABLE_PAYROLL_STATEMENT_TOTALS_ONLY',period:costFixture.period,
  rows:[{employeeId:e.employeeId,grossTHB:'9999999999999999.98',employeeDeductionsTHB:'0.01',netTHB:'9999999999999999.97',employerChargesTHB:'0.01'}],
 };
 const statementResult=reconcileSyntheticPayrollStatementTotals(costFixture,statement);
 assert.equal(statementResult.state,'SYNTHETIC_PAYROLL_STATEMENT_TOTALS_RECONCILED');
 assert.equal(statementResult.employerCostSatang,'999999999999999999');
 assert.equal(statementResult.netSatang,'999999999999999997');
 assert.equal(statementResult.payslipIssued,false);
 assert.equal(statementResult.bankExportCreated,false);
 assert.ok(!JSON.stringify(statementResult).includes(e.employeeId));
 for(const patch of [{netTHB:'9999999999999999.96'},{employerChargesTHB:'0.02'},{employeeId:uuid()},{employeeDeductionsTHB:'-0.01'},{grossTHB:'1.001'}]){
  assert.equal(reconcileSyntheticPayrollStatementTotals(costFixture,{...statement,rows:[{...statement.rows[0],...patch}]}),null);
 }
 assert.equal(reconcileSyntheticPayrollStatementTotals(costFixture,{...statement,rows:[]}),null);
 assert.equal(reconcileSyntheticPayrollStatementTotals(costFixture,{...statement,period:{...statement.period,end:'2026-12-31'}}),null);
 const rule={id:uuid(),debitAccountIds:[uuid(),uuid()],creditAccountId:uuid()};
 const ledger={
  fixture:'DISPOSABLE_PAYROLL_LEDGER_REVIEW_ONLY',period:costFixture.period,ruleRevisionId:rule.id,
  debitLines:[
   {kind:'OFFICE',projectId:null,accountId:rule.debitAccountIds[0],amountTHB:'9000000000000000.01'},
   {kind:'PROJECT',projectId:p,accountId:rule.debitAccountIds[1],amountTHB:'999999999999999.97'},
   {kind:'UNASSIGNED',projectId:null,accountId:rule.debitAccountIds[0],amountTHB:'0.01'},
  ],
  balancingCredit:{accountId:rule.creditAccountId,amountTHB:'9999999999999999.99'},
 };
 const ledgerReview=(proposed=ledger,selectedRule=rule,selection=choices)=>
  reconcileSyntheticPayrollLedgerReview(input.draftInputs,input.projectSources,selection,costFixture,proposed,selectedRule);
 const acceptedLedger=ledgerReview();
 assert.deepEqual(acceptedLedger,{
  state:'SYNTHETIC_PAYROLL_LEDGER_REVIEW_RECONCILED',debitSatang:'999999999999999999',
  creditSatang:'999999999999999999',debitLineCount:3,journalPosted:false,
  sourceCompletenessConfirmed:false,payableInputVerified:false,costAllocationAuthorized:false,
  calculationAuthorized:false,exportAuthorized:false,postingAuthorized:false,
 });
 assert.deepEqual(ledgerReview({...ledger,debitLines:ledger.debitLines.toReversed()}),acceptedLedger);
 for(const privateId of [e.employeeId,p,a.lineId,b.lineId,rule.id,...rule.debitAccountIds,rule.creditAccountId]){
  assert.ok(!JSON.stringify(acceptedLedger).includes(privateId));
 }
 const [office,project,residual]=ledger.debitLines;
 const debitMappings=[
  {kind:'OFFICE',projectId:null,accountId:office.accountId},
  {kind:'PROJECT',projectId:p,accountId:project.accountId},
  {kind:'UNASSIGNED',projectId:null,accountId:residual.accountId},
 ];
 const reviewMapped=(proposal,mappings)=>reconcileSyntheticPayrollLedgerReview(
  input.draftInputs,input.projectSources,choices,costFixture,proposal,rule,mappings,
 );
 assert.deepEqual(reviewMapped(ledger,debitMappings.toReversed()),acceptedLedger);
 const switched={
  ...ledger,debitLines:[{...office,accountId:project.accountId},{...project,accountId:office.accountId},residual],
 };
 assert.deepEqual(ledgerReview(switched),acceptedLedger);
 assert.equal(reviewMapped(switched,debitMappings),null);
 assert.equal(reviewMapped(ledger,[debitMappings[0],debitMappings[0],debitMappings[2]]),null);
 assert.equal(reviewMapped(ledger,debitMappings.slice(1)),null);
 assert.equal(ledgerReview({...ledger,debitLines:[{...office,amountTHB:'9000000000000000.00'},project,{...residual,amountTHB:'0.02'}]}),null);
 assert.equal(ledgerReview({...ledger,debitLines:[office,{...project,projectId:uuid()},residual]}),null);
 assert.equal(ledgerReview({...ledger,debitLines:[office,project,office]}),null);
 assert.equal(ledgerReview({...ledger,debitLines:[office,project,{...residual,accountId:uuid()}]}),null);
 assert.equal(ledgerReview({...ledger,balancingCredit:{...ledger.balancingCredit,amountTHB:'9999999999999999.98'}}),null);
 assert.equal(ledgerReview(ledger,{...rule,id:uuid()}),null);
 assert.equal(ledgerReview(ledger,rule,held),null);
 assert.equal(rehearseSyntheticPayrollCostSources(input.draftInputs,input.projectSources,choices.slice(1)).reason,'SOURCE_DISPOSITION_HOLD');
 const drift=input.projectSources.map(row=>({...row,rawSubmittedMinutes:row.rawSubmittedMinutes+1}));
 assert.equal(rehearseSyntheticPayrollCostSources(input.draftInputs,drift,choices).reason,'CENSUS_RECONCILIATION_HOLD');
 const before=process.env.NODE_ENV;
 try{process.env.NODE_ENV='production';assert.equal(rehearseSyntheticPayrollCostSources(input.draftInputs,input.projectSources,choices).reason,'NON_TEST_EXECUTION');}
 finally{if(before===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=before;}
}));

test('employee-day draft holds overlapping submitted clock intervals even below 24h; adjacent and separate days are not overlaps',()=>{
 const employeeId=uuid(),revisionId=uuid(),site=uuid(),otherSite=uuid(),date=period.start;
 const roster=[{employeeId}],windows=[{employeeId,revisionId,startDate:date,endDate:null}];
 const interval=(sourceProjectId,startMinute,endMinute,workDate=date)=>({employeeId,workDate,employmentRevisionId:revisionId,batchId:uuid(),revisionId:uuid(),version:1,lineId:uuid(),sourceProjectId,startMinute,endMinute,recordedMinutes:endMinute-startMinute});
 const reason='OVERLAPPING_SUBMITTED_ATTENDANCE_INTERVALS_OBSERVED';
 const prepare=lines=>prepareSyntheticPayrollDraftInputs(period,roster,windows,lines,[],[],[]);
 for(const lines of [
  [interval(null,480,720),interval(site,660,780)],
  [interval(site,480,720),interval(site,540,600)],
  [interval(site,480,600),interval(otherSite,480,600)],
  [interval(site,480,900),interval(otherSite,500,510),interval(null,800,850)],
 ]){
  const draft=prepare(lines);
  assert.ok(draft);
  const day=draft.rows[0].days[0];
  assert.equal(day.reviewReasons.filter(x=>x===reason).length,1);
  assert.equal(day.recordedSubmittedMinutes,lines.reduce((n,x)=>n+x.recordedMinutes,0));
  assert.ok(day.recordedSubmittedMinutes<1440);
  assert.equal(day.payableInput,'NOT_VERIFIED');
  assert.equal(draft.calculationAuthorized,false);
  assert.equal(draft.postingAuthorized,false);
  const choices=lines.map(l=>({employeeId,workDate:date,projectId:l.sourceProjectId,kind:'ATTENDANCE',sourceId:l.lineId,decision:'OBSERVE'}));
  assert.equal(reviewSyntheticPayrollCostSelection(draft,choices),null);
  const held=reviewSyntheticPayrollCostSelection(draft,choices.map(c=>({...c,decision:'HOLD'})));
  assert.equal(held.rows.flatMap(x=>x.heldAttendance).length,lines.length);
  assert.equal(held.costAllocationAuthorized,false);
  assert.deepEqual(prepare([...lines].reverse()),draft);
 }
 const adjacent=[interval(null,480,600),interval(site,600,720),interval(otherSite,480,600,'2026-12-02')];
 const draft=prepare(adjacent);
 assert.ok(draft.rows[0].days.slice(0,2).every(d=>!d.reviewReasons.includes(reason)));
 const choices=adjacent.map(l=>({employeeId,workDate:l.workDate,projectId:l.sourceProjectId,kind:'ATTENDANCE',sourceId:l.lineId,decision:'OBSERVE'}));
 assert.equal(reviewSyntheticPayrollCostSelection(draft,choices).state,'SYNTHETIC_COST_SOURCE_SELECTION_ONLY');
});

test('documents exact overlap spans and independently verifies every held attendance source',()=>{
 const employeeId=uuid(),employmentRevisionId=uuid(),site=uuid(),otherSite=uuid();
 const interval=(sourceProjectId,startMinute,endMinute)=>({
  employeeId,workDate:period.start,employmentRevisionId,sourceProjectId,startMinute,endMinute,
  recordedMinutes:endMinute-startMinute,batchId:uuid(),revisionId:uuid(),version:1,lineId:uuid(),
 });
 const lines=[interval(null,480,600),interval(site,510,570),interval(otherSite,540,620),interval(site,750,810)];
 const prepare=rows=>prepareSyntheticPayrollDraftInputs(period,[{employeeId}],[
  {employeeId,revisionId:employmentRevisionId,startDate:period.start,endDate:null},
 ],rows,[],[],[]);
 const draft=prepare(lines);
 const day=draft.rows[0].days[0];
 assert.equal(day.recordedSubmittedMinutes,320);
 assert.deepEqual(day.attendanceCoverage,{
  coveredMinutes:200,overlappingClockMinutes:90,duplicateObservedMinutes:120,
  overlaps:[
   {startMinute:510,endMinute:540,observations:2},
   {startMinute:540,endMinute:570,observations:3},
   {startMinute:570,endMinute:600,observations:2},
  ],
 });
 const holds=lines.slice(0,3).map(({lineId,revisionId})=>({lineId,revisionId,reference:'synthetic review'}));
 const receipt=reconcileSyntheticPayrollAttendanceHolds(draft,holds);
 assert.deepEqual(receipt,{
  state:'SYNTHETIC_ATTENDANCE_HOLDS_RECONCILED',overlappingDays:1,heldSources:3,reviewPin:receipt.reviewPin,
  payableInputVerified:false,calculationAuthorized:false,exportAuthorized:false,postingAuthorized:false,
 });
 assert.deepEqual(reconcileSyntheticPayrollAttendanceHolds(prepare(lines.toReversed()),holds.toReversed(),receipt.reviewPin),receipt);
 assert.equal(reconcileSyntheticPayrollAttendanceHolds(draft,holds.slice(1)),null);
 assert.equal(reconcileSyntheticPayrollAttendanceHolds(draft,[...holds,{...holds[0],lineId:lines[3].lineId,revisionId:lines[3].revisionId}]),null);
 assert.equal(reconcileSyntheticPayrollAttendanceHolds(draft,[{...holds[0],revisionId:uuid()},...holds.slice(1)]),null);
 const shifted=prepare([{...lines[0],startMinute:481,endMinute:601},...lines.slice(1)]);
 assert.equal(reconcileSyntheticPayrollAttendanceHolds(shifted,holds,receipt.reviewPin),null);
 const changedReference=[{...holds[0],reference:'different review'},...holds.slice(1)];
 assert.equal(reconcileSyntheticPayrollAttendanceHolds(draft,changedReference,receipt.reviewPin),null);
});

test('canonical attendance overlap review returns only an exact held-source receipt, never readiness',()=>fixture(async f=>{
 const e=f.employee();
 const a=f.line(e,{projectId:null,start:480,end:600});
 const b=f.line(e,{start:510,end:570});
 const c=f.line(e,{start:540,end:620});
 const d=f.line(e,{start:750,end:810});
 const holds=[a,b,c].map(({lineId,revisionId})=>({lineId,revisionId,reference:'fixture source hold'}));
 assert.equal((await f.run()).state,'HOLD');
 const receipt=await f.review(holds);
 assert.deepEqual(receipt,{
  state:'SYNTHETIC_CANONICAL_ATTENDANCE_HOLD_REVIEW_ONLY',
  overlappingDays:1,heldSources:3,overlappingClockMinutes:90,duplicateObservedMinutes:120,reviewPin:receipt.reviewPin,
  payableInputVerified:false,sourceCompletenessConfirmed:false,calculationAuthorized:false,exportAuthorized:false,postingAuthorized:false,
 });
 assert.match(receipt.reviewPin,/^[a-f0-9]{64}$/);
 assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE|fixture source hold/);
 for(const source of [a,b,c,d])assert.ok(!JSON.stringify(receipt).includes(source.lineId));
 assert.deepEqual(await f.review(holds.toReversed(),receipt.reviewPin),receipt);
 for(const invalid of [holds.slice(1),[...holds,holds[0]], [...holds,{lineId:d.lineId,revisionId:d.revisionId,reference:'unrelated'}],
  [{...holds[0],revisionId:uuid()},...holds.slice(1)]])assert.equal(await f.review(invalid),null);
 assert.equal(await f.review(holds,receipt.reviewPin,uuid()),null);
 assert.equal(await f.review([{...holds[0],reference:'different'},...holds.slice(1)],receipt.reviewPin),null);
 f.readOnly('off');assert.equal(await f.review(holds),null);f.readOnly('on');
 f.isolation('read committed');assert.equal(await f.review(holds),null);f.isolation('serializable');
 f.denyScope(e.employeeId);assert.equal(await f.review(holds),null);f.denyScope(null);
 f.denyEmployee(e.employeeId);assert.equal(await f.review(holds),null);f.denyEmployee(null);
 f.omit(true);assert.equal(await f.review(holds),null);f.omit(false);
 f.db.prepare('UPDATE hr_attendance_lines SET start_minute=?,end_minute=? WHERE id=?').run(481,601,a.lineId);
 assert.equal(await f.review(holds,receipt.reviewPin),null);
 assert.ok(await f.review(holds));
 assert.equal((await f.run()).state,'HOLD');
 process.env.NODE_ENV='production';try{assert.equal(await f.review(holds),null);}finally{process.env.NODE_ENV='test';}
}));


test('independent synthetic component and payment controls conserve each worker, including explicit zero rows',()=>{
 const period={start:'2026-12-01',end:'2026-12-15',scheduledPayDate:'2026-12-20'};
 const costs={fixture:'DISPOSABLE_PAYROLL_COST_ATTRIBUTION_ONLY',period,costs:[
  {employeeId:'synthetic-a',suppliedTHB:'120.01',unassignedTHB:'120.01'},
  {employeeId:'synthetic-b',suppliedTHB:'51.00',unassignedTHB:'51.00'},
  {employeeId:'synthetic-zero',suppliedTHB:'0.00',unassignedTHB:'0.00'},
 ],attributions:[]};
 const statement={fixture:'DISPOSABLE_PAYROLL_STATEMENT_TOTALS_ONLY',period,rows:[
  {employeeId:'synthetic-a',grossTHB:'110.01',employeeDeductionsTHB:'10.01',netTHB:'100.00',employerChargesTHB:'10.00'},
  {employeeId:'synthetic-b',grossTHB:'50.00',employeeDeductionsTHB:'5.00',netTHB:'45.00',employerChargesTHB:'1.00'},
  {employeeId:'synthetic-zero',grossTHB:'0.00',employeeDeductionsTHB:'0.00',netTHB:'0.00',employerChargesTHB:'0.00'},
 ]};
 const controls={fixture:'DISPOSABLE_PAYROLL_OUTPUT_CONTROL_ONLY',period,componentRows:[
  {employeeId:'synthetic-a',evidenceId:'a-earn-1',kind:'GROSS',amountTHB:'100.00'},
  {employeeId:'synthetic-a',evidenceId:'a-earn-2',kind:'GROSS',amountTHB:'10.01'},
  {employeeId:'synthetic-a',evidenceId:'a-deduct',kind:'EMPLOYEE_DEDUCTION',amountTHB:'10.01'},
  {employeeId:'synthetic-a',evidenceId:'a-charge',kind:'EMPLOYER_CHARGE',amountTHB:'10.00'},
  {employeeId:'synthetic-b',evidenceId:'b-earn',kind:'GROSS',amountTHB:'50.00'},
  {employeeId:'synthetic-b',evidenceId:'b-deduct',kind:'EMPLOYEE_DEDUCTION',amountTHB:'5.00'},
  {employeeId:'synthetic-b',evidenceId:'b-charge',kind:'EMPLOYER_CHARGE',amountTHB:'1.00'},
  {employeeId:'synthetic-zero',evidenceId:'zero-earn',kind:'GROSS',amountTHB:'0.00'},
  {employeeId:'synthetic-zero',evidenceId:'zero-deduct',kind:'EMPLOYEE_DEDUCTION',amountTHB:'0.00'},
  {employeeId:'synthetic-zero',evidenceId:'zero-charge',kind:'EMPLOYER_CHARGE',amountTHB:'0.00'},
 ],paymentRows:[
  {employeeId:'synthetic-a',evidenceId:'pay-a',amountTHB:'100.00'},
  {employeeId:'synthetic-b',evidenceId:'pay-b',amountTHB:'45.00'},
  {employeeId:'synthetic-zero',evidenceId:'pay-zero',amountTHB:'0.00'},
 ]};
 const check=(input=controls)=>reconcileSyntheticPayrollOutputControls(costs,statement,input);
 const receipt=check();
 assert.equal(receipt.state,'SYNTHETIC_PAYROLL_OUTPUT_CONTROLS_RECONCILED');
 assert.equal(receipt.componentCount,10);assert.equal(receipt.paymentControlCount,3);assert.equal(receipt.zeroNetCount,1);
 assert.equal(receipt.netSatang,'14500');assert.equal(receipt.employerCostSatang,'17101');
 for(const key of ['calculationAuthorized','exportAuthorized','postingAuthorized','payslipIssued','bankExportCreated','paymentAuthorized'])assert.equal(receipt[key],false);
 for(const id of ['synthetic-a','synthetic-b','synthetic-zero','a-earn-1','pay-a'])assert.ok(!JSON.stringify(receipt).includes(id));
 assert.deepEqual(check({...controls,componentRows:controls.componentRows.toReversed(),paymentRows:controls.paymentRows.toReversed()}),receipt);
 for(const mutate of [
  c=>{c.componentRows.pop();},c=>{c.componentRows[1].evidenceId=c.componentRows[0].evidenceId;},
  c=>{c.componentRows[0].kind='UNKNOWN';},c=>{c.componentRows[0].amountTHB='100.001';},
  c=>{c.componentRows[0].amountTHB='99.99';c.componentRows[4].amountTHB='50.01';},
  c=>{c.componentRows[0].employeeId='foreign';},c=>{c.paymentRows.pop();},
  c=>{c.paymentRows[1].evidenceId=c.paymentRows[0].evidenceId;},
  c=>{c.paymentRows[0].evidenceId=c.componentRows[0].evidenceId;},
  c=>{c.paymentRows[2].evidenceId=c.componentRows.find(row=>row.employeeId==='synthetic-zero').evidenceId;},
  c=>{c.componentRows[0]=null;},c=>{c.paymentRows[0]=null;},
  c=>{c.paymentRows[1].employeeId=c.paymentRows[0].employeeId;},
  c=>{c.paymentRows[0].amountTHB='99.99';c.paymentRows[1].amountTHB='45.01';},
  c=>{c.period={...period,scheduledPayDate:'2026-12-21'};},
 ]){const changed=structuredClone(controls);mutate(changed);assert.equal(check(changed),null);}
});

test('synthetic output control uses exact satang beyond safe JS integer and holds unapproved execution',()=>{
 const period={start:'2026-12-01',end:'2026-12-15',scheduledPayDate:'2026-12-20'};
 const costs={fixture:'DISPOSABLE_PAYROLL_COST_ATTRIBUTION_ONLY',period,costs:[
  {employeeId:'synthetic-a',suppliedTHB:'9999999999999999.99',unassignedTHB:'9999999999999999.99'},
 ],attributions:[]};
 const statement={fixture:'DISPOSABLE_PAYROLL_STATEMENT_TOTALS_ONLY',period,rows:[
  {employeeId:'synthetic-a',grossTHB:'9999999999999999.98',employeeDeductionsTHB:'0.01',netTHB:'9999999999999999.97',employerChargesTHB:'0.01'},
 ]};
 const controls={fixture:'DISPOSABLE_PAYROLL_OUTPUT_CONTROL_ONLY',period,componentRows:[
  {employeeId:'synthetic-a',evidenceId:'earn-1',kind:'GROSS',amountTHB:'9999999999999999.97'},
  {employeeId:'synthetic-a',evidenceId:'earn-2',kind:'GROSS',amountTHB:'0.01'},
  {employeeId:'synthetic-a',evidenceId:'deduction',kind:'EMPLOYEE_DEDUCTION',amountTHB:'0.01'},
  {employeeId:'synthetic-a',evidenceId:'charge',kind:'EMPLOYER_CHARGE',amountTHB:'0.01'},
 ],paymentRows:[{employeeId:'synthetic-a',evidenceId:'payment',amountTHB:'9999999999999999.97'}]};
 const check=()=>reconcileSyntheticPayrollOutputControls(costs,statement,controls);
 assert.equal(check().netSatang,'999999999999999997');
 assert.equal(check().employerCostSatang,'999999999999999999');
 const saved=process.env.NODE_ENV;
 try{process.env.NODE_ENV='production';assert.equal(check(),null);}
 finally{if(saved===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=saved;}
});
