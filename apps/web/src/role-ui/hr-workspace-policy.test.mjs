import assert from 'node:assert/strict';
import test from 'node:test';
import {
  employmentCompanies, selectedHrCompany, selectedHrEmployee, filterHrEmployeePage, visibleFieldError,
} from '../hr/hr-ui-policy.ts';

test('HR employment selection accepts only backend-listed Company category and viewer capability', () => {
  const choices = [
    { id: 'company-a', categories: ['employment'], permissions: ['hr.employment.view'] },
    { id: 'company-b', categories: ['bank'], permissions: ['hr.bank.view'] },
    { id: 'company-c', categories: ['employment'], permissions: ['hr.employment.manage'] },
    { id: 'company-d', categories: ['identity'], permissions: ['hr.employment.view'] },
    { id: 'company-e', categories: ['employment','bank'], permissions: ['hr.employment.view','hr.bank.view'] },
  ];
  const permitted = employmentCompanies(choices);
  assert.deepEqual(permitted.map(company => company.id), ['company-a','company-e']);
  assert.equal(selectedHrCompany('company-e', permitted), 'company-e');
  assert.equal(selectedHrCompany('company-b', permitted), '');
  assert.equal(selectedHrCompany('forged-cross-company', permitted), '');
  assert.equal(selectedHrCompany('', permitted), 'company-a');
  assert.equal(selectedHrCompany('company-e', []), '');
});

test('HR employee selection cannot retain an employee from another Company or page', () => {
  const companyAPage = [{ id: 'employee-a' }, { id: 'employee-b' }];
  const companyBPage = [{ id: 'employee-c' }];
  assert.equal(selectedHrEmployee('employee-a', companyAPage), 'employee-a');
  assert.equal(selectedHrEmployee('employee-a', companyBPage), '');
  assert.equal(selectedHrEmployee('employee-b', []), '');
  assert.equal(selectedHrEmployee('employee-c', companyBPage), 'employee-c');
});

// Keep registration validation in the standard focused role-UI suite.
import '../hr/hr-employee-registration.test.mjs';
import '../hr/hr-employee-registration-validation.test.mjs';
import '../hr/hr-registration-lock.test.mjs';

test('an untouched form hides only missing-value errors',()=>{
 assert.equal(visibleFieldError('required',false),undefined);
 assert.equal(visibleFieldError('required',true),'required');
 for(const error of ['invalid','tooLong','dateOrder','sourceDenied'])assert.equal(visibleFieldError(error,false),error);
 assert.equal(visibleFieldError(undefined,true),undefined);
});

test('directory search filters only the current page and operational fields',()=>{
 const page=[{id:'a',employeeCode:'TCJ-01',employeeName:'สมชาย',jobTitle:null,privateNote:'secret'},{id:'b',employeeCode:'TCJ-02',employeeName:'王小明',jobTitle:'Engineer'}];
 assert.deepEqual(filterHrEmployeePage(page,' tcj-01 ').map(x=>x.id),['a']);
 assert.deepEqual(filterHrEmployeePage(page,'王小').map(x=>x.id),['b']);
 assert.deepEqual(filterHrEmployeePage(page,'ENGINEER').map(x=>x.id),['b']);
 assert.deepEqual(filterHrEmployeePage(page,'secret'),[]);
 assert.deepEqual(filterHrEmployeePage(page,' '),page);
 assert.equal(selectedHrEmployee('a',filterHrEmployeePage(page,'Engineer')),'');
});

import '../hr/hr-employment-revision-draft.test.mjs';

test('directory master status combines with search without inferring employment dates',()=>{
 const page=[{id:'a',employeeCode:'A',employeeName:'Same',isActive:true},{id:'b',employeeCode:'B',employeeName:'Same',isActive:false},{id:'c',employeeCode:'C',employeeName:'Same'}];
 assert.deepEqual(filterHrEmployeePage(page,'same','active').map(x=>x.id),['a']);
 assert.deepEqual(filterHrEmployeePage(page,'same','inactive').map(x=>x.id),['b']);
 assert.deepEqual(filterHrEmployeePage(page,'A','inactive').map(x=>x.id),['b']);
 assert.deepEqual(filterHrEmployeePage(page,'C','active'),[]);
 assert.equal(selectedHrEmployee('a',filterHrEmployeePage(page,'','inactive')),'');
});
