import test from 'node:test';
import assert from 'node:assert/strict';
import {sessionAuthority} from './session-authority.ts';
const role=(companyId,roleCode,permissions,isActive=true)=>({companyId,role:{companyId,roleCode,isActive,rolePermissions:permissions.map(permissionCode=>({permission:{permissionCode}}))}});
test('retains sorted unique active local grants and excludes inactive roles',()=>{
 assert.deepEqual(sessionAuthority('A',[role('A','Z',['z','a']),role('A','B',['a']),role('A','X',['secret'],false)]),{roleCodes:['B','Z'],permissions:['a','z']});
});
test('foreign assignment and foreign role independently cannot confer permissions',()=>{
 const foreignAssignment={...role('A','SYS_ADMIN',['admin.users.manage']),companyId:'B'};
 const foreignRole={...role('B','FINANCE',['finance.ap.view']),companyId:'A'};
 assert.deepEqual(sessionAuthority('A',[foreignAssignment,foreignRole,role('B','X',['projects.access_all'])]),{roleCodes:[],permissions:[]});
});
test('empty or all denied assignments do not grant implicit access',()=>{
 assert.deepEqual(sessionAuthority('A',[]),{roleCodes:[],permissions:[]});
 assert.deepEqual(sessionAuthority('A',[role('A','SYS_ADMIN',['projects.access_all'],false)]),{roleCodes:[],permissions:[]});
});
