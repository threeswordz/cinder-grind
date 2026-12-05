import assert from 'node:assert/strict';
import test from 'node:test';
import {permissionAdmission} from './permission-admission.ts';
const auth={permissions:['documents.document.view','documents.document.link']};
function decision(actor,required){return permissionAdmission(actor,required,p=>p.every(x=>actor.permissions.includes(x)));}
test('guard invocation without an authenticated actor denies even absent or empty metadata',()=>{
 for(const required of [undefined,[],['documents.document.view'],null])assert.equal(decision(undefined,required),'AUTHENTICATION_REQUIRED');
});
test('authenticated dynamic service authorization remains admissible only when metadata is absent',()=>{
 assert.equal(decision(auth,undefined),'ALLOW');assert.equal(decision({permissions:[]},undefined),'ALLOW');
});
test('malformed explicit metadata denies without evaluating authority',()=>{
 let calls=0;for(const required of [null,[],{},'documents.document.view',[null],[''],[' documents.document.view'],Array(1)])assert.equal(permissionAdmission(auth,required,()=>{calls++;return true;}),'PERMISSION_DENIED');assert.equal(calls,0);
});
test('all explicitly required permissions are enforced',()=>{
 assert.equal(decision(auth,['documents.document.view','documents.document.link']),'ALLOW');assert.equal(decision(auth,['documents.document.view','documents.document.upload']),'PERMISSION_DENIED');assert.equal(decision({permissions:[]},['documents.document.view']),'PERMISSION_DENIED');
});
test('malformed authority cannot pass even a dynamic authorization route',()=>{
 for(const actor of [{},{permissions:'documents.document.view'},{permissions:null}])assert.equal(permissionAdmission(actor,undefined,()=>true),'PERMISSION_DENIED');
});
