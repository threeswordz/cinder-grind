import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {prepareEmployeeRegistration as prepare,registrationSendAllowed as allowed,registrationFailure} from './hr-employee-registration.ts';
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
