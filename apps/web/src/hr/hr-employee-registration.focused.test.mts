import assert from 'node:assert/strict';
import test from 'node:test';
import { employeeRegistrationErrors, prepareEmployeeRegistration, registrationSendAllowed, registrationFailure } from './hr-employee-registration.ts';

const id = '11111111-1111-4111-8111-111111111111';
const fields = {employeeCode:' E001 ',employeeName:' Employee ',jobTitle:'',payBasis:'MONTHLY',employmentForm:'PROBATION',siteKind:'OFFICE',startDate:'2026-12-23',endDate:'',projectId:'',hiringApprovalReference:'approval',reason:'registration',predecessorCompanyId:'',predecessorEmployeeId:'',verificationReason:''} as const;
test('valid registration normalizes values',()=>{const body=prepareEmployeeRegistration(fields,id,[]);assert.equal(body?.employeeCode,'E001');assert.equal(body?.facts.endDate,null);});
test('embedded control characters block submission',()=>{for(const c of ['\n','\t','\u0000','\u007f'])assert.equal(prepareEmployeeRegistration({...fields,employeeCode:'E'+c+'001'},id,[]),null);});
test('invalid calendar date and reversed employment dates rejected',()=>{assert.equal(employeeRegistrationErrors({...fields,startDate:'2026-02-30'},id,[]).startDate,'invalid');assert.equal(employeeRegistrationErrors({...fields,endDate:'2026-12-22'},id,[]).endDate,'dateOrder');});
test('predecessor requires current authority',()=>{const linked={...fields,predecessorCompanyId:id,predecessorEmployeeId:id,verificationReason:'verified'};assert.equal(prepareEmployeeRegistration(linked,id,[]),null);const body=prepareEmployeeRegistration(linked,id,[id]);assert.ok(body);assert.equal(registrationSendAllowed(body,false,[]),false);assert.equal(registrationSendAllowed(body,true,[id]),false);assert.equal(registrationSendAllowed(body,false,[id]),true);});
test('registration failure classification preserves uncertain outcomes',()=>{assert.equal(registrationFailure(403),'DENIED');assert.equal(registrationFailure(409),'REJECTED');assert.equal(registrationFailure(503),'UNCERTAIN');assert.equal(registrationFailure(undefined),'UNCERTAIN');});
