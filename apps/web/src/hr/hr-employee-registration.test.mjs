import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {employeeRegistrationErrors as errors,prepareEmployeeRegistration as prepare,registrationSendAllowed as allowed,registrationFailure} from './hr-employee-registration.ts';
const key=randomUUID(), source=randomUUID(), employee=randomUUID();
const fields={employeeCode:' SYN-NEW ',employeeName:' Synthetic employee ',jobTitle:'',payBasis:'DAILY',employmentForm:'PERMANENT',siteKind:'SITE',startDate:'2026-12-01',endDate:'',projectId:'',hiringApprovalReference:' SYN-APP ',reason:' Synthetic reason ',predecessorCompanyId:'',predecessorEmployeeId:'',verificationReason:''};
test('ordinary registration emits only existing canonical non-payroll facts',()=>{
  const body=prepare(fields,key,[]);
  assert.equal(body.employeeCode,'SYN-NEW');assert.equal(body.facts.reason,'Synthetic reason');assert.equal(body.jobTitle,null);
  assert.equal(Object.hasOwn(body,'predecessor'),false);assert.equal(allowed(body,false,[]),true);
});
test('verified rehire/transfer predecessor requires complete exact scoped evidence',()=>{
  const linked={...fields,predecessorCompanyId:source,predecessorEmployeeId:employee,verificationReason:'Verified synthetic episode'};
  const body=prepare(linked,key,[source]);assert.deepEqual(body.predecessor,{companyId:source,employeeId:employee,verificationReason:'Verified synthetic episode'});
  assert.equal(prepare(linked,key,[]),null);assert.equal(prepare({...linked,verificationReason:''},key,[source]),null);
  assert.equal(prepare({...linked,predecessorEmployeeId:'not-a-uuid'},key,[source]),null);
});
test('rejects impossible dates, reversed intervals, invalid IDs and overlength facts',()=>{
  for(const patch of [{startDate:'2026-02-30'},{endDate:'2026-11-30'},{projectId:'wrong'},{employeeCode:'x'.repeat(51)},{reason:'x'.repeat(1001)},{hiringApprovalReference:'x'.repeat(201)}])assert.equal(prepare({...fields,...patch},key,[]),null);
});
test('exact retained body survives input edits but not source revocation or pending revalidation',()=>{
  const draft={...fields,predecessorCompanyId:source,predecessorEmployeeId:employee,verificationReason:'Synthetic link'};
  const body=prepare(draft,key,[source]), serialized=JSON.stringify(body);
  draft.employeeName='Changed';draft.verificationReason='Changed';
  assert.equal(JSON.stringify(body),serialized);assert.equal(allowed(body,false,[source]),true);
  assert.equal(allowed(body,true,[source]),false);assert.equal(allowed(body,false,[]),false);
});
test('definite denial/rejection differs from ambiguous response',()=>{
  for(const code of [401,403,404])assert.equal(registrationFailure(code),'DENIED');
  for(const code of [400,409,422])assert.equal(registrationFailure(code),'REJECTED');
  for(const code of [undefined,429,500,503])assert.equal(registrationFailure(code),'UNCERTAIN');
});

test('field diagnostics share the same admission rules and identify each correction',()=> {
  const invalid={...fields,employeeCode:'  ',employeeName:'x'.repeat(201),startDate:'2026-02-30',projectId:'bad',reason:' '};
  assert.deepEqual(errors(invalid,key,[]),{employeeCode:'required',employeeName:'tooLong',reason:'required',startDate:'invalid',projectId:'invalid'});
  assert.equal(prepare(invalid,key,[]),null);
  assert.deepEqual(errors(fields,key,[]),{});
  assert.equal(errors({...fields,endDate:'2026-11-30'},key,[]).endDate,'dateOrder');
  assert.equal(errors({...fields,endDate:'2026-12-01'},key,[]).endDate,undefined);
});
test('previous employer validation identifies missing or unauthorized evidence without admitting writes',()=>{
  const linked={...fields,predecessorCompanyId:source,predecessorEmployeeId:employee,verificationReason:'Verified'};
  assert.deepEqual(errors(linked,key,[]),{predecessorCompanyId:'sourceDenied'});
  assert.deepEqual(errors({...linked,predecessorEmployeeId:'',verificationReason:' '},key,[source]),{predecessorEmployeeId:'required',verificationReason:'required'});
  assert.equal(prepare(linked,key,[]),null);
  assert.deepEqual(errors(linked,key,[source]),{});
});
test('request identity and enumeration validation remain fail closed',()=>{
  const invalid={...fields,payBasis:'OTHER',employmentForm:'OTHER',siteKind:'OTHER'};
  assert.deepEqual(errors(invalid,'bad',[]),{requestId:'invalid',payBasis:'invalid',employmentForm:'invalid',siteKind:'invalid'});
  assert.equal(prepare(invalid,'bad',[]),null);
});
