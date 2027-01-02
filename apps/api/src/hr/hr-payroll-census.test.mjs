import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readPayrollOvertimeCensus as census} from '../../dist/hr/hr-payroll-census.js';
import {preparePayrollOvertimeSource as prepare} from '../../dist/hr/hr-payroll-source-readiness.js';
import {confirmedPayrollPeriod,decodePayrollEvidence} from '../../dist/hr/hr-payroll-canonical-input.js';
const period=confirmedPayrollPeriod('2026-12-01');
function fixture(fn){
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE hr_work_requests(id TEXT PRIMARY KEY,company_id TEXT,employee_id TEXT,kind TEXT,current_version INTEGER);
 CREATE TABLE hr_work_request_revisions(id TEXT PRIMARY KEY,company_id TEXT,request_id TEXT,version INTEGER,operation TEXT,approval_instance_id TEXT,project_id TEXT);
 CREATE TABLE hr_work_request_days(company_id TEXT,revision_id TEXT,work_date TEXT,requested_overtime_minutes INTEGER);
 CREATE TABLE approval_instances(id TEXT PRIMARY KEY,approval_state TEXT,company_id TEXT,entity_type TEXT,entity_id TEXT);
 CREATE TABLE captures(id TEXT,revision_id TEXT,company_id TEXT,work_date TEXT,requested_minutes INTEGER,actual_minutes INTEGER,excess_reason TEXT,pins TEXT,intervals TEXT);
 CREATE TABLE attendance(revision_id TEXT,source TEXT);`);
 const scope={companyId:randomUUID(),employeeId:randomUUID(),projectId:randomUUID()};let calls=0,queries=0,level='serializable';
 const tx={$queryRaw:async(parts,...values)=>{queries++;if(parts[0].includes('current_setting'))return [{level}];
  // SQLite relational query seam: remove PostgreSQL parameter casts only;
  // actual joins, bound scope/date parameters, ordering, LIMIT are executed.
  const sql=parts.join('?').replace(/CAST\(\? AS (uuid|date)\)/g,'?');
  return db.prepare(sql).all(...values);
 }};
 function add(o={}){
  const s={...scope,...o},id=randomUUID(),requestId=o.requestId??randomUUID(),approval=randomUUID(),version=o.version??1,current=o.currentVersion??version,day=o.day??'2026-12-01',requested=o.requested??90,actual=o.actual??0,employmentRevisionId=randomUUID();
  db.prepare('INSERT OR IGNORE INTO hr_work_requests VALUES (?,?,?,?,?)').run(requestId,s.companyId,s.employeeId,o.kind??'OVERTIME',current);
  db.prepare('INSERT INTO hr_work_request_revisions VALUES (?,?,?,?,?,?,?)').run(id,s.companyId,requestId,version,o.operation??'REQUEST',approval,s.projectId);
  db.prepare('INSERT INTO hr_work_request_days VALUES (?,?,?,?)').run(s.companyId,id,day,requested);
  db.prepare('INSERT INTO approval_instances VALUES (?,?,?,?,?)').run(approval,o.state??'APPROVED',o.approvalCompanyId??s.companyId,'HR_WORK_REQUEST_REVISION',id);
  const pin={batchId:randomUUID(),revisionId:randomUUID(),version:1,lineId:randomUUID()};
  const source={...pin,companyId:s.companyId,employeeId:s.employeeId,employmentRevisionId,projectId:s.projectId,workDate:day,startMinute:900,endMinute:1080,allocationId:null,workCompanyId:s.companyId,workProjectId:s.projectId};
  db.prepare('INSERT INTO attendance VALUES (?,?)').run(id,JSON.stringify(source));
  if(!o.missing)db.prepare('INSERT INTO captures VALUES (?,?,?,?,?,?,?,?,?)').run(randomUUID(),id,s.companyId,day,requested,actual,null,JSON.stringify([pin]),JSON.stringify(actual?[{...pin,startMinute:900,endMinute:900+actual}]:[]));
  return {id,requestId,approval,source};
 }
 async function read(s,selection){calls++;assert.deepEqual(s,scope);assert.ok(Object.isFrozen(s));
  const row=db.prepare('SELECT r.*,q.current_version,a.approval_state,d.requested_overtime_minutes FROM hr_work_request_revisions r JOIN hr_work_requests q ON q.id=r.request_id JOIN approval_instances a ON a.id=r.approval_instance_id JOIN hr_work_request_days d ON d.revision_id=r.id WHERE r.id=? AND d.work_date=?').get(selection.requestRevisionId,selection.workDate);
  const saved=db.prepare('SELECT * FROM captures WHERE revision_id=? AND work_date=?').get(selection.requestRevisionId,selection.workDate);
  const src=JSON.parse(db.prepare('SELECT source FROM attendance WHERE revision_id=?').get(selection.requestRevisionId).source);
  const capture=saved?{id:saved.id,revisionId:saved.revision_id,companyId:saved.company_id,workDate:saved.work_date,requestedMinutes:saved.requested_minutes,actualMinutes:saved.actual_minutes,excessReason:saved.excess_reason,...decodePayrollEvidence(JSON.parse(saved.pins),JSON.parse(saved.intervals))}:null;
  const result=prepare({revisionId:row.id,version:row.version,currentVersion:row.current_version,approvalState:row.approval_state,operation:row.operation,companyId:s.companyId,employeeId:s.employeeId,projectId:s.projectId,employmentRevisionId:src.employmentRevisionId,workDate:selection.workDate,requestedMinutes:row.requested_overtime_minutes},capture,[src]);
  return result.state==='SOURCE_ONLY'?{...result,period}:result;
 }
 return Promise.resolve().then(()=>fn({db,scope,tx,add,read,get calls(){return calls;},get queries(){return queries;},setLevel(v){level=v;}})).finally(()=>db.close());
}
test('actual scoped SQL census reads all approved days, preserves explicit zero and excludes other Company/employee/Project/kind/period',()=>fixture(async f=>{
 f.add({day:'2026-12-15',actual:60});f.add({day:'2026-12-01',actual:0});
 f.add({companyId:randomUUID()});f.add({employeeId:randomUUID()});f.add({projectId:randomUUID()});f.add({kind:'LEAVE'});f.add({day:'2026-12-16'});
 const result=await census(f.tx,f.scope,period.start,f.read);
 assert.equal(result.state,'CURRENT_APPROVED_OVERTIME_CENSUS_ONLY');assert.equal(result.observedRequestDays,2);assert.deepEqual(result.rows.map(r=>r.recordedActualMinutes),[0,60]);assert.equal(f.calls,2);assert.equal(result.sourceCompletenessConfirmed,false);assert.equal(result.calculationAuthorized,false);assert.equal(result.exportAuthorized,false);assert.equal(Object.hasOwn(result,'totalPayableMinutes'),false);
}));
test('missing actual capture in second row holds entire census rather than omit or substitute zero',()=>fixture(async f=>{
 f.add({actual:0});f.add({day:'2026-12-02',missing:true});const r=await census(f.tx,f.scope,period.start,f.read);assert.equal(r.reason,'PAYROLL_SOURCE_SET_MEMBER_HOLD');assert.equal(Object.hasOwn(r,'rows'),false);assert.equal(f.calls,2);
}));
test('historical, pending, or cancellation evidence holds for revision policy rather than silently exclude',()=>fixture(async f=>{
 f.add({version:1,currentVersion:2});f.add({state:'SUBMITTED'});f.add({operation:'CANCELLATION'});assert.equal((await census(f.tx,f.scope,period.start,f.read)).reason,'PAYROLL_CENSUS_REVISION_REVIEW_HOLD');assert.equal(f.calls,0);
}));
test('invalid persisted approval scope fails closed before source read',()=>fixture(async f=>{
 f.add({approvalCompanyId:randomUUID()});assert.equal((await census(f.tx,f.scope,period.start,f.read)).reason,'PAYROLL_CENSUS_ROW_INVALID');assert.equal(f.calls,0);
}));
test('missing approval is a source hold, never an empty or partial overtime census',()=>fixture(async f=>{
 const missing=f.add({actual:0});
 f.db.prepare('DELETE FROM approval_instances WHERE id=?').run(missing.approval);
 const first=await census(f.tx,f.scope,period.start,f.read);
 assert.equal(first.reason,'PAYROLL_CENSUS_ROW_INVALID');assert.equal(Object.hasOwn(first,'rows'),false);assert.equal(f.calls,0);
 f.add({day:'2026-12-02',actual:60});
 const mixed=await census(f.tx,f.scope,period.start,f.read);
 assert.equal(mixed.reason,'PAYROLL_CENSUS_ROW_INVALID');assert.equal(Object.hasOwn(mixed,'rows'),false);assert.equal(f.calls,0);
}));
test('empty census is not a complete pay period or zero payable hours',()=>fixture(async f=>{
 const r=await census(f.tx,f.scope,period.start,f.read);assert.equal(r.state,'NO_CURRENT_APPROVED_OVERTIME_DAYS');assert.equal(r.sourceCompletenessConfirmed,false);assert.equal(r.calculationAuthorized,false);assert.equal(f.calls,0);
}));
test('wrong isolation or non-start period fail before census query or source read',()=>fixture(async f=>{
 assert.equal((await census(f.tx,f.scope,'2026-12-02',f.read)).reason,'PAYROLL_CENSUS_PERIOD_INVALID');assert.equal(f.queries,0);f.setLevel('read committed');assert.equal((await census(f.tx,f.scope,period.start,f.read)).reason,'PAYROLL_SOURCE_TRANSACTION_HOLD');assert.equal(f.queries,1);assert.equal(f.calls,0);
}));
test('bounded census never truncates to an apparently complete population',()=>fixture(async f=>{
 f.db.exec('BEGIN');for(let i=0;i<1001;i++)f.add({missing:true});f.db.exec('COMMIT');assert.equal((await census(f.tx,f.scope,period.start,f.read)).reason,'PAYROLL_CENSUS_BOUND_HOLD');assert.equal(f.calls,0);
}));

import './hr-payroll-company-pin-reconciliation.test.mjs';
