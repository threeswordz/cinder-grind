import assert from 'node:assert/strict';
import test from 'node:test';
import {buildEmploymentRevision, employmentRevisionErrors, revisionSendAllowed, revisionFailure} from './hr-employment-revision-draft.ts';
const requestId='11111111-1111-4111-8111-111111111111';
const fields={payBasis:'MONTHLY',employmentForm:'PERMANENT',siteKind:'OFFICE',startDate:'2026-12-01',endDate:'',projectId:'',hiringApprovalReference:' SYN ',reason:' correction '};
test('constructs only approved operational revision fields with exact expected version',()=>{
  assert.deepEqual(buildEmploymentRevision(fields,2,requestId),{requestId,expectedVersion:2,facts:{payBasis:'MONTHLY',employmentForm:'PERMANENT',siteKind:'OFFICE',startDate:'2026-12-01',endDate:null,projectId:null,hiringApprovalReference:'SYN',reason:'correction'}});
});
test('rejects invalid dates, codes, versions and missing approval/reason',()=>{
  for(const patch of [{startDate:'2026-02-30'},{endDate:'2026-11-30'},{projectId:'fake'},{payBasis:'UNKNOWN'},{employmentForm:''},{siteKind:''},{reason:' '},{hiringApprovalReference:''}]) assert.equal(buildEmploymentRevision({...fields,...patch},2,requestId),null);
  for(const version of [-1,0.5,2147483647]) assert.equal(buildEmploymentRevision(fields,version,requestId),null);
  assert.equal(buildEmploymentRevision(fields,2,'not-an-id'),null);
});
test('stale fresh draft blocked but exact in-memory uncertain replay survives version refresh',()=>{
  const pending=buildEmploymentRevision(fields,2,requestId);
  assert.equal(revisionSendAllowed(2,2,null,false),true);
  assert.equal(revisionSendAllowed(2,3,null,false),false);
  assert.equal(revisionSendAllowed(2,3,pending,false),true);
  assert.equal(revisionSendAllowed(2,3,pending,true),false);
  assert.equal(revisionSendAllowed(1,3,pending,false),false);
});
test('classifies denial, rejection and ambiguous responses without inventing acceptance',()=>{
  for(const status of [401,403,404]) assert.equal(revisionFailure(status),'DENIED');
  for(const status of [400,409,422]) assert.equal(revisionFailure(status),'REJECTED');
  for(const status of [undefined,429,500,503]) assert.equal(revisionFailure(status),'UNCERTAIN');
});

test('revision field feedback and admission agree on invalid input',()=>{
 const invalid={...fields,startDate:'2026-02-30',reason:' ',projectId:'bad',hiringApprovalReference:'x'.repeat(201)};
 assert.deepEqual(employmentRevisionErrors(invalid),{startDate:'invalid',projectId:'invalid',hiringApprovalReference:'tooLong',reason:'required'});
 assert.equal(buildEmploymentRevision(invalid,2,requestId),null);
 assert.deepEqual(employmentRevisionErrors(fields),{});
 assert.equal(employmentRevisionErrors({...fields,endDate:'2026-11-30'}).endDate,'dateOrder');
});
test('a first revision with nothing chosen yet is missing values, not wrong ones',()=>{
 const blank=Object.fromEntries(Object.keys(fields).map(key=>[key,'']));
 assert.deepEqual(employmentRevisionErrors(blank),Object.fromEntries(['payBasis','employmentForm','siteKind','startDate','hiringApprovalReference','reason'].map(key=>[key,'required'])));
 assert.equal(employmentRevisionErrors({...fields,payBasis:'UNKNOWN'}).payBasis,'invalid');
 assert.equal(buildEmploymentRevision(blank,0,requestId),null);
});
