import assert from 'node:assert/strict';
import test from 'node:test';
import {sourceDirectoryAllowed as allowed,eligibleLinkDirectoryRows as rows} from './hr-link-source-directory.ts';
const permissions=['hr.identity.manage','hr.employment.view'],source={categories:['identity','employment'],permissions};
test('directory choice requires both independent live permissions and categories',()=>{
  assert.equal(allowed(permissions,source,false),true);
  for(const p of [['hr.identity.manage'],['hr.employment.view'],[]])assert.equal(allowed(p,source,false),false);
  for(const c of [{categories:['identity'],permissions},{categories:['employment'],permissions},{categories:source.categories,permissions:['hr.identity.manage']},undefined])assert.equal(allowed(permissions,c,false),false);
  assert.equal(allowed(permissions,source,true),false);
});
test('directory excludes self and projects only operational identification fields',()=>{
  assert.deepEqual(rows([{id:'same',employeeCode:'A',employeeName:'A'},{id:'other',employeeCode:'B',employeeName:'B',privateValue:'never show',bank:'never show',isActive:false}],'same'),[{id:'other',employeeCode:'B',employeeName:'B'}]);
});
